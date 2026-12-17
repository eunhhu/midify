/**
 * 소리 처리: 음량 평준화 · 이퀄라이저 · gapless(곡 앞뒤 무음 건너뛰기) · 크로스페이드.
 *
 * 그래프 (Web Audio, hls.js(MSE)로 재생하는 브라우저만):
 *   A(<audio>, 엔진) → normA → xA ─┐
 *   B(<audio>, 여기) → normB → xB ─┴→ pre → EQ 5밴드 → master(사용자 음량) → 스피커
 *
 * 곡 넘김: 엔진은 큐 전체를 스트림 하나(A)로 튼다. 곡 경계를 손볼 땐 B가 다음 곡 머리를 틀고(최신 큐 스트림),
 * A는 소리를 줄인 채 다음 곡의 같은 자리로 옮긴 뒤(engine.advance) 둘이 맞으면 다시 A로 돌아온다.
 *   - gapless: A의 끝 무음 직전에 B가 다음 곡의 첫소리부터 → 공백 없이
 *   - 크로스페이드: 그보다 X초 앞에서 A는 줄고 B는 커진다 (등전력 곡선)
 *   - 다음 곡이 지금 스트림에 없으면(큐가 바뀌어 곡 경계에서 다시 불러야 함): 다시 부르는 동안 B가 메운다
 * A가 늘 '진짜' 재생기다 (엔진·화면·잠금 화면은 A만 본다). 무슨 일이 생기면 B를 멈추고 A 소리를 되살린다 (abort).
 *
 * Apple(WebKit) 네이티브 HLS는 Web Audio에 물리면 소리가 안 나거나 잠금 화면·백그라운드에서 멈출 수 있어 그래프를 안 쓴다:
 * 평준화만 audio.volume으로 (iPhone은 웹에서 음량을 못 바꿔 그것도 못 한다). EQ·크로스페이드·gapless는 끔.
 * WebKitGTK(Linux 앱)도 안 쓴다: 그래프에 물린 채 탐색하면 소리 없이 1초쯤 가다 멈춘 채 돌아오지 않을 때가 있다 (재생 중으로 보인다).
 * createMediaElementSource는 되돌릴 수 없다 → 컨텍스트가 실제로 돌고 있을 때만(running) A를 그래프에 붙인다.
 */
import type Hls from 'hls.js'
import { createEffect, createRoot, createSignal } from 'solid-js'
import { isWebKitGTK } from '../lib/platform.ts'
import { dbToGain, EQ_BANDS, eqActive, eqPreampDb, normGainDb, sound } from '../lib/sound.ts'
import type { PlayerEngine } from './engine.ts'
import { measureSilence, silenceOf } from './silence.ts'
import { planTransition, type Transition } from './transition.ts'

/** B를 미리 불러 두는 시점 (넘김 몇 초 전) */
const PREPARE_AHEAD = 15
/** 넘김 직전 짧은 교차(초): 같은 소리끼리 바꾸거나 컷 */
const CUT = 0.008
const SWAP = 0.04
/** A를 B와 맞출 때 허용하는 어긋남(초) */
const SYNC_TOLERANCE = 0.03

type Upcoming = NonNullable<ReturnType<PlayerEngine['upcoming']>>

/** 넘김 계획 + 다음 곡 (B가 틀 스트림) */
type Plan = Transition & { next: Upcoming }

type Phase = 'idle' | 'armed' | 'starting' | 'fading' | 'handing'

const isTouchApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

export class AudioFx {
  readonly a: HTMLAudioElement
  /** Web Audio로 처리할 수 있는 재생 방식인가 (hls.js) */
  readonly webAudio: boolean
  /** audio.volume을 바꿀 수 있는가 (iPhone·iPad는 못 바꾼다) */
  readonly elementVolume: boolean

  #ctx: AudioContext | null = null
  #routed = false
  #normA!: GainNode
  #xA!: GainNode
  #normB!: GainNode
  #xB!: GainNode
  #pre!: GainNode
  #eq: BiquadFilterNode[] = []
  #master!: GainNode

  #b: HTMLAudioElement | null = null
  #bHls: Hls | null = null
  #bUrl: string | null = null
  #HlsLib: Promise<typeof Hls> | null = null

  #plan: Plan | null = null
  #phase: Phase = 'idle'
  #prepared: string | null = null
  #timer: ReturnType<typeof setTimeout> | null = null
  #syncTimer: ReturnType<typeof setInterval> | null = null
  #handStarted = 0
  #corrections = 0
  #settleAt = 0
  /** 우리가 A를 옮기는 중 (이때 seeking·loadstart는 사용자 조작이 아니다) */
  #ownMoveUntil = 0

  #vol = 1
  #muted = false
  #normKey = ''
  /** 같은 스트림 경계에 미리 걸어 둔 평준화: 어느 곡 끝에서(from) 다음 어느 곡 게인으로(for). 키 = trackId@start */
  #normFrom = ''
  #normFor = ''

  /** 디버그·점검용: 마지막 넘김 기록 */
  readonly log: string[] = []
  readonly #state = createSignal({ routed: false, phase: 'idle' as Phase })
  /** dispose 때 떼어 낼 것들 (개발 중 HMR) */
  readonly #off = new AbortController()

  constructor(private readonly engine: PlayerEngine) {
    this.a = engine.audio
    this.webAudio = engine.mode === 'hlsjs' && typeof AudioContext !== 'undefined' && !isWebKitGTK()
    this.elementVolume = !isTouchApple()

    const a = this.a
    a.addEventListener('timeupdate', () => this.#tick())
    a.addEventListener('play', () => {
      this.#resume()
      this.#tick()
    })
    a.addEventListener('pause', () => {
      // 넘기는 중엔 엔진이 스트림을 다시 부르며 잠깐 멈췄다 바로 다시 튼다: 계속 멈춰 있을 때만 사용자 멈춤
      setTimeout(
        () => {
          if (!this.a.paused) return
          if (this.#phase !== 'idle') this.#abort('A 멈춤')
          this.#clearTimer()
          // 곡 끝 직전에 멈춤: 걸어 둔 다음 곡 게인이 멈춘 사이 시각이 되어 지금 곡 꼬리에 걸리지 않게 거둔다 (다시 틀면 새로 건다)
          if (this.#normFrom && this.#normFrom === this.#normKey) {
            this.#normFrom = this.#normFor = ''
            this.#resetNormA()
          }
        },
        this.#phase === 'idle' ? 0 : 300,
      )
    })
    a.addEventListener('seeking', () => {
      this.#normFrom = this.#normFor = ''
      this.#resetNormA()
      this.#moved()
    })
    a.addEventListener('loadstart', () => {
      // 기기 큐(오프라인)는 곡마다 파일을 새로 부른다: 첫소리 전에 그 곡 평준화 게인으로
      this.#syncNorm()
      this.#moved()
    })

    // 사용자 제스처: 컨텍스트를 만들고 깨운다 (자동 재생 정책). 그래프가 필요할 때만
    const gesture = () => {
      if (this.#wantsGraph()) this.#ensureContext()
    }
    document.addEventListener('pointerdown', gesture, { capture: true, signal: this.#off.signal })
    document.addEventListener('keydown', gesture, { capture: true, signal: this.#off.signal })

    // 설정이 바뀌면 바로 반영
    createRoot((dispose) => {
      this.#off.signal.addEventListener('abort', dispose)
      createEffect(() => {
        void sound.eq.gains.join()
        this.#applyEq()
      })
      createEffect(() => {
        void sound.normalize
        this.#normKey = ''
        this.#normFrom = this.#normFor = ''
        this.#resetNormA()
        this.#applyVolume()
      })
      createEffect(() => {
        void [sound.gapless, sound.crossfade]
        if (this.#phase === 'armed') this.#abort('설정 바뀜')
        this.#plan = null
      })
      createEffect(() => {
        // 기능을 켰고 이미 이 페이지에서 사용자가 뭔가 눌렀으면 지금 만든다 (아니면 다음 제스처에)
        if (this.#wantsGraph() && navigator.userActivation?.hasBeenActive) this.#ensureContext()
      })
    })
  }

  /** 화면 표시용: 그래프가 붙었는지, 지금 넘기는 중인지 */
  get status() {
    return this.#state[0]()
  }

  /** 점검용: 스피커로 나가기 직전 노드와 컨텍스트 (곡 사이 무음 재기) */
  get output(): { ctx: AudioContext; node: AudioNode } | null {
    return this.#routed && this.#ctx ? { ctx: this.#ctx, node: this.#master } : null
  }

  /** 사용자 음량 (lib/volume.ts가 부른다). 그래프에 붙었으면 master에서, 아니면 audio.volume에서 (평준화 포함) */
  setOutputVolume(level: number, muted: boolean) {
    this.#vol = level
    this.#muted = muted
    this.#applyVolume()
  }

  // ------------------------------------------------------------------ 그래프

  #wantsGraph() {
    return this.webAudio && (sound.normalize || sound.gapless || sound.crossfade > 0 || eqActive())
  }

  #ensureContext() {
    if (!this.#ctx) {
      try {
        this.#ctx = new AudioContext({ latencyHint: 'playback' })
      } catch {
        return
      }
      this.#ctx.addEventListener('statechange', () => {
        const ctx = this.#ctx!
        if (ctx.state === 'running') this.#route()
        // 그래프에 붙은 뒤 컨텍스트가 멈추면 소리가 안 난다: 재생 중이면 다시 깨운다
        else if (this.#routed && !this.a.paused) void ctx.resume().catch(() => {})
      })
    }
    this.#resume()
    if (this.#ctx.state === 'running') this.#route()
  }

  #resume() {
    const ctx = this.#ctx
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => {})
  }

  /** A(와 B)를 그래프에 붙인다. 되돌릴 수 없으니 컨텍스트가 돌고 있을 때만 */
  #route() {
    const ctx = this.#ctx
    if (this.#routed || !ctx || ctx.state !== 'running' || !this.#wantsGraph()) return
    const gain = (v = 1) => {
      const g = ctx.createGain()
      g.gain.value = v
      return g
    }
    this.#normA = gain()
    this.#xA = gain()
    this.#normB = gain()
    this.#xB = gain(0)
    this.#pre = gain()
    this.#master = gain(this.#muted ? 0 : this.#vol)
    this.#eq = EQ_BANDS.map((b) => {
      const f = ctx.createBiquadFilter()
      f.type = b.type
      f.frequency.value = b.freq
      if (b.type === 'peaking') f.Q.value = 1
      f.gain.value = 0
      return f
    })
    let out: AudioNode = this.#pre
    for (const f of this.#eq) {
      out.connect(f)
      out = f
    }
    out.connect(this.#master)
    this.#master.connect(ctx.destination)

    ctx.createMediaElementSource(this.a).connect(this.#normA)
    this.#normA.connect(this.#xA)
    this.#xA.connect(this.#pre)
    const b = this.#deckB()
    ctx.createMediaElementSource(b).connect(this.#normB)
    this.#normB.connect(this.#xB)
    this.#xB.connect(this.#pre)

    this.#routed = true
    this.#normKey = ''
    this.#applyEq()
    this.#applyVolume()
    this.#emitState()
    this.#tick()
  }

  #deckB(): HTMLAudioElement {
    if (this.#b) return this.#b
    const b = document.createElement('audio')
    b.preload = 'auto'
    b.setAttribute('playsinline', '')
    b.style.display = 'none'
    b.addEventListener('error', () => this.#phase !== 'idle' && this.#abort('B 오류'))
    document.body.appendChild(b)
    this.#b = b
    return b
  }

  #applyEq() {
    if (!this.#routed || !this.#ctx) return
    const t = this.#ctx.currentTime
    const gains = sound.eq.gains
    this.#eq.forEach((f, i) => f.gain.setTargetAtTime(gains[i] ?? 0, t, 0.03))
    this.#pre.gain.setTargetAtTime(dbToGain(eqPreampDb(gains)), t, 0.03)
  }

  #applyVolume() {
    const a = this.a
    if (this.#routed && this.#ctx) {
      a.volume = 1
      a.muted = false
      if (this.#b) {
        this.#b.volume = 1
        this.#b.muted = false
      }
      this.#master.gain.setTargetAtTime(this.#muted ? 0 : this.#vol, this.#ctx.currentTime, 0.015)
      return
    }
    // 그래프 없이: 평준화는 audio.volume으로 (바꿀 수 있는 기기만)
    const norm = sound.normalize && this.elementVolume ? dbToGain(normGainDb(this.engine.currentEntry?.item?.loudnessDb)) : 1
    a.volume = Math.min(1, Math.max(0, this.#vol * norm))
    a.muted = this.#muted
  }

  #gainOf(loudnessDb: number | null | undefined) {
    return sound.normalize ? dbToGain(normGainDb(loudnessDb)) : 1
  }

  /** 지금 곡의 평준화 게인을 A에 (곡이 바뀌었을 때·이동했을 때) */
  #resetNormA() {
    if (!this.#routed || !this.#ctx) return
    const g = this.#gainOf(this.engine.currentEntry?.item?.loudnessDb)
    const p = this.#normA.gain
    p.cancelScheduledValues(0)
    p.setTargetAtTime(g, this.#ctx.currentTime, 0.02)
  }

  /** 평준화: 곡이 바뀌면 바꾸고, 같은 스트림에서 그대로 넘어가는 경계는 그 순간에 맞춰 미리 걸어 둔다 */
  #syncNorm() {
    const cur = this.engine.currentEntry
    if (!cur) return
    const key = `${cur.trackId}@${cur.start}`
    if (!this.#routed || !this.#ctx) {
      if (key !== this.#normKey) {
        this.#normKey = key
        this.#applyVolume()
      }
      return
    }
    if (key !== this.#normKey) {
      this.#normKey = key
      // 앞 곡 끝에서 이 곡 게인을 걸어 뒀으면 그대로 (경계에서 이미 바뀌었다)
      if (this.#normFor !== key) this.#resetNormA()
    }
    const left = cur.start + cur.duration - this.a.currentTime
    // 이 곡 끝은 한 번만 건다 (예전엔 '이 곡 게인을 걸어 뒀나'로 막아서 그렇게 넘어온 곡은 끝에서 걸지 못했다: 경계 하나 건너 하나가 늦었음)
    if (this.#normFrom === key || this.a.paused || left > 1.5 || left < 0) return
    const next = this.engine.upcoming()
    if (!next?.inStream) return
    const t = this.#ctx.currentTime + left / (this.a.playbackRate || 1)
    this.#normA.gain.setValueAtTime(this.#gainOf(next.item.loudnessDb), t)
    this.#normFrom = key
    this.#normFor = `${next.item.trackId}@${next.start}`
  }

  // ------------------------------------------------------------------ 곡 넘김

  /** 넘기는 중 A가 지금 곡 끝까지 얼마 남았었나 (마지막 timeupdate): 엔진이 곡 경계에서 넘긴 건지 가리는 데 */
  #lastLeft: number | null = null

  #tick() {
    this.#syncNorm()
    const entry = this.engine.currentEntry
    if (entry && this.#plan?.cur === `${entry.trackId}@${entry.start}`) this.#lastLeft = entry.start + entry.duration - this.a.currentTime
    if (!this.#routed || this.a.paused) return
    if (this.#phase === 'starting' || this.#phase === 'fading' || this.#phase === 'handing') return

    const plan = this.#makePlan()
    if (!plan) {
      if (this.#phase === 'armed') this.#disarm()
      this.#plan = null
      return
    }
    if (this.#plan?.key !== plan.key) {
      if (this.#phase === 'armed') this.#disarm()
      this.#plan = plan
    }
    const now = this.a.currentTime
    if (now >= plan.at) return // 이미 지났다 (곡 끝으로 이동 등): 엔진이 평소대로
    if (now >= plan.at - PREPARE_AHEAD) this.#prepare(plan)
    // 출발 1초 전부터 정확한 타이머로 (timeupdate는 0.25초 간격)
    const startAt = plan.at - (plan.target - plan.cue) - 0.03
    if (this.#phase === 'idle' && now >= startAt - 1.2) {
      this.#clearTimer()
      this.#phase = 'armed'
      this.#timer = setTimeout(() => this.#start(plan), Math.max(0, ((startAt - now) / (this.a.playbackRate || 1)) * 1000))
    }
  }

  #makePlan(): Plan | null {
    const cur = this.engine.currentEntry
    const next = this.engine.upcoming()
    if (!cur?.item || !next) return null
    const gapless = sound.gapless
    if (gapless) {
      void measureSilence(cur.trackId, cur.item.rev)
      void measureSilence(next.item.trackId, next.item.rev)
    }
    const t = planTransition({
      cur,
      next: { ...next, trackId: next.item.trackId },
      trail: gapless ? (silenceOf(cur.trackId, cur.item.rev)?.trail ?? 0) : 0,
      lead: gapless ? (silenceOf(next.item.trackId, next.item.rev)?.lead ?? 0) : 0,
      crossfade: sound.crossfade,
    })
    return t && { ...t, next }
  }

  async #prepare(plan: Plan) {
    if (this.#prepared === plan.key) return
    this.#prepared = plan.key
    const b = this.#deckB()
    this.#xB.gain.cancelScheduledValues(0)
    this.#xB.gain.value = 0
    this.#normB.gain.value = this.#gainOf(plan.next.item.loudnessDb)
    b.pause()
    if (this.#bUrl === plan.next.url && this.#bHls) {
      this.#bHls.startLoad(plan.cue)
      b.currentTime = plan.cue
      return
    }
    this.#HlsLib ??= import('hls.js').then((m) => m.default)
    const HlsCtor = await this.#HlsLib
    if (this.#prepared !== plan.key) return
    this.#bHls?.destroy()
    const hls = new HlsCtor({ startPosition: plan.cue, maxBufferLength: 20, maxMaxBufferLength: 30 })
    hls.on(HlsCtor.Events.ERROR, (_e, data) => {
      if (!data.fatal) return
      this.#log(`B hls 오류 ${data.details}`)
      hls.destroy()
      if (this.#bHls === hls) {
        this.#bHls = null
        this.#bUrl = null
        this.#prepared = null
      }
      if (this.#phase !== 'idle') this.#abort('B 스트림 오류')
    })
    hls.attachMedia(b)
    hls.loadSource(plan.next.url)
    this.#bHls = hls
    this.#bUrl = plan.next.url
  }

  /** 출발: B를 틀고, B가 실제로 어디 있는지 보고 게인 시각을 맞춘다 */
  async #start(plan: Plan) {
    this.#timer = null
    const b = this.#b
    const ctx = this.#ctx
    if (!b || !ctx || this.#plan?.key !== plan.key || this.a.paused || this.#phase !== 'armed') {
      this.#log(`출발 안 함 (${this.#phase}${this.#plan?.key !== plan.key ? ', 계획 바뀜' : ''}${this.a.paused ? ', 멈춤' : ''})`)
      return this.#disarm()
    }
    // 타이머가 늦게 깼으면(백그라운드 등) 그만: B가 늦게 들어오면 A 꼬리를 자르거나 공백이 더 길어진다. A가 평소대로 넘어간다
    const e = this.engine.currentEntry
    const late = this.a.currentTime > plan.at - (plan.target - plan.cue) * 0.5
    if (!e || `${e.trackId}@${e.start}` !== plan.cur || late) {
      this.#log(`출발 안 함 (${late ? `늦음 A ${this.a.currentTime.toFixed(2)}/${plan.at.toFixed(2)}` : '곡 바뀜'})`)
      return this.#disarm()
    }
    if (this.#prepared !== plan.key || b.readyState < 3 || Math.abs(b.currentTime - plan.cue) > 0.1) {
      this.#log(`B 준비 안 됨 (ready ${b.readyState}, ${b.currentTime.toFixed(2)}/${plan.cue.toFixed(2)})`)
      return this.#disarm()
    }
    this.#phase = 'starting'
    this.#emitState()
    try {
      await b.play()
    } catch {
      return this.#abort('B 재생 실패')
    }
    if (this.#phase !== 'starting') return
    // 실제로 소리가 나오기 시작할 때까지 (currentTime이 움직일 때까지) 기다린다
    const t0 = b.currentTime
    for (let i = 0; i < 40 && b.currentTime === t0; i++) await new Promise((r) => setTimeout(r, 10))
    if (this.#phase !== 'starting') return

    const anchor = Math.max(ctx.currentTime + 0.005, ctx.currentTime + (plan.target - b.currentTime) / (b.playbackRate || 1))
    const xa = this.#xA.gain
    const xb = this.#xB.gain
    xa.cancelScheduledValues(0)
    xb.cancelScheduledValues(0)
    xa.setValueAtTime(1, ctx.currentTime)
    xb.setValueAtTime(0, ctx.currentTime)
    if (plan.fade > 0) {
      xa.setValueCurveAtTime(curve(false), anchor, plan.fade)
      xb.setValueCurveAtTime(curve(true), anchor, plan.fade)
    } else {
      const d = plan.mode === 'bridge' ? SWAP : CUT
      xa.setValueAtTime(1, anchor)
      xa.linearRampToValueAtTime(0, anchor + d)
      xb.setValueAtTime(0, anchor)
      xb.linearRampToValueAtTime(1, anchor + d)
    }
    this.#phase = 'fading'
    this.#emitState()
    this.#log(
      `${plan.mode} ${plan.fade.toFixed(1)}s → ${plan.next.item.title}: A ${this.a.currentTime.toFixed(2)}/${plan.at.toFixed(2)} B ${b.currentTime.toFixed(2)}/${plan.target.toFixed(2)} (+${((anchor - ctx.currentTime) * 1000).toFixed(0)}ms)`,
    )
    const handAt = (anchor - ctx.currentTime + plan.fade + 0.05) * 1000
    this.#timer = setTimeout(() => this.#hand(plan), Math.max(0, handAt))
  }

  /** A가 이미 다음 곡에 있나: 같은 곡이 이어 붙어 있을 수 있어 곡 id만이 아니라 지금 곡 자리(plan.cur)를 벗어났는지도 본다 */
  #onNext(plan: Plan): boolean {
    const cur = this.engine.currentEntry
    if (!cur || cur.trackId !== plan.next.item.trackId) return false
    if (`${cur.trackId}@${cur.start}` !== plan.cur) return true
    // 한 곡뿐인 큐의 전체 반복: 다음 곡이 지금 곡 그 자리다. A가 곡 앞쪽으로 돌아왔으면 넘어간 것
    return plan.cur === `${plan.next.item.trackId}@${plan.next.start}` && this.a.currentTime < plan.at - 1
  }

  /** 넘김이 끝나 A는 조용하다: A를 다음 곡의 B와 같은 자리로 옮긴다 */
  #hand(plan: Plan) {
    this.#timer = null
    const b = this.#b
    if (!b || this.#phase !== 'fading') return
    // bridge는 B가 아직 A의 꼬리를 틀고 있을 수 있다: B가 다음 곡으로 넘어갈 때까지
    if (b.currentTime < plan.next.start + 0.05) {
      this.#timer = setTimeout(() => this.#hand(plan), 50)
      return
    }
    const latest = this.engine.upcoming()
    const cur = this.engine.currentEntry
    const already = this.#onNext(plan)
    // 그새 큐가 바뀌어 다음 곡이 달라졌으면 그만 (A가 소리를 되찾고 엔진이 정한 대로)
    if (!already && latest?.item.trackId !== plan.next.item.trackId) return this.#abort('다음 곡이 바뀜')
    this.#phase = 'handing'
    this.#emitState()
    this.#handStarted = performance.now()
    this.#corrections = 0
    this.#settleAt = 0
    this.#ownMoveUntil = performance.now() + 3000
    const offset = Math.max(0, b.currentTime - plan.next.start)
    if (already && cur) this.a.currentTime = cur.start + offset
    else this.engine.advance(latest!.index, offset)
    this.#syncTimer = setInterval(() => this.#sync(plan), 40)
  }

  /** A가 B와 같은 자리에서 돌면 A로 되돌린다 */
  #sync(plan: Plan) {
    const a = this.a
    const b = this.#b
    const ctx = this.#ctx
    if (!b || !ctx || this.#phase !== 'handing') return this.#stopSync()
    if (performance.now() - this.#handStarted > 15_000) return this.#abort('A가 15초 안에 못 따라옴')
    if (b.paused || b.ended) return this.#abort('B 멈춤')
    const cur = this.engine.currentEntry
    if (!cur || !this.#onNext(plan) || a.seeking || a.readyState < 3 || a.paused) {
      this.#settleAt = 0
      return
    }
    // 옮긴 직후엔 currentTime이 흔들린다: 조금 돌고 나서 잰다
    if (!this.#settleAt) this.#settleAt = performance.now()
    if (performance.now() - this.#settleAt < 120) return
    const drift = a.currentTime - cur.start - (b.currentTime - plan.next.start)
    if (Math.abs(drift) > SYNC_TOLERANCE && this.#corrections < 4) {
      this.#corrections++
      this.#ownMoveUntil = performance.now() + 1000
      a.currentTime = cur.start + (b.currentTime - plan.next.start) + 0.02 * this.#corrections
      this.#settleAt = 0
      return
    }
    this.#stopSync()
    const t = ctx.currentTime
    const xa = this.#xA.gain
    const xb = this.#xB.gain
    xa.cancelScheduledValues(0)
    xb.cancelScheduledValues(0)
    xa.setValueAtTime(xa.value, t)
    xb.setValueAtTime(xb.value, t)
    xa.linearRampToValueAtTime(1, t + SWAP)
    xb.linearRampToValueAtTime(0, t + SWAP)
    this.#log(`A로 돌아옴: 어긋남 ${(drift * 1000).toFixed(0)}ms, 고침 ${this.#corrections}번, ${Math.round(performance.now() - this.#handStarted)}ms`)
    setTimeout(() => this.#releaseB(), SWAP * 1000 + 30)
    this.#phase = 'idle'
    this.#plan = null
    this.#lastLeft = null
    this.#emitState()
  }

  #releaseB() {
    if (this.#phase !== 'idle') return
    this.#b?.pause()
    this.#bHls?.stopLoad()
    this.#prepared = null
  }

  /** 넘김을 버리고 A 소리를 되살린다 (언제 불러도 안전) */
  #abort(why: string) {
    this.#log(`취소: ${why}`)
    this.#clearTimer()
    if (this.#verifyTimer) clearTimeout(this.#verifyTimer)
    this.#verifyTimer = null
    this.#stopSync()
    const ctx = this.#ctx
    if (this.#routed && ctx) {
      const t = ctx.currentTime
      for (const [g, v] of [
        [this.#xA.gain, 1],
        [this.#xB.gain, 0],
      ] as const) {
        g.cancelScheduledValues(0)
        g.setValueAtTime(g.value, t)
        g.linearRampToValueAtTime(v, t + SWAP)
      }
    }
    this.#b?.pause()
    this.#prepared = null
    this.#phase = 'idle'
    this.#plan = null
    this.#lastLeft = null
    this.#emitState()
  }

  #verifyTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * A가 우리 모르게 움직였다 (이동·스트림 다시 부르기). 넘기는 중이면:
   * 엔진이 곡 경계에서 다음 곡으로 넘긴 것(다시 불러야 하는 경계는 끝나기 0.3초 전에 넘긴다)이면 그대로 두고 B에 맞추고,
   * 아니면(사용자가 옮김) 그만둔다. 판단할 때까지 A는 조용히
   */
  #moved() {
    if (performance.now() < this.#ownMoveUntil) return
    if (this.#phase === 'idle' || this.#phase === 'armed') return this.#clearTimer()
    const plan = this.#plan
    const ctx = this.#ctx
    // 엔진이 스스로 넘기는 건 곡 끝 0.3초 안에서만 (timeupdate가 0.25초 간격이라 넉넉히 1초). 그 밖은 사용자 조작
    if (!plan || !ctx || this.#lastLeft === null || this.#lastLeft > 1) return this.#abort('사용자 이동')
    const g = this.#xA.gain
    g.cancelScheduledValues(0)
    g.setValueAtTime(g.value, ctx.currentTime)
    g.linearRampToValueAtTime(0, ctx.currentTime + CUT)
    if (this.#verifyTimer) clearTimeout(this.#verifyTimer)
    this.#verifyTimer = setTimeout(() => {
      this.#verifyTimer = null
      if (this.#phase === 'idle' || this.#plan !== plan) return
      if (this.#onNext(plan)) return this.#log('엔진이 먼저 다음 곡으로 넘김: B에 맞춘다')
      this.#abort('사용자 이동')
    }, 300)
  }

  #disarm() {
    this.#clearTimer()
    if (this.#phase === 'armed' || this.#phase === 'starting') this.#phase = 'idle'
    this.#emitState()
  }

  #clearTimer() {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
    if (this.#phase === 'armed') this.#phase = 'idle'
  }

  #stopSync() {
    if (this.#syncTimer) clearInterval(this.#syncTimer)
    this.#syncTimer = null
  }

  #emitState() {
    this.#state[1]({ routed: this.#routed, phase: this.#phase })
  }

  #log(line: string) {
    this.log.push(`${new Date().toISOString().slice(11, 23)} ${line}`)
    if (this.log.length > 50) this.log.shift()
    if (import.meta.env.DEV) console.debug('[fx]', line)
  }

  dispose() {
    this.#off.abort()
    this.#abort('정리')
    this.#bHls?.destroy()
    this.#b?.remove()
    void this.#ctx?.close().catch(() => {})
  }
}

const CURVES = new Map<boolean, Float32Array>()
/** 등전력 크로스페이드 곡선 (커지는 쪽 sin, 작아지는 쪽 cos) */
function curve(rising: boolean): Float32Array {
  let c = CURVES.get(rising)
  if (!c) {
    c = new Float32Array(64)
    for (let i = 0; i < c.length; i++) {
      const x = (i / (c.length - 1)) * (Math.PI / 2)
      c[i] = rising ? Math.sin(x) : Math.cos(x)
    }
    CURVES.set(rising, c)
  }
  return c
}

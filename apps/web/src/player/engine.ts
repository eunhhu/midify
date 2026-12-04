/**
 * 재생 엔진. 프레임워크와 무관한 TS 클래스이고, 상태 변화는 emit 콜백으로, 서버에 알릴 일은 hooks로 내보낸다.
 *
 * 핵심 규칙
 * - <audio> 하나를 앱 수명 내내 재사용한다. (iOS는 사용자 제스처로 한 번 재생된 엘리먼트만 이후 자유롭게 재생)
 * - 큐 전체가 하나의 HLS 스트림이다. 곡 경계에서 src를 바꾸지 않으므로 백그라운드에서도 안 끊긴다.
 *   다음/이전 곡 = 같은 스트림 안에서 currentTime 이동.
 * - 스트림을 다시 불러야 하는 경우(큐 순서 변경, 새로 준비된 곡 이어 붙이기)는 지금 곡이 끝나는 순간(곡 경계)에 한다.
 *   지금 곡이 큐에 그대로 있으면 순서가 바뀌어도(다음에 재생·빼기·셔플) 지금 곡은 끊지 않는다.
 *   지금 곡 자체가 빠졌을 때만 바로 다시 부른다.
 * - "지금 곡"이 바뀌는 건 #setCurrent 한 곳에서만 판단한다 (trackId 기준). 같은 곡을 다시 불러도(재로드) 새 재생이 아님.
 */
import type { QueueItem, QueueState } from '@midify/server'
import type Hls from 'hls.js'
import { locate } from './timeline.ts'

export type PlaybackMode = 'native' | 'hlsjs'
/** 반복: 끔 / 큐 전체 / 한 곡 (사용자 설정. 셔플은 서버가 큐 순서로 처리) */
export type RepeatMode = 'off' | 'all' | 'one'

export interface EngineSnapshot {
  mode: PlaybackMode | null
  /** 지금 스트림에 올라가 있는 큐 (UI가 보는 최신 큐와 다를 수 있음) */
  loaded: QueueState | null
  /** 지금 곡의 큐 인덱스 (스트림에 올라가 있을 때만, 아니면 -1) */
  index: number
  item: QueueItem | null
  /** 곡 안에서의 위치/길이 (초) */
  position: number
  duration: number
  paused: boolean
  buffering: boolean
  /** 재생하려는데 아직 준비된 곡이 없음 (인제스트 대기) */
  waiting: boolean
  error: string | null
}

export const initialSnapshot: EngineSnapshot = {
  mode: null,
  loaded: null,
  index: -1,
  item: null,
  position: 0,
  duration: 0,
  paused: true,
  buffering: false,
  waiting: false,
  error: null,
}

/** 다 들은(또는 넘긴) 곡 한 번의 기록 */
export interface PlayReport {
  trackId: number
  listenedSec: number
  completed: boolean
}

export interface CurrentTrack {
  trackId: number
  /** 이 곡이 있던 큐 버전과 그 안의 위치 (서버 커서용) */
  version: number
  index: number
}

export interface EngineHooks {
  /** 지금 곡이 바뀜. prev는 방금까지 듣던 곡의 기록, next는 이제 재생(또는 준비 대기)하는 곡 */
  trackChanged?(e: { prev: PlayReport | null; next: CurrentTrack | null; position: number }): void
  /** 재생 중 주기적으로·일시정지할 때 (이어 듣기 위치 저장) */
  progress?(e: CurrentTrack & { position: number }): void
  /** 탭이 정말 닫힐 때 마지막 기록 (sendBeacon으로) */
  unload?(prev: PlayReport | null): void
  /** 큐 끝에 닿음 (다 들음·마지막 곡에서 다음 곡): 자동 재생 추천곡을 붙여 새 큐를 돌려준다. 안 붙으면 null (멈춘다) */
  queueEnd?(): Promise<QueueState | null>
}

function isAppleWebKit(): boolean {
  const ua = navigator.userAgent
  if (/Android/.test(ua)) return false
  // iPadOS는 데스크톱 UA(MacIntel)를 쓰므로 터치 포인트로 구분
  const iOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const macSafari = /Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|Edg|Firefox|OPR/.test(ua)
  return iOS || macSafari
}

/**
 * Apple(WebKit)은 네이티브 HLS가 백그라운드 재생에 가장 강하다 → 무조건 네이티브.
 * 그 외 브라우저는 canPlayType이 HLS를 'maybe'라고 해도 hls.js(MSE)를 쓴다. (동작이 검증된 쪽)
 */
export function pickMode(audio: HTMLMediaElement): PlaybackMode {
  const native = audio.canPlayType('application/vnd.apple.mpegurl') !== ''
  if (isAppleWebKit() && native) return 'native'
  if ('MediaSource' in window || 'ManagedMediaSource' in window) return 'hlsjs'
  if (native) return 'native'
  throw new Error('이 브라우저는 HLS 재생을 지원하지 않습니다')
}

/** iOS 오디오 잠금 해제용 짧은 무음 WAV */
function silenceUrl(): string {
  const samples = 2205 // 0.05s @ 44.1kHz mono 16bit
  const buf = new ArrayBuffer(44 + samples * 2)
  const v = new DataView(buf)
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); str(8, 'WAVE'); str(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, 44100, true); v.setUint32(28, 88200, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  str(36, 'data'); v.setUint32(40, samples * 2, true)
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }))
}

/** 큐에서 이 곡의 위치 (같은 곡이 여러 번이면 hint 우선) */
const queueIndexOf = (q: QueueState, trackId: number, hint: number) =>
  q.items[hint]?.trackId === trackId ? hint : q.items.findIndex((t) => t.trackId === trackId)

/**
 * 큐 인덱스 → 스트림(timeline) 안 위치. 스트림은 커서를 포함하는 준비된 구간이라 큐 전체가 아니다.
 * -1이면 그 곡은 이 스트림에 없다 (아직 준비 안 됐거나 구간 밖).
 */
const streamPos = (q: QueueState, queueIndex: number) => q.timeline.findIndex((e) => e.index === queueIndex)

const PROGRESS_EVERY_MS = 15_000
/** 곡이 이만큼 남았을 때 다음 곡(새 큐 순서)으로 갈아탄다: timeupdate가 0.25초 간격이라 경계를 넘기 전에 잡으려고 */
const SWITCH_LEAD = 0.3

export class PlayerEngine {
  readonly audio: HTMLAudioElement
  readonly mode: PlaybackMode
  #hls: Hls | null = null
  /** hls.js는 필요한 브라우저에서만 내려받는다 (iOS/Safari는 네이티브라 불필요) */
  #HlsLib: Promise<typeof Hls> | null = null
  #loaded: QueueState | null = null
  #latest: QueueState | null = null
  /** 지금 곡의 loaded.timeline 안 위치 */
  #pos = -1
  #pendingSeek: number | null = null
  #wantPlay = false
  /** 재생을 원하는데 곡이 아직 준비 안 됨: 준비되면 이 인덱스부터 시작 */
  #waitingFor: number | null = null
  #unlocked = false
  /** 순서가 바뀌어 당장 다시 불러야 하는데 백그라운드라 미룬 상태 */
  #reloadOnVisible = false
  /** 큐가 바뀌었지만 지금 곡은 그대로: 지금 곡이 끝날 때 새 큐로 갈아탄다 (뒤에 붙기만 했든 순서가 바뀌었든) */
  #extendPending = false
  /** #extendPending 동안 지금 곡의 최신 큐 인덱스 (스트림의 timeline.index는 옛 큐 기준이라 같은 곡이 여러 번이면 헷갈린다) */
  #pendingIndex = -1
  /** 아직 스트림을 안 불렀을 때(앱을 막 열어 이어 들을 곡만 보일 때) 막대로 옮겨 둔 위치. 재생을 누르면 여기서부터 */
  #resumeAt: { trackId: number; sec: number } | null = null
  #repeat: RepeatMode = 'off'
  #lastPositionPush = 0
  #lastProgress = 0
  /** 스트림을 새로 부를 때마다 +1. 비동기 로드가 끝났을 때 그새 다른 로드가 있었는지 판단 (큐 객체는 새로고침마다 바뀌므로 객체 비교 X) */
  #loadSeq = 0

  /** 지금 곡과 그 곡을 실제로 들은 시간 */
  #current: (CurrentTrack & { listened: number; lastPos: number; duration: number }) | null = null
  #lastTime = -1

  constructor(
    private readonly emit: (patch: Partial<EngineSnapshot>) => void,
    private readonly hooks: EngineHooks = {},
  ) {
    const a = document.createElement('audio')
    a.preload = 'auto'
    a.setAttribute('playsinline', '')
    a.style.display = 'none'
    document.body.appendChild(a)
    this.audio = a
    this.mode = pickMode(a)
    if (this.mode === 'hlsjs') this.#HlsLib = import('hls.js').then((m) => m.default)
    emit({ mode: this.mode })

    a.addEventListener('timeupdate', () => this.#tick())
    a.addEventListener('loadedmetadata', () => {
      if (this.#pendingSeek !== null) {
        a.currentTime = this.#pendingSeek
        this.#pendingSeek = null
      }
    })
    a.addEventListener('play', () => this.#setPaused(false))
    a.addEventListener('pause', () => {
      this.#setPaused(true)
      this.#reportProgress(true)
    })
    a.addEventListener('seeking', () => (this.#lastTime = -1))
    a.addEventListener('waiting', () => emit({ buffering: true }))
    a.addEventListener('playing', () => emit({ buffering: false, error: null }))
    a.addEventListener('ended', () => this.#onEnded())
    a.addEventListener('error', () => {
      if (!this.#loaded) return // 잠금 해제용 무음 등
      emit({ error: a.error?.message || `media error ${a.error?.code ?? ''}` })
    })

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        // 여기서 다시 부르면 홈 화면으로 나가는 순간 소리가 끊긴다. 이어 붙이기는 다음 곡 경계(또는 스트림 끝)에서
        this.#reportProgress(true)
      } else if (this.#reloadOnVisible) {
        this.#reloadKeepingPosition()
      }
    })
    window.addEventListener('pagehide', (e) => {
      if (e.persisted) return // bfcache: 돌아오면 이어서 재생되므로 아직 기록하지 않음
      this.hooks.unload?.(this.#finish(false))
    })

    this.#setupMediaSession()
  }

  // ------------------------------------------------------------------ 공개 API

  /** 사용자 제스처(클릭) 핸들러 맨 앞에서 동기로 호출. iOS에서 이후 비동기 play()를 허용받는다. */
  unlock() {
    if (this.#unlocked || this.#loaded) return
    this.#unlocked = true
    this.audio.src = silenceUrl()
    // 그새 진짜 스트림이 붙었으면 건드리지 않는다
    this.audio.play().then(() => !this.#loaded && this.audio.pause(), () => {})
  }

  /** 서버에서 받은 최신 큐 상태를 반영. play=true면 startIndex부터 새로 재생. */
  setQueue(state: QueueState, opts: { play?: boolean; startIndex?: number } = {}) {
    const first = this.#latest === null
    this.#latest = state
    if (opts.play) {
      this.#wantPlay = true
      const i = opts.startIndex ?? 0
      const p = streamPos(state, i)
      if (p >= 0) this.#load(state, p, 0, true)
      else this.#waitFor(i, state)
      return
    }
    if (!this.#loaded) {
      const i = this.#waitingFor
      // 재생 대기 중이었다면 그 곡이 준비되는 순간 시작
      const p = i !== null ? streamPos(state, i) : -1
      if (this.#wantPlay && p >= 0) return this.#load(state, p, 0, true)
      // 처음 열었을 때: 마지막으로 듣던 곡·위치를 보여준다 (재생 누르면 거기서부터)
      if (first || (!this.#wantPlay && i === null)) this.#showCursor(state)
      else if (i !== null) this.emit({ item: state.items[i] ?? null })
      return
    }
    if (state.playlistUrl === this.#loaded.playlistUrl) {
      this.#loaded = { ...this.#loaded, items: state.items }
      this.emit({ loaded: this.#loaded })
      return
    }
    this.#reconcile(state)
  }

  play() {
    this.#wantPlay = true
    if (this.#loaded) return void this.audio.play().catch((e) => this.emit({ error: String(e) }))
    const latest = this.#latest
    if (!latest || latest.items.length === 0) return
    const start = this.#waitingFor ?? Math.min(latest.cursorIndex, latest.items.length - 1)
    const offset = this.#waitingFor === null && start === latest.cursorIndex ? (this.#resumeFor(latest.items[start]?.trackId) ?? latest.cursorSec) : 0
    const p = streamPos(latest, start)
    if (p >= 0) this.#load(latest, p, offset, true)
    else this.#waitFor(start, latest)
  }

  pause() {
    this.#wantPlay = false
    this.audio.pause()
  }

  setRepeat(mode: RepeatMode) {
    this.#repeat = mode
  }

  toggle() {
    // audio.paused로만 보면 안 된다: unlock()의 무음 재생 중엔 paused=false라서 첫 클릭이 '일시정지'가 됨
    if (!this.#loaded || this.audio.paused) this.play()
    else this.pause()
  }

  next() {
    const loaded = this.#loaded
    const latest = this.#latest
    if (!loaded) {
      // 대기 중이면 그다음 곡을 기다린다
      if (latest && this.#waitingFor !== null && this.#waitingFor + 1 < latest.items.length) this.jumpTo(this.#waitingFor + 1)
      return
    }
    const tl = loaded.timeline
    // 큐가 바뀐 채 지금 곡을 듣는 중이면 지금 스트림의 다음 곡은 옛 순서다 → 새 큐의 다음 곡으로
    if (this.#extendPending) return this.#switchAfter(this.#pos, false)
    if (this.#pos + 1 < tl.length) return this.#seekStream(tl[this.#pos + 1]!.start)
    if (!latest) return
    const qi = this.#queueIndex(latest, this.#pos)
    if (qi >= 0 && qi + 1 < latest.items.length) this.jumpTo(qi + 1)
    else if (qi >= 0 && this.#repeat === 'all') this.jumpTo(0) // 큐 끝 → 처음으로
    else if (qi >= 0 && this.#repeat === 'off') this.#continueAtEnd(qi, false) // 큐 끝 → 추천곡 (자동 재생)
  }

  prev() {
    const tl = this.#loaded?.timeline
    if (!tl || this.#pos < 0) return
    const cur = tl[this.#pos]!
    if (this.audio.currentTime - cur.start > 3) return this.#seekStream(cur.start)
    if (this.#pos > 0 && !this.#extendPending) return this.#seekStream(tl[this.#pos - 1]!.start)
    // 스트림 맨 앞 곡이거나 큐가 바뀌었으면: 새 큐에서 그 앞 곡으로 (다른 구간일 수 있음)
    const latest = this.#latest
    const qi = latest ? this.#queueIndex(latest, this.#pos) : -1
    if (qi > 0) this.jumpTo(qi - 1)
    else this.#seekStream(cur.start)
  }

  /** 곡 안에서 위치 이동 (초) */
  seekTrack(sec: number) {
    const cur = this.#loaded?.timeline[this.#pos]
    if (!cur) return this.#moveResume(sec)
    this.#seekStream(cur.start + Math.min(Math.max(sec, 0), Math.max(cur.duration - 0.25, 0)))
  }

  /** 최신 큐의 i번째 곡으로. 아직 준비 안 된 곡이면 준비되는 대로 재생 */
  jumpTo(i: number) {
    const latest = this.#latest
    if (!latest || i < 0 || i >= latest.items.length) return
    this.#wantPlay = true
    const loaded = this.#loaded
    // 지금 스트림 안에 있으면 그냥 이동 (같은 버전일 때만: 위치가 같은 곡을 가리킴)
    const lp = loaded && loaded.version === latest.version ? streamPos(loaded, i) : -1
    if (lp >= 0) {
      this.#seekStream(loaded!.timeline[lp]!.start)
      void this.audio.play().catch(() => {})
      return
    }
    const p = streamPos(latest, i)
    if (p >= 0) this.#load(latest, p, 0, true)
    else this.#waitFor(i, latest) // 아직 준비 안 됐거나 지금 구간 밖 → 커서를 옮겨 서버가 받게 하고 기다림
  }

  /** 지금 곡 (큐 기준). 아직 스트림에 없으면 대기 중인 곡 */
  get current(): CurrentTrack | null {
    const c = this.#current
    return c ? { trackId: c.trackId, version: c.version, index: c.index } : null
  }

  // ------------------------------------------------------------------ 내부

  /** 지금 스트림의 timeline[pos] 곡이 state 큐에서 몇 번째인지. 큐가 바뀐 채 지금 곡을 듣는 중이면 그때 찾아 둔 위치를 먼저 본다 */
  #queueIndex(state: QueueState, pos: number): number {
    const e = this.#loaded?.timeline[pos]
    if (!e) return -1
    const hint = this.#extendPending && pos === this.#pos && this.#pendingIndex >= 0 ? this.#pendingIndex : e.index
    return queueIndexOf(state, e.trackId, hint)
  }

  #showCursor(state: QueueState) {
    const i = Math.min(state.cursorIndex, state.items.length - 1)
    const item = state.items[i] ?? null
    const duration = this.#durationAt(state, i)
    this.emit({ item, index: -1, position: item ? (this.#resumeFor(item.trackId) ?? state.cursorSec) : 0, duration })
  }

  #durationAt(state: QueueState, i: number) {
    const item = state.items[i]
    return state.timeline[streamPos(state, i)]?.duration ?? (item?.durationMs ? item.durationMs / 1000 : 0)
  }

  /** 옮겨 둔 이어 듣기 위치 (그 곡일 때만) */
  #resumeFor(trackId: number | undefined): number | null {
    return this.#resumeAt && this.#resumeAt.trackId === trackId ? this.#resumeAt.sec : null
  }

  /** 스트림을 부르기 전: 보이는 곡(이어 들을 곡)의 시작 위치만 옮긴다 */
  #moveResume(sec: number) {
    const latest = this.#latest
    if (this.#loaded || this.#waitingFor !== null || !latest || latest.items.length === 0) return
    const i = Math.min(latest.cursorIndex, latest.items.length - 1)
    const item = latest.items[i]
    if (!item) return
    const s = Math.min(Math.max(sec, 0), Math.max(this.#durationAt(latest, i) - 0.25, 0))
    this.#resumeAt = { trackId: item.trackId, sec: s }
    this.emit({ position: s })
  }

  /**
   * 지금 곡이 바뀌었는지 판단하는 유일한 곳. 같은 곡이면 위치(index/version)만 갱신.
   * 바뀌었으면 이전 곡 기록과 새 곡을 hooks로 알린다.
   */
  #setCurrent(next: CurrentTrack | null, duration = 0, position = 0) {
    const cur = this.#current
    if (next && cur && cur.trackId === next.trackId) {
      cur.index = next.index
      cur.version = next.version
      if (duration) cur.duration = duration
      return
    }
    if (!next && !cur) return
    const prev = this.#finish(true)
    this.#current = next ? { ...next, listened: 0, lastPos: 0, duration } : null
    this.#lastTime = -1
    this.hooks.trackChanged?.({ prev, next, position })
  }

  /** 지금 곡 기록을 마감한다 (끝까지 들었는지는 마지막 위치로 판단) */
  #finish(keep: boolean): PlayReport | null {
    const cur = this.#current
    if (!cur) return null
    const report: PlayReport = {
      trackId: cur.trackId,
      listenedSec: Math.round(cur.listened * 10) / 10,
      // 끝까지 갔더라도 대부분을 건너뛰었으면(끝으로 탐색) 완주가 아니다
      completed: cur.duration > 0 && cur.lastPos >= cur.duration - 3 && cur.listened >= Math.min(30, cur.duration * 0.5),
    }
    if (!keep) {
      cur.listened = 0
      this.#lastTime = -1
    }
    return report
  }

  /**
   * 아직 인제스트 중인 곡을 기다린다. 이전 스트림은 내려놓는다:
   * 남겨두면 나중 재로드가 이전 곡의 인덱스·일시정지 상태를 물려받는다.
   */
  #waitFor(index: number, state: QueueState) {
    this.#waitingFor = index
    this.#loadSeq++ // 진행 중이던 hls.js 로드 취소
    this.#hls?.destroy()
    this.#hls = null
    this.audio.pause()
    this.#loaded = null
    this.#pos = -1
    const item = state.items[index] ?? null
    this.emit({ waiting: true, loaded: null, index: -1, item, position: 0, duration: item?.durationMs ? item.durationMs / 1000 : 0 })
    // 커서가 이 곡으로 와야 서버가 이 곡부터 받는다
    this.#setCurrent(item ? { trackId: item.trackId, index, version: state.version } : null)
  }

  /** pos: state.timeline 안 위치 */
  #load(state: QueueState, pos: number, offset: number, play: boolean) {
    const entry = state.timeline[pos]
    if (!state.playlistUrl || !entry) return
    this.#loaded = state
    this.#pos = pos
    this.#waitingFor = null
    this.#extendPending = false
    this.#pendingIndex = -1
    this.#resumeAt = null
    this.#reloadOnVisible = false
    const target = entry.start + offset

    const seq = ++this.#loadSeq

    if (this.mode === 'native') {
      this.#pendingSeek = target
      this.audio.src = state.playlistUrl
      // 제스처 스택 안에서 불렸다면 여기서 바로 play()가 나가야 iOS가 허용한다
      if (play) void this.audio.play().catch((e) => this.emit({ error: String(e) }))
    } else {
      const url = state.playlistUrl
      void this.#HlsLib!.then((HlsCtor) => {
        if (seq !== this.#loadSeq) return // 그새 다른 스트림을 부름
        this.#hls?.destroy()
        const hls = new HlsCtor({ startPosition: target, maxBufferLength: 60 })
        hls.on(HlsCtor.Events.ERROR, (_e, data) => {
          if (!data.fatal) return
          if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR) hls.startLoad()
          else if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError()
          else this.emit({ error: `hls.js: ${data.details}` })
        })
        hls.attachMedia(this.audio)
        hls.loadSource(url)
        this.#hls = hls
        if (play) void this.audio.play().catch((e) => this.emit({ error: String(e) }))
      })
    }
    this.emit({ loaded: state, waiting: false, error: null })
    this.#emitTrack(offset)
  }

  #reconcile(state: QueueState) {
    const cur = this.#loaded!.timeline[this.#pos]
    const qi = this.#queueIndex(state, this.#pos)
    const np = qi >= 0 ? streamPos(state, qi) : -1
    if (np < 0) {
      // 지금 곡이 새 스트림에 없음 (큐에서 빠짐 등): 지금 바로 (백그라운드면 돌아왔을 때)
      if (document.hidden && !this.audio.paused) this.#reloadOnVisible = true
      else this.#reloadKeepingPosition()
    } else if (this.audio.paused) {
      this.#reloadKeepingPosition() // 멈춰 있으면 들리는 영향이 없으니 바로
    } else {
      // 지금 곡은 그대로 두고, 끝나는 순간 새 큐의 다음 곡으로 (#tick → #switchAfter).
      // 순서가 바뀌었든 뒤에 붙기만 했든 지금 곡은 끊지 않는다
      this.#extendPending = true
      this.#pendingIndex = qi
      // 지금 곡의 새 큐 위치는 바로 알린다 (큐 화면 강조, 이어 듣기 커서, "다음에 재생" 끼울 자리)
      if (cur) this.#setCurrent({ trackId: cur.trackId, index: qi, version: state.version })
      this.emit({ index: qi })
    }
  }

  /**
   * 큐가 바뀐 뒤 지금 곡(timeline[pos])이 끝났거나 넘길 때: 새 큐에서 그 곡 다음 곡으로 스트림을 갈아탄다.
   * 다음 곡이 아직 준비 중이면 기다리고, 큐 끝이면 새 큐 기준으로 지금 곡까지만 남긴다.
   */
  #switchAfter(pos: number, ended: boolean) {
    const latest = this.#latest
    const loaded = this.#loaded
    const cur = loaded?.timeline[pos]
    if (!latest || !loaded || !cur) return
    const qi = this.#queueIndex(latest, pos)
    this.#extendPending = false
    const playing = !this.audio.paused || this.#wantPlay
    const next = qi + 1
    // 끝까지 들었을 때만 완주로 (다음 곡 버튼으로 넘긴 건 아님)
    if (ended && this.#current?.trackId === cur.trackId) this.#current.lastPos = this.#current.duration
    if (qi >= 0 && next >= latest.items.length && this.#repeat === 'all' && latest.items.length > 0) {
      return this.jumpTo(0) // 큐 전체 반복: 처음으로
    }
    if (qi < 0 || next >= latest.items.length) {
      // 큐 끝이거나 지금 곡이 빠짐: 새 큐로 다시 불러 거기서 자연스럽게 끝나게
      this.#pos = pos
      return this.#reloadKeepingPosition()
    }
    const p = streamPos(latest, next)
    if (p >= 0) return this.#load(latest, p, 0, playing)
    this.#wantPlay = playing
    this.#waitFor(next, latest)
  }

  /** 한 곡 반복: timeline[pos] 곡을 처음부터. 한 바퀴를 들은 기록으로 남긴다 (같은 곡이라 #setCurrent는 새 곡으로 안 친다) */
  #restart(pos: number) {
    const e = this.#loaded?.timeline[pos]
    if (!e) return
    const cur = this.#current
    if (cur && cur.trackId === e.trackId) {
      cur.lastPos = cur.duration
      const prev = this.#finish(false)
      this.hooks.trackChanged?.({ prev, next: { trackId: cur.trackId, index: cur.index, version: cur.version }, position: 0 })
    }
    this.#pos = pos
    this.#seekStream(e.start)
  }

  #reloadKeepingPosition() {
    const latest = this.#latest
    const loaded = this.#loaded
    if (!latest || !loaded) return
    const cur = loaded.timeline[this.#pos]
    if (!cur) return
    const playing = !this.audio.paused
    const qi = this.#queueIndex(latest, this.#pos)
    const np = qi >= 0 ? streamPos(latest, qi) : -1
    if (np >= 0) return this.#load(latest, np, Math.max(this.audio.currentTime - cur.start, 0), playing)
    // 지금 곡이 큐에 그대로 있는데 새 스트림 구간 밖이면(드묾) 지금 스트림을 계속 쓴다
    if (qi >= 0) {
      this.#extendPending = false
      this.#pendingIndex = -1
      this.#reloadOnVisible = false
      return this.#emitTrack(Math.max(this.audio.currentTime - cur.start, 0))
    }
    // 지금 곡이 큐에서 빠짐 → 그 자리의 곡으로
    const target = Math.min(cur.index, latest.items.length - 1)
    if (target < 0) return
    const tp = streamPos(latest, target)
    if (tp >= 0) this.#load(latest, tp, 0, playing)
    else this.#waitFor(target, latest)
  }

  #onEnded() {
    const latest = this.#latest
    const loaded = this.#loaded
    if (latest && loaded) {
      if (this.#current) this.#current.lastPos = this.#current.duration // 끝까지 들음
      if (this.#repeat === 'one') {
        this.#restart(loaded.timeline.length - 1)
        return void this.audio.play().catch(() => {})
      }
      const qi = this.#queueIndex(latest, loaded.timeline.length - 1)
      if (qi >= 0 && qi + 1 >= latest.items.length && this.#repeat === 'all') return this.jumpTo(0)
      if (qi >= 0 && qi + 1 < latest.items.length) {
        const p = streamPos(latest, qi + 1)
        if (p >= 0) return this.#load(latest, p, 0, true)
        // 다음 곡이 아직 인제스트 중: 준비되면 setQueue에서 그 곡부터 이어서 재생
        this.#wantPlay = true
        return this.#waitFor(qi + 1, latest)
      }
      // 큐 끝: 자동 재생이 켜져 있으면 추천곡을 받아 이어서
      if (qi >= 0 && this.#repeat === 'off') return this.#continueAtEnd(qi, true)
    }
    this.#wantPlay = false
    this.#setCurrent(null) // 큐 끝: 마지막 곡 기록
  }

  #extendingAtEnd = false
  /** 다음 곡을 눌러 추천곡을 받는 사이 지금 곡이 끝남: 받아 와서 붙은 게 없으면 멈춘다 */
  #endedWhileExtending = false
  /**
   * 큐 끝(다 들음 ended · 마지막 곡에서 다음 곡): 서버에 추천곡을 붙여 달라고 하고, 지금 곡 뒤에 곡이 생기면 그 곡으로.
   * 곡이 바뀔 때 미리 붙여 두지만 그 요청이 실패했거나 자동 재생을 나중에 켰으면 여기서 받아 온다.
   * 붙은 게 없으면(자동 재생 끔·요청 실패): 다 들은 거면 멈추고, 다음 곡을 누른 거면 지금 곡을 그대로 둔다
   */
  #continueAtEnd(qi: number, ended: boolean) {
    if (this.#extendingAtEnd) {
      if (ended) this.#endedWhileExtending = true
      return
    }
    this.#endedWhileExtending = false
    const stop = () => {
      this.emit({ waiting: false })
      if (!ended) return
      this.#wantPlay = false
      this.#setCurrent(null) // 큐 끝: 마지막 곡 기록
    }
    if (!this.hooks.queueEnd) return stop()
    this.#extendingAtEnd = true
    const track = this.#current?.trackId
    if (ended) this.#wantPlay = true
    this.emit({ waiting: true })
    void this.hooks
      .queueEnd()
      .catch(() => null)
      .then((r) => {
        this.#extendingAtEnd = false
        if (this.#endedWhileExtending) ended = true
        this.#endedWhileExtending = false
        // 그새 다른 곡을 골랐으면 그쪽이 맞다 (기다림 표시도 그쪽이 정한다)
        if (this.#current?.trackId !== track) return
        // 이전 요청의 응답만 잃어버렸어도(서버엔 붙음) 다시 물으면 added 0이다: 붙은 수가 아니라 뒤에 곡이 있는지로 본다
        const latest = this.#latest
        const state = r && (!latest || r.version >= latest.version) ? r : latest
        // 지금 곡이 없으면(큐 끝에서 멈춤) 받은 자리 그대로
        const i = !state ? -1 : track !== undefined ? queueIndexOf(state, track, qi) : qi < state.items.length ? qi : -1
        if (state && i >= 0 && i + 1 < state.items.length) {
          if (!ended || this.#wantPlay) return this.setQueue(state, { play: true, startIndex: i + 1 })
          // 기다리는 사이 멈춤을 눌렀으면 다음 곡에 멈춘 채로
          const p = streamPos(state, i + 1)
          if (p >= 0) {
            this.#latest = state
            return this.#load(state, p, 0, false)
          }
        }
        if (r && (!latest || r.version > latest.version)) this.setQueue(r)
        stop()
      })
  }

  #seekStream(t: number) {
    if (this.#pendingSeek !== null) this.#pendingSeek = t
    else this.audio.currentTime = t
    this.#lastTime = -1
    this.#tick(true)
  }

  #tick(force = false) {
    const loaded = this.#loaded
    if (!loaded) return
    const t = this.#pendingSeek ?? this.audio.currentTime
    const i = locate(loaded.timeline, t)
    if (i < 0) return

    // 실제로 들은 시간: 재생 중 정상 진행분만 (탐색 점프는 제외)
    const cur = this.#current
    if (cur && !this.audio.paused && this.#lastTime >= 0) {
      const d = t - this.#lastTime
      if (d > 0 && d < 2) cur.listened += d
    }
    this.#lastTime = t

    if (i !== this.#pos) {
      // 곡 경계를 넘음. 큐가 바뀌어 있었으면 옛 순서의 다음 곡 대신 새 큐의 다음 곡으로 (곡 사이 공백처럼 들림). 백그라운드여도
      if (this.#repeat === 'one' && i === this.#pos + 1 && !force) return this.#restart(this.#pos) // 한 곡 반복: 다시 처음으로
      if (this.#extendPending && i === this.#pos + 1 && !force) return this.#switchAfter(this.#pos, true)
      this.#pos = i
      if (this.#extendPending) {
        this.#pendingIndex = -1 // 찾아 둔 위치는 원래 곡 것
        return this.#reloadKeepingPosition() // 탐색으로 건너뜀: 그 곡 위치 그대로 새 스트림에서
      }
      this.#emitTrack(t - loaded.timeline[i]!.start)
      return
    }
    const entry = loaded.timeline[i]!
    // 곡이 거의 끝남: 한 곡 반복이면 처음으로, 큐가 바뀌어 있으면 경계를 넘기 전에 새 큐로 (옛 순서의 다음 곡이 잠깐 들리지 않게)
    if (!this.audio.paused && entry.start + entry.duration - t <= SWITCH_LEAD) {
      if (this.#repeat === 'one') return this.#restart(i)
      if (this.#extendPending) return this.#switchAfter(i, true)
    }
    const position = t - entry.start
    if (cur) cur.lastPos = position
    this.emit({ position })
    this.#pushPosition(position, force)
    this.#reportProgress(false)
  }

  #emitTrack(position: number) {
    const loaded = this.#loaded
    const entry = loaded?.timeline[this.#pos]
    if (!loaded || !entry) return
    const item = loaded.items[entry.index] ?? null
    this.emit({ index: entry.index, item, duration: entry.duration, position })
    this.#setCurrent({ trackId: entry.trackId, index: entry.index, version: loaded.version }, entry.duration, position)
    if (this.#current) this.#current.lastPos = position
    if ('mediaSession' in navigator && item) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: item.title,
        artist: item.artist,
        album: item.album ?? '',
        artwork: item.artworkUrl ? [{ src: item.artworkUrl, sizes: '600x600', type: 'image/jpeg' }] : [],
      })
    }
    this.#pushPosition(position, true)
  }

  #reportProgress(force: boolean) {
    const cur = this.#current
    if (!cur || !this.#loaded) return
    const now = performance.now()
    if (!force && now - this.#lastProgress < PROGRESS_EVERY_MS) return
    this.#lastProgress = now
    this.hooks.progress?.({ trackId: cur.trackId, index: cur.index, version: cur.version, position: cur.lastPos })
  }

  /** 잠금화면 스크러버를 큐 전체가 아니라 '현재 곡' 기준으로 덮어쓴다 */
  #pushPosition(position: number, force: boolean) {
    if (!('mediaSession' in navigator)) return
    const now = performance.now()
    if (!force && now - this.#lastPositionPush < 1000) return
    this.#lastPositionPush = now
    const entry = this.#loaded?.timeline[this.#pos]
    if (!entry || !(entry.duration > 0)) return
    try {
      navigator.mediaSession.setPositionState({
        duration: entry.duration,
        position: Math.min(Math.max(position, 0), entry.duration),
        playbackRate: this.audio.playbackRate || 1,
      })
    } catch {
      /* 일부 브라우저는 미지원 */
    }
  }

  #setPaused(paused: boolean) {
    this.emit({ paused })
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = paused ? 'paused' : 'playing'
  }

  #setupMediaSession() {
    if (!('mediaSession' in navigator)) return
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler)
      } catch {
        /* 미지원 액션 */
      }
    }
    set('play', () => this.play())
    set('pause', () => this.pause())
    set('stop', () => this.pause())
    set('nexttrack', () => this.next())
    set('previoustrack', () => this.prev())
    set('seekto', (d) => {
      if (d.seekTime != null) this.seekTrack(d.seekTime)
    })
    // seek ±10초 핸들러가 있으면 iOS 잠금화면이 이전/다음 곡 대신 ±10초 버튼을 보여준다
    set('seekbackward', null)
    set('seekforward', null)
  }
}

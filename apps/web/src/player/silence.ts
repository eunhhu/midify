/**
 * 곡 앞뒤 무음 길이 재기 (gapless: 곡 끝·시작의 무음을 건너뛰고 바로 잇는다).
 *
 * YouTube 음원은 앞뒤에 0.5~3초씩 무음이 붙은 경우가 많다 (재 보니 곡 사이 공백 0.8~2.7초가 거의 다 이것).
 * 서버엔 디코더가 없으니 브라우저가 앞 두 조각·뒤 두 조각만 받아 decodeAudioData로 풀어서 잰다.
 * 조각 URL은 큐 스트림과 같아서(?r=rev, 영구 캐시) 어차피 받을 걸 한 번 더 받지 않는다.
 * 결과는 곡·rev마다 이 기기에 기억한다 (localStorage).
 */

export interface Silence {
  /** 곡 앞 무음 (초). 이만큼 건너뛰고 시작해도 들리는 소리는 그대로 */
  lead: number
  /** 곡 끝 무음 (초) */
  trail: number
}

/** -56 dBFS 아래를 무음으로 본다 (잡음이 깔린 녹음은 무음이 아니라 안 자른다) */
const THRESHOLD = 0.0015
/** 자르는 쪽 여유: 소리 시작·끝을 조금이라도 먹지 않게 */
const LEAD_MARGIN = 0.02
const TRAIL_MARGIN = 0.03
/** 이보다 긴 무음은 일부러 둔 것일 수 있어 이만큼만 자른다 */
const MAX_TRIM = 6

const KEY = 'midify.silence'
const MAX_SAVED = 800

type Saved = Record<string, [number, number]>
let memory: Map<string, Silence> | null = null
const pending = new Map<string, Promise<Silence | null>>()
/** 못 잰 곡: 잠시 다시 안 잰다 (재생 중 매 틱 다시 받지 않게) */
const failedUntil = new Map<string, number>()

const keyOf = (trackId: number, rev: number) => `${trackId}:${rev}`

function mem(): Map<string, Silence> {
  if (memory) return memory
  memory = new Map()
  try {
    const saved = (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Saved
    for (const [k, v] of Object.entries(saved)) if (Array.isArray(v)) memory.set(k, { lead: Number(v[0]) || 0, trail: Number(v[1]) || 0 })
  } catch {
    /* 깨졌으면 새로 잰다 */
  }
  return memory
}

function save() {
  try {
    const entries = [...mem().entries()].slice(-MAX_SAVED)
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries.map(([k, s]) => [k, [s.lead, s.trail]]))))
  } catch {
    /* 저장 못 해도 이번엔 쓴다 */
  }
}

/** 이미 잰 값 (안 쟀으면 null). 재생 중 경계 계산에서 바로 쓴다 */
export function silenceOf(trackId: number, rev: number): Silence | null {
  return mem().get(keyOf(trackId, rev)) ?? null
}

/** 재 둔다 (이미 쟀거나 재는 중이면 그걸). 실패하면 null: 그 곡은 무음을 안 자른다 */
export function measureSilence(trackId: number, rev: number): Promise<Silence | null> {
  const k = keyOf(trackId, rev)
  const known = mem().get(k)
  if (known) return Promise.resolve(known)
  if ((failedUntil.get(k) ?? 0) > Date.now()) return Promise.resolve(null)
  let p = pending.get(k)
  if (!p) {
    p = measure(trackId, rev)
      .then((s) => {
        mem().delete(k)
        mem().set(k, s)
        save()
        return s
      })
      .catch(() => {
        failedUntil.set(k, Date.now() + 5 * 60_000)
        return null
      })
      .finally(() => pending.delete(k))
    pending.set(k, p)
  }
  return p
}

let decoder: OfflineAudioContext | null = null

async function measure(trackId: number, rev: number): Promise<Silence> {
  const base = `/hls/tracks/${trackId}/`
  const text = await fetch(`${base}index.m3u8`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
  const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(text)?.[1]
  const segs = text.split(/\r?\n/).filter((l) => l && !l.startsWith('#'))
  if (!init || segs.length === 0) throw new Error('bad playlist')
  const get = (uri: string) =>
    fetch(`${base}${uri}?r=${rev}`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))

  decoder ??= new OfflineAudioContext(2, 1, 44100)
  const initBuf = await get(init)
  const decode = async (uris: string[]) => decoder!.decodeAudioData(concat([initBuf, ...(await Promise.all(uris.map(get)))]))

  const head = await decode(segs.slice(0, 2))
  const tail = segs.length > 2 ? await decode(segs.slice(-2)) : head
  return {
    lead: clampTrim(firstLoud(head) - LEAD_MARGIN),
    trail: clampTrim(tail.duration - lastLoud(tail) - TRAIL_MARGIN),
  }
}

const clampTrim = (sec: number) => Math.round(Math.min(Math.max(sec, 0), MAX_TRIM) * 1000) / 1000

function concat(bufs: ArrayBuffer[]): ArrayBuffer {
  const out = new Uint8Array(bufs.reduce((n, b) => n + b.byteLength, 0))
  let p = 0
  for (const b of bufs) {
    out.set(new Uint8Array(b), p)
    p += b.byteLength
  }
  return out.buffer
}

const channels = (b: AudioBuffer) => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i))

function firstLoud(b: AudioBuffer): number {
  const chs = channels(b)
  for (let i = 0; i < b.length; i++) for (const c of chs) if (Math.abs(c[i]!) > THRESHOLD) return i / b.sampleRate
  return b.duration
}

function lastLoud(b: AudioBuffer): number {
  const chs = channels(b)
  for (let i = b.length - 1; i >= 0; i--) for (const c of chs) if (Math.abs(c[i]!) > THRESHOLD) return (i + 1) / b.sampleRate
  return 0
}

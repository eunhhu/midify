/**
 * 소리 설정 (음량 평준화 · gapless · 크로스페이드 · 이퀄라이저). 기기마다 따로 기억한다 (localStorage):
 * 이어폰·스피커가 기기마다 달라서. 실제 처리는 player/fx.ts.
 */
import { createStore } from 'solid-js/store'

export type EqPresetId = 'flat' | 'bass' | 'treble' | 'vocal' | 'acoustic' | 'electronic' | 'custom'

export interface SoundSettings {
  /** 곡마다 음량을 맞춘다 (YouTube 라우드니스 기준으로 큰 곡을 줄인다) */
  normalize: boolean
  /** 곡 끝·시작의 무음을 건너뛰고 바로 잇는다 */
  gapless: boolean
  /** 크로스페이드 길이(초). 0 = 끔 */
  crossfade: number
  eq: { preset: EqPresetId; gains: number[] }
}

export const CROSSFADE_MAX = 12
export const EQ_MAX_DB = 12

/** 5밴드: 양 끝은 쉘빙, 가운데 셋은 피킹 */
export const EQ_BANDS: { freq: number; type: BiquadFilterType; label: string }[] = [
  { freq: 60, type: 'lowshelf', label: '60' },
  { freq: 230, type: 'peaking', label: '230' },
  { freq: 910, type: 'peaking', label: '910' },
  { freq: 3600, type: 'peaking', label: '3.6k' },
  { freq: 14000, type: 'highshelf', label: '14k' },
]

export const EQ_PRESETS: { id: Exclude<EqPresetId, 'custom'>; name: string; gains: number[] }[] = [
  { id: 'flat', name: '끔', gains: [0, 0, 0, 0, 0] },
  { id: 'bass', name: '저음 강조', gains: [6, 4, 0, 0, 0] },
  { id: 'treble', name: '고음 강조', gains: [0, 0, 0, 3, 6] },
  { id: 'vocal', name: '보컬', gains: [-2, -1, 3, 4, 1] },
  { id: 'acoustic', name: '어쿠스틱', gains: [3, 2, 0, 2, 3] },
  { id: 'electronic', name: '일렉트로닉', gains: [5, 2, -1, 2, 4] },
]

export const DEFAULT_SOUND: SoundSettings = { normalize: true, gapless: true, crossfade: 0, eq: { preset: 'flat', gains: [0, 0, 0, 0, 0] } }

const KEY = 'midify.sound'
const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d)

/** 저장값 읽기: 모르는 값·범위 밖은 기본값으로 */
export function parseSound(raw: unknown): SoundSettings {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Partial<SoundSettings>
  const gains = EQ_BANDS.map((_, i) => num(v.eq?.gains?.[i], -EQ_MAX_DB, EQ_MAX_DB, 0))
  const preset = [...EQ_PRESETS.map((p) => p.id), 'custom'].includes(v.eq?.preset as string) ? (v.eq!.preset as EqPresetId) : 'flat'
  return {
    normalize: typeof v.normalize === 'boolean' ? v.normalize : DEFAULT_SOUND.normalize,
    gapless: typeof v.gapless === 'boolean' ? v.gapless : DEFAULT_SOUND.gapless,
    crossfade: Math.round(num(v.crossfade, 0, CROSSFADE_MAX, 0)),
    eq: { preset, gains },
  }
}

function load(): SoundSettings {
  try {
    return parseSound(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return parseSound(null)
  }
}

const [sound, setSound] = createStore<SoundSettings>(load())
export { sound }

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(sound))
  } catch {
    /* 저장 못 해도 이번엔 적용 */
  }
}

export function setNormalize(on: boolean) {
  setSound('normalize', on)
  persist()
}
export function setGapless(on: boolean) {
  setSound('gapless', on)
  persist()
}
export function setCrossfade(sec: number) {
  setSound('crossfade', Math.round(num(sec, 0, CROSSFADE_MAX, 0)))
  persist()
}
export function setEqPreset(id: Exclude<EqPresetId, 'custom'>) {
  const p = EQ_PRESETS.find((x) => x.id === id)
  if (!p) return
  setSound('eq', { preset: id, gains: [...p.gains] })
  persist()
}
/** 밴드 하나를 손으로 바꾸면 '사용자 지정' (프리셋과 같아지면 그 프리셋 이름으로) */
export function setEqGain(band: number, db: number) {
  const gains = sound.eq.gains.map((g, i) => (i === band ? Math.round(num(db, -EQ_MAX_DB, EQ_MAX_DB, 0)) : g))
  const same = EQ_PRESETS.find((p) => p.gains.every((g, i) => g === gains[i]))
  setSound('eq', { preset: same?.id ?? 'custom', gains })
  persist()
}

export const eqActive = (s: SoundSettings = sound) => s.eq.gains.some((g) => g !== 0)

/**
 * 음량 평준화 게인(dB). loudnessDb = YouTube 라우드니스(-14 LUFS 기준 상대값, 서버 QueueItem.loudnessDb).
 * 줄이기만 한다 (YouTube와 같음, 키우면 리미터 없이 찢어질 수 있다). 모르면 0dB
 */
export const normGainDb = (loudnessDb: number | null | undefined) =>
  typeof loudnessDb === 'number' && Number.isFinite(loudnessDb) ? Math.min(0, Math.max(-12, -loudnessDb)) : 0

export const dbToGain = (db: number) => 10 ** (db / 20)

/** EQ로 키운 만큼 미리 줄여 찢어지지 않게 */
export const eqPreampDb = (gains: number[]) => -Math.max(0, ...gains)

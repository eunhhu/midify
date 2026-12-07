/**
 * 음량 (데스크톱 웹). 휴대폰·태블릿은 기기 버튼으로: iOS는 웹에서 음량을 바꿀 수 없다.
 * 기기마다 기억한다 (localStorage).
 */
import { createSignal } from 'solid-js'
import { fx } from '../player/store.ts'

const KEY = 'midify.volume'
const clamp = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1))

const saved = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { level?: number; muted?: boolean } | null
    return { level: clamp(v?.level ?? 1), muted: !!v?.muted }
  } catch {
    return { level: 1, muted: false }
  }
})()

const [volume, setLevel] = createSignal(saved.level)
const [muted, setMuted] = createSignal(saved.muted)
export { muted, volume }

function apply() {
  // 음량 평준화·소리 처리와 한곳에서 합친다 (player/fx.ts)
  fx().setOutputVolume(volume(), muted())
  try {
    localStorage.setItem(KEY, JSON.stringify({ level: volume(), muted: muted() }))
  } catch {
    /* 저장 못 해도 이번엔 적용 */
  }
}

export function setVolume(v: number) {
  setLevel(clamp(v))
  if (muted() && v > 0) setMuted(false)
  apply()
}

/** M 키·음량 아이콘: 음소거 켜고 끄기 (0까지 내려 둔 상태면 절반으로 올린다) */
export function toggleMute() {
  if (volume() === 0) {
    setLevel(0.5)
    setMuted(false)
  } else setMuted(!muted())
  apply()
}

/** 앱 시작 때 한 번: 저장해 둔 음량을 <audio>에 */
export const installVolume = apply

/** 음량 막대를 보일 기기: 마우스를 쓰는 기기 (손가락 기기는 기기 버튼으로) */
export const canSetVolume = () => matchMedia('(hover: hover) and (pointer: fine)').matches

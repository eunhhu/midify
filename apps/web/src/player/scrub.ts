/**
 * 재생 위치 막대(components/PlayerBar.tsx Scrubber)와 가사(components/Lyrics.tsx) 사이의 약속.
 * - 막대를 끄는 동안 그 위치(가사 줄에 붙인 값)를 알린다 → 가사가 그 줄로 따라간다
 * - 지금 화면에 보이는 싱크 가사가 자기 줄 시각을 알려 둔다 → 막대가 그 시각에 붙는다(스냅)
 */
import { createSignal } from 'solid-js'

/** 막대를 끄는 중이면 놓았을 때 갈 위치(초). 아니면 null */
export const [scrubTarget, setScrubTarget] = createSignal<number | null>(null)

interface Source {
  el: () => HTMLElement | undefined
  times: () => number[]
}
const sources = new Set<Source>()

/** 가사 화면이 자기 줄 시각을 등록한다. 돌려준 함수로 해제 */
export function addLyricSource(src: Source): () => void {
  sources.add(src)
  return () => void sources.delete(src)
}

/** 지금 보이는 가사의 줄 시각 (안 보이면 빈 목록: 숨어 있는 가사(display:none)엔 붙지 않는다) */
export function visibleLyricTimes(): number[] {
  for (const s of sources) {
    const el = s.el()
    if (!el || el.clientHeight === 0) continue
    const t = s.times()
    if (t.length) return t
  }
  return []
}

/**
 * raw초를 가까운 가사 줄 시작에 붙인다. 붙는 거리는 막대 위 radiusSec 이내이면서 옆 줄까지 간격의 절반 이내:
 * 줄이 촘촘하면 줄 단위로 움직이고, 전주·간주처럼 긴 빈 구간의 가운데는 붙지 않아 자유롭게 고를 수 있다.
 */
export function snapToLines(raw: number, times: number[], radiusSec: number, duration: number): { sec: number; line: number } {
  if (times.length === 0) return { sec: raw, line: -1 }
  let best = 0
  for (let i = 1; i < times.length; i++) if (Math.abs(times[i]! - raw) < Math.abs(times[best]! - raw)) best = i
  const t = times[best]!
  const gap = raw < t ? t - (times[best - 1] ?? 0) : (times[best + 1] ?? duration) - t
  return Math.abs(raw - t) <= Math.min(radiusSec, gap / 2) ? { sec: t, line: best } : { sec: raw, line: -1 }
}

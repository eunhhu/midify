/**
 * 곡 넘김 계획 (player/fx.ts): 지금 곡 끝·다음 곡 머리를 언제·어떻게 잇는지. 순수 계산이라 따로 시험한다.
 * 시각은 모두 스트림 초 — 지금 곡은 A(엔진) 스트림, 다음 곡은 그 곡이 든 최신 큐 스트림(B가 튼다) 기준.
 */

/** B가 첫소리보다 이만큼 앞(무음 구간)에서 출발: play() 지연을 흡수하고, 실제 위치를 보고 게인 시각을 맞춘다 */
export const PRE = 0.4
/** 엔진은 다시 불러야 하는 곡 경계를 끝나기 0.3초 전에 넘긴다 (SWITCH_LEAD). 그보다 먼저 손을 써야 한다 */
export const RELOAD_GUARD = 0.5

export interface TransitionInput {
  cur: { trackId: number; start: number; duration: number }
  next: { trackId: number; url: string; start: number; duration: number; inStream: boolean; prevStart: number | null }
  /** 지금 곡 끝 무음·다음 곡 앞 무음 (초, gapless를 끄면 0) */
  trail: number
  lead: number
  /** 크로스페이드 설정 (초, 0 = 끔) */
  crossfade: number
}

export interface Transition {
  key: string
  /** 지금 곡 (A 스트림 기준 trackId@start) */
  cur: string
  /** A 시각: 넘김이 시작되는 때 */
  at: number
  /** 크로스페이드 길이 (0이면 컷) */
  fade: number
  /** B 스트림 시각: at 순간 B가 있어야 할 자리 */
  target: number
  /** B 출발 자리 */
  cue: number
  /** 'fade' = 다음 곡 첫소리부터, 'bridge' = A의 꼬리를 같이 틀다 이어서 (다시 부르는 경계인데 앞당길 무음이 없음) */
  mode: 'fade' | 'bridge'
}

/** 손볼 게 없으면(같은 스트림에서 무음 없이 그대로 이어짐) null: 엔진이 평소대로 */
export function planTransition({ cur, next, trail, lead, crossfade }: TransitionInput): Transition | null {
  const end = cur.start + cur.duration
  const effEnd = end - trail
  // 짧은 곡에서 크로스페이드가 곡을 다 먹지 않게
  const fade = Math.max(0, Math.min(crossfade, (cur.duration - trail) / 3, (next.duration - lead) / 3))
  const trims = trail + lead > 0.1
  if (fade < 0.05 && !trims && next.inStream) return null

  let at = effEnd - fade
  let mode: Transition['mode'] = 'fade'
  let target = next.start + lead
  if (!next.inStream && at > end - RELOAD_GUARD) {
    // 다시 불러야 하는 경계인데 무음·크로스페이드로 앞당길 게 거의 없다: B가 A 꼬리를 같이 틀다 그대로 다음 곡으로
    if (next.prevStart === null) return null
    at = end - RELOAD_GUARD
    mode = 'bridge'
    target = next.prevStart + (at - cur.start)
  }
  if (at <= cur.start + 1) return null
  const fadeLen = mode === 'bridge' ? 0 : fade
  return {
    // 다음 곡 첫 무음이 늦게 재져 target만 바뀌어도 B를 다시 놓도록 target까지 넣는다
    key: `${cur.trackId}@${cur.start}>${next.trackId}@${next.url}#${next.start}|${mode}|${at.toFixed(2)}|${fadeLen.toFixed(2)}|${target.toFixed(2)}`,
    cur: `${cur.trackId}@${cur.start}`,
    at,
    fade: fadeLen,
    target,
    cue: Math.max(0, target - PRE),
    mode,
  }
}

import type { TimelineEntry } from '@midify/server'

/**
 * 오디오 currentTime은 마이크로초 아래를 버린다: 곡 시작(389.98440299…)으로 탐색하면 389.984402로 읽혀 앞 곡이 된다.
 * 경계 바로 앞 이만큼은 다음 곡으로 친다 (들리지 않는 길이)
 */
const EDGE = 0.001

/** 큐 스트림 기준 시각 → timeline 인덱스 (서버 locate와 같은 규칙 + 경계 여유) */
export function locate(timeline: TimelineEntry[], at: number): number {
  const t = at + EDGE
  let lo = 0
  let hi = timeline.length - 1
  if (hi < 0) return -1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (timeline[mid]!.start <= t) lo = mid
    else hi = mid - 1
  }
  return lo
}

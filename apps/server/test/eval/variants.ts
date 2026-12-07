/** 평가할 변형들: 추천 모듈의 신호 스위치(tuning)를 바꾼다. 첫 줄이 기준 */
import { tuning } from '../../src/discover/recommend.ts'
import type { Variant } from './harness.ts'

type Signal = keyof typeof tuning
const SIGNALS = Object.keys(tuning) as Signal[]
const only = (on: Signal[]) => () => {
  for (const k of SIGNALS) tuning[k] = on.includes(k)
}

export const variants = (): Variant[] => [
  { name: '모두 끔 (개선 전과 같은 재료)', apply: only([]) },
  ...SIGNALS.map((k) => ({ name: `+ ${k}`, apply: only([k]) })),
  ...SIGNALS.map((k) => ({ name: `모두 - ${k}`, apply: only(SIGNALS.filter((x) => x !== k)) })),
  { name: '모두 켬', apply: only(SIGNALS) },
]

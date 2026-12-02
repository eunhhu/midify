import { expect, test } from 'bun:test'
import { streamStartOf } from '../../src/queue/service.ts'

const items = (s: string) => [...s].map((c) => ({ status: c === 'r' ? ('ready' as const) : ('pending' as const) }))

test('커서를 포함하는 준비된 연속 구간의 맨 앞', () => {
  expect(streamStartOf(items('rprrr'), 4)).toBe(2)
  expect(streamStartOf(items('rrrrr'), 3)).toBe(0)
  expect(streamStartOf(items('ppppr'), 4)).toBe(4) // 앞 곡들이 아직이어도 지금 곡부터 들을 수 있다
  expect(streamStartOf(items('rrpp'), 2)).toBe(2) // 지금 곡이 아직 → 빈 스트림(시작=커서)
  expect(streamStartOf(items(''), 0)).toBe(0)
  expect(streamStartOf(items('rr'), 9)).toBe(0) // 커서가 범위 밖이면 끝으로
})

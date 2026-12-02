import { describe, expect, test } from 'bun:test'
import { activeLine, parseLrc } from './lyrics.ts'
import { locate } from './timeline.ts'

test('locate', () => {
  const tl = [
    { index: 0, trackId: 1, start: 0, duration: 10 },
    { index: 1, trackId: 2, start: 10, duration: 5 },
  ]
  expect([0, 9.9, 10, 99].map((t) => locate(tl, t))).toEqual([0, 0, 1, 1])
  // 곡 시작으로 탐색했는데 마이크로초 아래가 잘려 살짝 앞으로 읽혀도 그 곡
  expect(locate([{ ...tl[0]! }, { ...tl[1]!, start: 389.98440299999993 }], 389.984402)).toBe(1)
})

describe('parseLrc', () => {
  const lines = parseLrc('[ti:x]\n[00:01.50]첫 줄\n[00:03.00][00:10.00]후렴\n[00:05.2]\n')
  test('타임스탬프 여러 개, 빈 줄, 메타 태그', () => {
    expect(lines).toEqual([
      { time: 1.5, text: '첫 줄' },
      { time: 3, text: '후렴' },
      { time: 5.2, text: '' },
      { time: 10, text: '후렴' },
    ])
  })
  test('activeLine', () => {
    expect(activeLine(lines, 0)).toBe(-1)
    expect(activeLine(lines, 3.2)).toBe(1)
    expect(activeLine(lines, 60)).toBe(3)
  })
})

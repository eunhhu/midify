import { expect, test } from 'bun:test'
import { DEFAULT_SOUND, eqPreampDb, normGainDb, parseSound } from './sound.ts'

test('평준화 게인: 줄이기만, -12dB까지, 모르면 0', () => {
  expect(normGainDb(7.73)).toBeCloseTo(-7.73)
  expect(normGainDb(-3)).toBe(0)
  expect(normGainDb(20)).toBe(-12)
  expect(normGainDb(null)).toBe(0)
  expect(normGainDb(undefined)).toBe(0)
})

test('저장값 읽기: 깨진 값·범위 밖은 기본값', () => {
  expect(parseSound(null)).toEqual(DEFAULT_SOUND)
  expect(parseSound({ normalize: false, crossfade: 99, eq: { preset: 'nope', gains: [30, -30, 'x'] } })).toEqual({
    normalize: false,
    gapless: true,
    crossfade: 12,
    eq: { preset: 'flat', gains: [12, -12, 0, 0, 0] },
  })
})

test('EQ 프리앰프: 가장 크게 키운 만큼 줄인다', () => {
  expect(eqPreampDb([6, 4, 0, 0, 0])).toBe(-6)
  expect(eqPreampDb([-3, -2, 0, 0, 0])).toBe(-0)
})

import { afterEach, expect, test } from 'bun:test'
import { bezier, css, DUR, EASE, fx, play, setReduced, simulateSpring, SPRING, springEase } from './motion.ts'

afterEach(() => setReduced(false))

test('효과: 들어올 땐 from → to, 나갈 땐 from으로 (더 짧게)', () => {
  const pop = fx.pop
  expect(pop.initial).toEqual({ opacity: 0, scale: 0.92 })
  expect(pop.animate).toEqual({ opacity: 1, scale: 1 })
  expect(pop.exit).toMatchObject({ opacity: 0, scale: 0.92, transition: { duration: DUR.fast } })
})

test('배경 막(fade)은 안쪽 상자보다 늦게 사라진다 (먼저 끝나면 상자가 통째로 빠진다)', () => {
  const exitOf = (f: typeof fx.fade) => (f.exit as { transition: { duration: number } }).transition.duration
  for (const inner of [fx.pop, fx.rise, fx.sheet]) expect(exitOf(fx.fade)).toBeGreaterThanOrEqual(exitOf(inner))
})

test('움직임 줄이기: 처음부터 끝 상태, 나가는 움직임 없음, play는 아무것도 안 함', () => {
  setReduced(true)
  const rise = fx.rise
  expect(rise.initial).toBe(false)
  expect(rise.animate).toEqual({ opacity: 1, y: 0 })
  expect(rise.exit).toBeUndefined()
  expect(play({} as Element, { opacity: [0, 1] })).toBeNull()
})

test('곡선: 정해 둔 세 값, 끝점은 0과 1, 이동은 거꾸로 가지 않음', () => {
  expect(EASE).toEqual({ enter: [0, 0, 0, 1], move: [0.65, 0, 0.35, 1], exit: [0.55, 0, 0.9, 0.45] })
  expect(css(EASE.move)).toBe('cubic-bezier(0.65, 0, 0.35, 1)')
  for (const b of Object.values(EASE)) {
    const f = bezier(b)
    expect(f(0)).toBe(0)
    expect(f(1)).toBe(1)
  }
  const move = bezier(EASE.move)
  const xs = Array.from({ length: 21 }, (_, i) => move(i / 20))
  for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]!)
  expect(move(0.5)).toBeCloseTo(0.5, 3) // 대칭
  expect(bezier(EASE.enter)(0.1)).toBeGreaterThan(0.4) // 등장은 시간 10%에 거리 40% 넘게 (빠르게 나타남)
})

test('스프링: 끝 값에 멈춘다. bounce 0은 넘치지 않고, bounce가 있으면 살짝 넘었다 돌아온다', () => {
  const calm = simulateSpring(0, 1, SPRING.sheet)
  expect(calm.at(-1)!).toBeCloseTo(1, 2)
  expect(Math.max(...calm)).toBeLessThanOrEqual(1.001)
  const pop = simulateSpring(0, 1, SPRING.pop)
  expect(pop.at(-1)!).toBeCloseTo(1, 2)
  const peak = Math.max(...pop)
  expect(peak).toBeGreaterThan(1.02) // 눈에 보이게 튄다
  expect(peak).toBeLessThan(1.15) // 과하지 않게
  // response = 대략 그 시간 안에 거의 다 간다 (빠릿함)
  const t90 = calm.findIndex((x) => x > 0.9) / 120
  expect(t90).toBeLessThan(SPRING.sheet.response)
})

test('스프링: 손가락 속도를 이어받는다 (같은 거리라도 빠르게 놓으면 처음 움직임이 더 크다)', () => {
  const still = simulateSpring(0, 1, SPRING.sheet, 0)
  const flung = simulateSpring(0, 1, SPRING.sheet, 6)
  expect(flung[3]! - still[3]!).toBeGreaterThan(0.05)
  expect(flung.at(-1)!).toBeCloseTo(1, 2)
  // 반대로 던지면 잠깐 반대로 갔다가 돌아온다
  const back = simulateSpring(0, 1, SPRING.sheet, -4)
  expect(Math.min(...back)).toBeLessThan(0)
})

test('스프링 곡선(Motion One용): 0에서 시작해 1에서 끝, 시간은 스프링이 정한다', () => {
  const s = springEase(SPRING.pop)
  expect(s.easing(0)).toBe(0)
  expect(s.easing(1)).toBe(1)
  expect(s.duration).toBeGreaterThan(0.2)
  expect(s.duration).toBeLessThan(1.5)
  expect(Math.max(...Array.from({ length: 50 }, (_, i) => s.easing(i / 50)))).toBeGreaterThan(1)
})

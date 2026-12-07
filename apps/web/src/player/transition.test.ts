import { describe, expect, test } from 'bun:test'
import { PRE, planTransition, RELOAD_GUARD, type TransitionInput } from './transition.ts'

const base: TransitionInput = {
  cur: { trackId: 1, start: 100, duration: 200 },
  next: { trackId: 2, url: '/hls/q/1', start: 300, duration: 180, inStream: true, prevStart: 100 },
  trail: 0,
  lead: 0,
  crossfade: 0,
}
const plan = (p: Partial<TransitionInput>) => planTransition({ ...base, ...p, next: { ...base.next, ...p.next } })

describe('곡 넘김 계획', () => {
  test('같은 스트림에서 무음 없이 이어지면 손대지 않는다', () => {
    expect(plan({})).toBeNull()
    expect(plan({ trail: 0.04, lead: 0.03 })).toBeNull()
  })

  test('gapless: 끝 무음 직전에 다음 곡 첫소리로 컷', () => {
    const p = plan({ trail: 2, lead: 0.5 })!
    expect(p).toMatchObject({ mode: 'fade', fade: 0, at: 298, target: 300.5 })
    expect(p.cue).toBeCloseTo(300.5 - PRE)
  })

  test('크로스페이드: 실제 끝(무음 뺀)보다 X초 앞에서, 짧은 곡은 1/3까지만', () => {
    expect(plan({ crossfade: 6, trail: 1 })).toMatchObject({ mode: 'fade', fade: 6, at: 293, target: 300 })
    const short = plan({ crossfade: 12, cur: { trackId: 1, start: 100, duration: 15 } })!
    expect(short.fade).toBe(5)
    expect(short.at).toBe(110)
  })

  test('다시 불러야 하는 경계: 앞당길 게 없으면 B가 A 꼬리부터 같이 틀다 넘어간다 (엔진이 0.3초 전에 넘기기 전에)', () => {
    const p = plan({ next: { inStream: false, prevStart: 40 } as TransitionInput['next'] })!
    expect(p.mode).toBe('bridge')
    expect(p.at).toBe(300 - RELOAD_GUARD)
    // B 스트림에서 지금 곡은 40초부터: 같은 자리 = 40 + (at - 100)
    expect(p.target).toBeCloseTo(40 + 200 - RELOAD_GUARD)
    expect(p.fade).toBe(0)
    // 무음이 충분하면 그냥 fade (첫소리부터)
    expect(plan({ trail: 1.5, next: { inStream: false, prevStart: 40 } as TransitionInput['next'] })!.mode).toBe('fade')
    // 지금 곡이 그 스트림 바로 앞에 없으면 못 메운다
    expect(plan({ next: { inStream: false, prevStart: null } as TransitionInput['next'] })).toBeNull()
  })

  test('다음 곡 첫 무음이 나중에 재지면(큐 끝에 곡이 붙은 직후 등) 계획 키가 바뀐다: B를 새 자리로 다시 놓게', () => {
    const before = plan({ trail: 2 })!
    const after = plan({ trail: 2, lead: 0.5 })!
    expect(after.at).toBe(before.at)
    expect(after.key).not.toBe(before.key)
  })

  test('스트림 처음 곡이면 출발 자리는 0보다 앞으로 가지 않는다', () => {
    expect(plan({ lead: 0.2, next: { start: 0 } as TransitionInput['next'] })!.cue).toBe(0)
  })
})

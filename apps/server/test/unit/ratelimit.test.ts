import { describe, expect, test } from 'bun:test'
import { RateLimitedError, RateLimiter } from '../../src/sources/http.ts'

describe('RateLimiter', () => {
  test('창 안에서 max개까지는 바로 통과', async () => {
    const l = new RateLimiter(3, 200)
    const t0 = performance.now()
    await Promise.all([l.take(), l.take(), l.take()])
    expect(performance.now() - t0).toBeLessThan(20)
  })

  test('넘치면 창이 비워질 때까지 기다린다', async () => {
    const l = new RateLimiter(2, 150)
    await l.take()
    await l.take()
    const t0 = performance.now()
    await l.take()
    expect(performance.now() - t0).toBeGreaterThanOrEqual(140)
  })

  test('사람이 기다리는 요청이 보조 작업보다 먼저', async () => {
    const l = new RateLimiter(1, 100)
    await l.take()
    const order: string[] = []
    const bg = l.take({ priority: 10 }).then(() => order.push('bg'))
    const fg = l.take({ priority: 0 }).then(() => order.push('fg'))
    await Promise.all([bg, fg])
    expect(order).toEqual(['fg', 'bg'])
  })

  test('오래 기다려야 하면 매달리지 않고 RateLimitedError', async () => {
    const l = new RateLimiter(1, 5_000)
    await l.take()
    const err = await l.take({ maxWaitMs: 100 }).catch((e) => e)
    expect(err).toBeInstanceOf(RateLimitedError)
    expect(err.retryAfterSec).toBeGreaterThanOrEqual(4)
  })

  test('취소된 요청은 줄에서 빠지고 자리를 차지하지 않는다', async () => {
    const l = new RateLimiter(1, 120)
    await l.take()
    const ac = new AbortController()
    const cancelled = l.take({ signal: ac.signal }).catch(() => 'aborted')
    const next = l.take()
    ac.abort()
    expect(await cancelled).toBe('aborted')
    const t0 = performance.now()
    await next
    expect(performance.now() - t0).toBeLessThan(150) // 한 창만 기다림 (취소된 것 때문에 두 창 X)
    // 다음 창에도 자리가 하나 남아 있지 않다 = next가 그 자리를 썼다
    const err = await l.take({ maxWaitMs: 10 }).catch((e) => e)
    expect(err).toBeInstanceOf(RateLimitedError)
  })
})

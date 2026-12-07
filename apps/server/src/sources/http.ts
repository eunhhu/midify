/** 외부 API 공통: 키 없는 공개 API만 쓴다. 사용자 정보는 절대 헤더/쿼리에 넣지 않는다. */
export const USER_AGENT = 'midify/0.1 (self-hosted music player)'

/** 기다려야 하는 시간이 너무 길 때 (사람이 기다리는 요청은 오래 매달려 있지 말고 429로 돌려준다) */
export class RateLimitedError extends Error {
  constructor(readonly retryAfterSec: number) {
    super(`외부 API 요청이 몰려 있어요. ${retryAfterSec}초 뒤에 다시 시도해 주세요`)
  }
}

export interface TakeOptions {
  /** 낮을수록 먼저 (사람이 기다리는 검색 0, 추천 같은 보조 작업 10) */
  priority?: number
  /** 예상 대기가 이보다 길면 기다리지 않고 RateLimitedError */
  maxWaitMs?: number
  /** 요청이 취소되면(검색어가 바뀜, 연결 끊김) 줄에서 빠진다 → 자리를 차지하지 않음 */
  signal?: AbortSignal
  /**
   * 보조 작업(추천 재료): 창 안에 이만큼은 사람 몫으로 남겨 두고, 남는 자리가 바로 있을 때만 쓴다.
   * 줄 서지 않고 바로 RateLimitedError (추천은 그 재료만 빼고 계산한다)
   */
  reserve?: number
}

interface Waiter {
  priority: number
  seq: number
  resolve: () => void
  reject: (e: unknown) => void
  cleanup: () => void
}

/** 슬라이딩 윈도우 레이트 리미터 + 우선순위 대기열. */
export class RateLimiter {
  #hits: number[] = []
  #queue: Waiter[] = []
  #seq = 0
  #timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  #prune(now: number) {
    while (this.#hits.length && now - this.#hits[0]! >= this.windowMs) this.#hits.shift()
  }

  /** 지금 줄을 서면 대략 언제 차례가 오는지 (ms) */
  #estimate(priority: number, now: number): number {
    const ahead = this.#queue.filter((w) => w.priority <= priority).length
    const free = this.max - this.#hits.length
    if (ahead < free) return 0
    const k = ahead - free // 이만큼의 기존 기록이 창 밖으로 나가야 내 차례
    const t = this.#hits[k]
    return t === undefined ? this.windowMs : t + this.windowMs - now
  }

  take(opts: TakeOptions = {}): Promise<void> {
    const priority = opts.priority ?? 0
    const now = Date.now()
    this.#prune(now)
    if (opts.signal?.aborted) return Promise.reject(opts.signal.reason)
    if (opts.reserve) {
      const cap = this.max - opts.reserve
      if (this.#queue.length === 0 && this.#hits.length < cap) {
        this.#hits.push(now)
        return Promise.resolve()
      }
      // 사람 몫을 건드려야 하거나 누가 줄 서 있다: 기다리지 않는다
      const oldest = this.#hits[Math.max(0, this.#hits.length - cap)]
      return Promise.reject(new RateLimitedError(Math.max(1, Math.ceil(((oldest ?? now) + this.windowMs - now) / 1000))))
    }
    const wait = this.#estimate(priority, now)
    if (wait === 0 && this.#queue.length === 0) {
      this.#hits.push(now)
      return Promise.resolve()
    }
    if (opts.maxWaitMs !== undefined && wait > opts.maxWaitMs) {
      return Promise.reject(new RateLimitedError(Math.max(1, Math.ceil(wait / 1000))))
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        this.#queue = this.#queue.filter((x) => x !== w)
        reject(opts.signal!.reason)
      }
      const w: Waiter = {
        priority,
        seq: this.#seq++,
        resolve,
        reject,
        cleanup: () => opts.signal?.removeEventListener('abort', onAbort),
      }
      opts.signal?.addEventListener('abort', onAbort, { once: true })
      this.#queue.push(w)
      this.#queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
      this.#pump()
    })
  }

  #pump() {
    if (this.#timer) {
      clearTimeout(this.#timer)
      this.#timer = null
    }
    const now = Date.now()
    this.#prune(now)
    while (this.#queue.length && this.#hits.length < this.max) {
      const w = this.#queue.shift()!
      w.cleanup()
      this.#hits.push(now)
      w.resolve()
    }
    if (this.#queue.length) this.#timer = setTimeout(() => this.#pump(), this.#hits[0]! + this.windowMs - now + 5)
  }
}

export class TtlCache<V> {
  #m = new Map<string, { at: number; v: V; ttl: number }>()
  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 500,
  ) {}
  get(k: string): V | undefined {
    const e = this.#m.get(k)
    if (!e) return undefined
    if (Date.now() - e.at > e.ttl) {
      this.#m.delete(k)
      return undefined
    }
    return e.v
  }
  /** ttlMs: 이 항목만 다른 수명 (예: 덜 완성된 결과는 짧게) */
  set(k: string, v: V, ttlMs = this.ttlMs) {
    if (this.#m.size >= this.maxEntries) this.#m.delete(this.#m.keys().next().value!)
    this.#m.set(k, { at: Date.now(), v, ttl: ttlMs })
  }
}

export async function getJson<T>(url: string | URL, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...init?.headers },
    signal: init?.signal ?? AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new HttpError(res.status, `${res.status} ${res.statusText} ${new URL(url).host}`)
  return (await res.json()) as T
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

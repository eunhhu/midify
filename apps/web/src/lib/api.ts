import { treaty } from '@elysia/eden'
// 타입만 가져온다: 서버 런타임 코드는 번들에 들어오지 않는다.
import type { App } from '@midify/server'
import { isGatewayStatus, reportFailure, reportOk } from './net.ts'

export const api = treaty<App>(location.origin).api

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    const b = body as { message?: string } | string | null
    super(typeof b === 'string' ? b : (b?.message ?? `HTTP ${status}`))
  }
  /** 429일 때 서버가 알려준 재시도 대기(초) */
  get retryAfterSec(): number | null {
    const b = this.body as { retryAfterSec?: number } | null
    return this.status === 429 ? (b?.retryAfterSec ?? 3) : null
  }
}

/**
 * 로그인이 풀림(비밀번호 재발급·계정 삭제·다른 기기에서 로그아웃): 새로 고치면 첫 화면이 로그인으로 바뀐다.
 * 혹시 계속 401이 나도 무한 새로 고침이 되지 않게 10초에 한 번만.
 */
function sessionLost() {
  const KEY = 'midify.reloadedFor401'
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0)
    if (Date.now() - last < 10_000) return
    sessionStorage.setItem(KEY, String(Date.now()))
  } catch {}
  location.reload()
}

/** Eden 응답 → 값 또는 ApiError. 서버에 닿았는지도 여기서 알린다 (lib/net.ts: 오프라인 듣기) */
export async function unwrap<T>(p: Promise<{ data: T; error: unknown }>): Promise<Exclude<T, null>> {
  let res: { data: T; error: unknown }
  try {
    res = await p
  } catch (e) {
    // fetch 자체가 실패 (인터넷 없음·서버 꺼짐). 요청을 취소한 건 끊긴 게 아니다
    if (!(e instanceof DOMException && e.name === 'AbortError')) reportFailure()
    throw e
  }
  const { data, error } = res
  if (error) {
    const e = error as { status?: number; value?: unknown }
    if (e.status === 401) sessionLost()
    // 5xx: 서버가 꺼져 앞단(Cloudflare·개발 프록시)이 대신 답했을 수 있다 → /api/health로 확인 (lib/net.ts)
    if (e.status !== undefined && (e.status >= 500 || isGatewayStatus(e.status))) reportFailure()
    else reportOk()
    throw new ApiError(e.status ?? 0, e.value ?? null)
  }
  reportOk()
  return data as Exclude<T, null>
}

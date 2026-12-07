/**
 * 서버에 닿는지 (오프라인 듣기의 기준). navigator.onLine만으로는 모른다: 와이파이는 붙어 있어도 집 컴퓨터(서버)가 꺼졌으면
 * Cloudflare가 502·530 같은 걸 돌려준다. 그래서
 * - API 요청이 네트워크 오류로 실패하거나 관문 오류(502·503·504·520~530)가 오면 '끊김'
 * - 끊긴 동안 /api/health를 몇 초마다 찔러 보고, 우리 서버가 답하면 '연결됨'
 * TanStack Query의 onlineManager도 이 값을 따른다: 끊긴 동안 쿼리는 실패를 쌓지 않고 멈춰 있다가 다시 붙으면 다시 받는다.
 * 이 모듈은 가볍게 둔다 (Artwork 같은 화면 조각도 가져다 쓴다)
 */
import { onlineManager } from '@tanstack/solid-query'
import { createSignal } from 'solid-js'

const [down, setDown] = createSignal(typeof navigator !== 'undefined' && navigator.onLine === false)

/** 지금 서버에 못 닿음 (반응형) */
export const offline = down

const listeners = new Set<(offline: boolean) => void>()
/** 끊김 ↔ 연결됨이 바뀔 때마다. 돌려준 함수로 해제 */
export function onNetChange(f: (offline: boolean) => void) {
  listeners.add(f)
  return () => listeners.delete(f)
}

function set(off: boolean) {
  if (down() === off) return
  setDown(off)
  for (const f of listeners) f(off)
  if (off) schedulePing(true)
  else clearTimeout(pingTimer)
}

/** 관문 오류: 앞단(Cloudflare 터널·개발 프록시)은 살아 있는데 뒤의 서버가 없음 */
export const isGatewayStatus = (s: number) => s === 502 || s === 503 || s === 504 || (s >= 520 && s <= 530)

/** API 응답을 받음 (어떤 상태든 우리 서버가 답했다) */
export function reportOk() {
  set(false)
}

/** 네트워크 오류·관문 오류 */
export function reportFailure() {
  if (!down()) void checkNow()
}

let pingTimer: ReturnType<typeof setTimeout> | undefined
let tries = 0
let checking: Promise<boolean> | null = null

/** 지금 바로 서버에 물어본다. 연결되면 true */
export function checkNow(): Promise<boolean> {
  checking ??= (async () => {
    try {
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), 6000)
      const r = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal }).finally(() => clearTimeout(t))
      const ok = r.ok && ((await r.json().catch(() => null)) as { ok?: boolean } | null)?.ok === true
      if (ok) tries = 0
      set(!ok)
      return ok
    } catch {
      set(true)
      return false
    } finally {
      checking = null
    }
  })()
  return checking
}

/** 끊긴 동안 점점 늘어나는 간격으로 (3초 → 최대 15초) */
function schedulePing(reset = false) {
  clearTimeout(pingTimer)
  if (reset) tries = 0
  pingTimer = setTimeout(async () => {
    tries++
    if (!(await checkNow())) schedulePing()
  }, Math.min(15_000, 3000 * Math.max(1, tries)))
}

if (typeof window !== 'undefined') {
  addEventListener('offline', () => set(true))
  addEventListener('online', () => void checkNow())
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && down()) void checkNow()
  })
  // 쿼리도 이 판단을 따른다 (기본은 navigator.onLine)
  onlineManager.setEventListener((setOnline) => {
    setOnline(!down())
    return onNetChange((off) => setOnline(!off))
  })
  if (down()) schedulePing(true)
}

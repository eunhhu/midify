/**
 * 관리자가 보내는 로그인 링크: `주소/#login=토큰` (1회용·7일, 서버 POST /api/auth/link).
 * 토큰을 # 뒤에 두는 건 서버와 채팅 앱의 링크 미리보기에 가지 않게 하려고 (미리보기가 먼저 써 버리지 않게).
 * 안드로이드 앱 안 브라우저 → 크롬으로 넘길 땐 intent 주소가 # 자리를 쓰므로 `?login=` 으로도 받는다.
 * main.tsx가 앱을 불러오기 전에 쓰므로 의존성 없이.
 */
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/

export const loginLinkUrl = (origin: string, token: string) => `${origin}/#login=${token}`

/** 지금 주소에 실린 로그인 토큰 */
export function linkToken(): string | null {
  const t = new URLSearchParams(location.hash.slice(1)).get('login') ?? new URLSearchParams(location.search).get('login')
  return t && TOKEN.test(t) ? t : null
}

/** 주소에서 토큰을 지운다 (새로 고침·방문 기록·주소 공유에 남지 않게) */
export function dropLinkToken() {
  const url = new URL(location.href)
  url.searchParams.delete('login')
  const hash = new URLSearchParams(url.hash.slice(1))
  hash.delete('login')
  url.hash = hash.toString()
  history.replaceState(history.state, '', url.pathname + url.search + url.hash)
}

/** 토큰을 세션으로 바꾼다 (성공하면 세션 쿠키가 붙는다). 실패하면 화면에 보일 말 */
export async function signInWithLink(token: string): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const r = await fetch('/api/auth/link', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    })
    if (r.ok) return { ok: true }
    const data = (await r.json().catch(() => null)) as { message?: string } | null
    return { ok: false, message: data?.message ?? '로그인 링크를 쓰지 못했어요' }
  } catch {
    return { ok: false, message: '서버에 연결하지 못했어요' }
  }
}

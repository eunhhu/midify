import { status, t } from 'elysia'

/**
 * 로그인(세션/개발 쿠키)한 사용자만 쓰는 API 묶음에 붙이는 훅:
 *   new Elysia({ prefix: '/api' }).use(identity).onBeforeHandle(denyAnonymous)
 * (prefix를 넘겨받는 헬퍼로 만들면 Eden 타입에서 경로가 string으로 뭉개진다 → 각 파일에서 리터럴로)
 * 핸들러에서 user는 이 훅이 보장하므로 user! 로 쓴다.
 */
export function denyAnonymous({ user }: { user: unknown }) {
  // 반환하면 그 값이 모든 라우트의 응답 타입에 섞이므로(Eden) 던진다
  if (!user) throw status(401, 'unauthorized')
}

/**
 * 경로 파라미터 숫자는 문자열로 받아 직접 변환한다.
 * Elysia 1.4.32 + Bun 1.4에서 path params에 t.Numeric()을 쓰면 listen() 시 500이 난다
 * ("Attempting to change configurable attribute of unconfigurable property"). app.handle()로는 재현 안 됨.
 */
export const Id = t.String({ pattern: '^[0-9]{1,12}$' })
export const num = (s: string) => Number.parseInt(s, 10)
/** 곡 키 목록: iTunes id(양수) 또는 YouTube 곡의 -trackId(음수). library/tracks.ts 참고 */
export const ItunesIds = t.Array(t.Integer(), { minItems: 1, maxItems: 500 })
/** 경로의 곡 키 (음수 = YouTube 곡) */
export const Key = t.String({ pattern: '^-?[0-9]{1,12}$' })
/** 플레이리스트 공유 링크의 열쇠 (library/library.ts newShareToken: base64url 22글자) */
export const ShareToken = t.String({ pattern: '^[A-Za-z0-9_-]{16,64}$' })

/** 관리자 전용 묶음: .onBeforeHandle(denyAnonymous).onBeforeHandle(denyNonAdmin) */
export function denyNonAdmin({ user }: { user: { isAdmin: boolean } | null }) {
  if (!user?.isAdmin) throw status(403, 'forbidden')
}

/** 실제 접속한 쪽 IP: cloudflared 뒤에선 소켓이 항상 127.0.0.1이라 Cloudflare가 붙이는 헤더를 쓴다 */
export const clientIp = (request: Request) =>
  request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'

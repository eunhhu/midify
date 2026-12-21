import { existsSync } from 'node:fs'
import { join, normalize, resolve, sep } from 'node:path'
import { Elysia } from 'elysia'
import { RateLimitedError } from './sources/http.ts'
import { adminRoutes } from './routes/admin.ts'
import { authRoutes } from './routes/auth.ts'
import { qrPublicRoutes, qrRoutes } from './routes/qr.ts'
import { uploadRoutes } from './routes/uploads.ts'
import { discoverRoutes } from './routes/discover.ts'
import { downloadRoutes, PUBLIC_DOWNLOADS } from './routes/download.ts'
import { hlsRoutes } from './routes/hls.ts'
import { userOf } from './identity.ts'
import { libraryRoutes } from './routes/library.ts'
import { meRoutes } from './routes/me.ts'
import { offlineRoutes } from './routes/offline.ts'
import { queueRoutes } from './routes/queue.ts'
import { trackRoutes } from './routes/tracks.ts'

/**
 * 캐시 정책. 이름에 해시가 붙은 빌드 산출물만 영구 캐시하고, 나머지는 매번 확인하게 한다.
 * 헤더가 없으면 Cloudflare가 .js·.png 같은 확장자를 몇 시간씩 엣지에 캐시해 버린다(2026-12 확인: sw.js가 4시간).
 * 그러면 배포해도 서비스 워커가 새 버전을 못 보고 예전 화면을 계속 띄운다 → sw.js는 아예 저장 금지.
 */
function webCache(rel: string) {
  if (rel.startsWith('assets/') || /^workbox-[\w-]+\.js$/.test(rel)) return 'public, max-age=31536000, immutable'
  if (rel === 'sw.js' || rel === 'registerSW.js') return 'no-store'
  return 'no-cache' // index.html · manifest · 아이콘: 바뀌면 바로 보이게 (매번 재검증)
}

/** 프로덕션: 빌드된 웹(PWA)을 같은 오리진에서 서빙 → Cloudflare Tunnel 하나로 끝 */
const webDist = resolve(import.meta.dir, Bun.isStandaloneExecutable ? 'dist' : '../../web/dist')
const web = new Elysia().get('/*', async ({ params, path, status, set }) => {
  if (path.startsWith('/api/') || path.startsWith('/hls/')) return status(404, 'not found')
  if (!existsSync(webDist)) return status(404, 'web not built')
  const rel = normalize(params['*'] ?? '').replace(/^([/\\]|\.\.([/\\]|$))+/, '')
  const p = join(webDist, rel)
  if (p !== webDist && !p.startsWith(webDist + sep)) return status(404, 'not found')
  const f = Bun.file(p)
  if (rel && (await f.exists())) {
    set.headers['cache-control'] = webCache(rel)
    return f
  }
  // 없는 빌드 산출물(배포로 지워진 예전 조각)에 index.html을 주면 JS 자리에 HTML이 와서 원인이 흐려진다 → 404
  if (rel.startsWith('assets/')) return status(404, 'not found')
  set.headers['cache-control'] = 'no-cache'
  return Bun.file(join(webDist, 'index.html'))
})

/**
 * 기본은 잠금: /api·/hls는 이것들(헬스·로그인·맥 앱 받기) 말고 전부 로그인이 필요하다. 라우트 묶음마다 거는 denyAnonymous는 입력 검증 뒤에 돌아서,
 * 로그인 안 한 요청에 422(스키마 설명)를 돌려주거나 새 묶음에 깜빡 안 걸면 열린 채로 나간다 → 라우팅 전에 한 번 더 막는다
 */
const PUBLIC_PATHS = new Set(['/api/health', '/api/auth/login', '/api/auth/link', '/api/auth/logout', '/api/auth/qr', '/api/auth/qr/poll', ...PUBLIC_DOWNLOADS])

export const app = new Elysia()
  .onRequest(async ({ request }) => {
    const path = new URL(request.url).pathname
    if (!(path.startsWith('/api/') || path.startsWith('/hls/')) || PUBLIC_PATHS.has(path)) return
    if (!(await userOf(request))) return new Response('unauthorized', { status: 401 })
  })
  .onError(({ error, set }) => {
    if (error instanceof RateLimitedError) {
      set.status = 429
      set.headers['retry-after'] = String(error.retryAfterSec)
      return { error: 'rate_limited', message: error.message, retryAfterSec: error.retryAfterSec }
    }
  })
  .get('/api/health', () => ({ ok: true }))
  .use(authRoutes)
  .use(qrPublicRoutes)
  .use(downloadRoutes)
  .use(meRoutes)
  .use(adminRoutes)
  .use(queueRoutes)
  .use(libraryRoutes)
  .use(qrRoutes)
  .use(uploadRoutes)
  .use(discoverRoutes)
  .use(trackRoutes)
  .use(offlineRoutes)
  .use(hlsRoutes)
  .use(web)

export type App = typeof app

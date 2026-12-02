/**
 * 시작: 로그인부터 확인한다. 로그인 전엔 앱(큐 동기화·플레이어)을 아예 불러오지 않는다
 * — 그 모듈들은 import되는 순간 서버에 붙기 때문 (lib/queue.ts, lib/library.ts).
 */
import { captureInstallPrompt, devBrowserBypass, isMobile, isStandalone } from './lib/platform.ts'
import './styles.css'

// 크롬의 '앱 설치' 창은 일찍 올 수 있어서 바로 잡아 둔다 (설치 안내 화면이 쓴다)
captureInstallPrompt()

// 시작 스크립트가 떴다 → index.html의 '한 번만 새로 고침' 표시를 지운다
try {
  sessionStorage.removeItem('midify.reloadedForEntry')
} catch {}

/**
 * 배포 직후 홈 화면 앱: 예전 화면이 떠 있는 동안 새 서비스 워커가 예전 조각(js)을 지운다 → 아래 동적 import가 실패해
 * 흰 화면이 된다. 그럴 땐 한 번만 새로 고친다 (계속 실패하면 무한 새로 고침 대신 에러를 그대로 둔다).
 */
async function load(f: () => Promise<unknown>) {
  const KEY = 'midify.reloadedForChunk'
  try {
    await f()
    sessionStorage.removeItem(KEY)
  } catch (e) {
    let again = false
    try {
      again = !sessionStorage.getItem(KEY)
      sessionStorage.setItem(KEY, '1')
    } catch {}
    if (!again) throw e
    location.reload()
  }
}

async function start() {
  // 폰·태블릿은 홈 화면 앱으로만: 브라우저 탭이면 로그인·앱 대신 설치 안내 (routes/Install.tsx)
  if (isMobile() && !isStandalone() && !devBrowserBypass()) return load(async () => (await import('./routes/Install.tsx')).showInstall())
  // 서버에 못 붙으면(0) 앱을 띄워 둔다: 다시 붙을 때 살아난다
  const status = await fetch('/api/me', { credentials: 'same-origin' }).then(
    (r) => r.status,
    () => 0,
  )
  if (status === 401) await load(async () => (await import('./routes/Login.tsx')).showLogin())
  else await load(() => import('./app.tsx'))
}
void start()


/**
 * 시작: 로그인부터 확인한다. 로그인 전엔 앱(큐 동기화·플레이어)을 아예 불러오지 않는다
 * — 그 모듈들은 import되는 순간 서버에 붙기 때문 (lib/queue.ts, lib/library.ts).
 */
import { dropLinkToken, linkToken, signInWithLink } from './lib/loginLink.ts'
import { captureInstallPrompt, detectOS, devBrowserBypass, isMobile, isStandalone, isWebKitGTK, sharesLoginWithInstalledApp } from './lib/platform.ts'
import './styles.css'
import { applyLang } from './lib/i18n.ts'

// 크롬의 '앱 설치' 창은 일찍 올 수 있어서 바로 잡아 둔다 (설치 안내 화면이 쓴다)
captureInstallPrompt()

applyLang()

// 안드로이드 표시: 늘 떠 있는 띠의 배경 흐림을 끄는 데 쓴다 (styles.css의 android: 변형)
if (detectOS() === 'android') document.documentElement.dataset.os = 'android'
// Linux 앱의 웹뷰: 선택칸·이퀄라이저 막대를 따로 그린다 (styles.css 맨 아래)
else if (isWebKitGTK()) document.documentElement.dataset.os = 'webkitgtk'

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

/** 로그인돼 있으면 200, 아니면 401, 서버에 못 붙으면 0 */
const meStatus = () =>
  fetch('/api/me', { credentials: 'same-origin' }).then(
    (r) => r.status,
    () => 0,
  )

/** 로그인한 앱이 떴는지 (아래 hashchange가 다시 띄울지 가른다) */
let inApp = false

/**
 * 이미 열려 있는 탭에 로그인 링크를 붙여 넣으면 # 뒤만 바뀌어서 페이지가 다시 뜨지 않는다 (start가 안 돈다).
 * 로그인·설치 화면이면 다시 띄워서 링크를 쓰고, 앱이 떠 있으면(이미 로그인) 재생을 끊지 않게 주소에서 지우기만 한다
 */
addEventListener('hashchange', () => {
  if (!linkToken()) return
  if (inApp) dropLinkToken()
  else location.reload()
})

async function start() {
  // 관리자가 보낸 로그인 링크(#login=토큰, lib/loginLink.ts). 이미 로그인돼 있으면 쓰지 않는다
  // (관리자가 확인하려고 눌러 보거나 친구가 다시 눌렀을 때 계정이 바뀌거나 '이미 쓰였어요'가 뜨지 않게)
  const link = linkToken()

  // 폰·태블릿은 홈 화면 앱으로만: 브라우저 탭이면 로그인·앱 대신 설치 안내 (routes/Install.tsx)
  if (isMobile() && !isStandalone() && !devBrowserBypass()) {
    // 안드로이드의 진짜 브라우저면 여기서 로그인해 둔다 → 설치한 앱이 같은 쿠키로 바로 들어간다.
    // 아이폰·앱 안 브라우저에선 쓰지 않고 주소에 남겨 둔다 (설치 안내가 바깥 브라우저로 넘길 때 같이 넘긴다)
    if (link && sharesLoginWithInstalledApp() && (await meStatus()) === 401 && (await signInWithLink(link)).ok) dropLinkToken()
    return load(async () => (await import('./routes/Install.tsx')).showInstall())
  }
  // 서버에 못 붙으면(0) 앱을 띄워 둔다: 다시 붙을 때 살아난다
  let status = await meStatus()
  let notice: string | undefined
  if (link && status !== 0) {
    if (status === 401) {
      const r = await signInWithLink(link)
      if (r.ok) status = 200
      else notice = r.message
    }
    dropLinkToken()
  }
  if (status === 401) await load(async () => (await import('./routes/Login.tsx')).showLogin(notice))
  else {
    inApp = true
    await load(() => import('./app.tsx'))
  }
}
void start()


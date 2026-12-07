/**
 * 기기·브라우저 알아보기 (의존성 없음: main.tsx가 앱을 불러오기 전에 쓴다).
 * 모바일은 홈 화면 앱(PWA)으로만 쓴다 → 브라우저 탭에서 열면 설치 안내(routes/Install.tsx)를 보여 준다.
 */
export type OS = 'ios' | 'android' | 'other'
export type Browser =
  | 'safari'
  | 'chrome'
  | 'samsung'
  | 'firefox'
  | 'edge'
  | 'whale'
  | 'opera'
  | 'kakao'
  | 'naver'
  | 'instagram'
  | 'facebook'
  | 'line'
  | 'daum'
  | 'other'

type Nav = Navigator & { standalone?: boolean; userAgentData?: { mobile?: boolean } }

/** 홈 화면 앱으로 열렸는지 */
export function isStandalone() {
  return (
    ['standalone', 'fullscreen', 'minimal-ui'].some((m) => matchMedia(`(display-mode: ${m})`).matches) ||
    (navigator as Nav).standalone === true
  )
}

export function detectOS(): OS {
  const ua = navigator.userAgent
  // iPadOS Safari는 맥이라고 말한다 → 터치 지점 수로 가른다
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  return 'other'
}

export const isMobile = () => detectOS() !== 'other' || (navigator as Nav).userAgentData?.mobile === true

/** 맥 데스크톱 (아이패드 제외: iPadOS Safari도 Mac이라고 말한다) */
export function isMacDesktop() {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent
  return /mac/i.test(platform) && navigator.maxTouchPoints <= 1
}

/** Windows 앱(windows/, Tauri) 안에서 열렸는지: 앱이 페이지마다 먼저 넣어 둔다 (windows/src-tauri/src/shell.rs) */
export const inDesktopApp = () => '__MIDIFY_DESKTOP__' in window

/** Windows 데스크톱 브라우저 (앱 안은 제외: 이미 앱이다) */
export function isWindowsDesktop() {
  if (inDesktopApp()) return false
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent
  return /win/i.test(platform) && !/Windows Phone/i.test(navigator.userAgent)
}

/** 올려 둔 데스크톱 앱 (deploy/mac.sh → GET /api/app/mac, deploy/windows.sh → GET /api/app/windows). 없으면 null */
export type DesktopApp = { url: string; size: number; version: string | null }
export type MacApp = DesktopApp
const fetchApp = (os: 'mac' | 'windows'): Promise<DesktopApp | null> =>
  fetch(`/api/app/${os}`)
    .then((r) => (r.ok ? (r.json() as Promise<DesktopApp>) : null))
    .catch(() => null)
export const fetchMacApp = () => fetchApp('mac')
export const fetchWindowsApp = () => fetchApp('windows')

/** 이 컴퓨터에 맞는 데스크톱 앱 (맥·Windows 브라우저일 때만) */
export function fetchDesktopApp(): Promise<(DesktopApp & { os: 'mac' | 'windows' }) | null> {
  const os = isMacDesktop() ? 'mac' : isWindowsDesktop() ? 'windows' : null
  if (!os) return Promise.resolve(null)
  return fetchApp(os).then((a) => (a ? { ...a, os } : null))
}

export const fmtMB = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`

/** Windows 앱 설치 안내 (서명 인증서가 없어 처음 한 번 SmartScreen이 막는다) */
export const WINDOWS_HOWTO =
  'Windows 10·11 · 받은 설치 파일을 실행하세요. ‘Windows의 PC 보호’가 뜨면 ‘추가 정보’ › ‘실행’. 관리자 권한 없이 깔리고, 서버 주소는 들어가 있어서 아이디·비밀번호만 넣으면 돼요.'

export function detectBrowser(): Browser {
  const ua = navigator.userAgent
  // 앱 안 브라우저 먼저 (UA에 Safari·Chrome도 같이 들어 있다)
  if (/KAKAOTALK/i.test(ua)) return 'kakao'
  if (/NAVER\(inapp/i.test(ua)) return 'naver'
  if (/Instagram/i.test(ua)) return 'instagram'
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return 'facebook'
  if (/\bLine\//i.test(ua)) return 'line'
  if (/DaumApps|DaumDevice/i.test(ua)) return 'daum'
  if (/SamsungBrowser/i.test(ua)) return 'samsung'
  if (/Whale/i.test(ua)) return 'whale'
  if (/EdgiOS|EdgA|Edg\//i.test(ua)) return 'edge'
  if (/OPR\/|OPT\/|OPiOS/i.test(ua)) return 'opera'
  if (/FxiOS|Firefox/i.test(ua)) return 'firefox'
  if (/CriOS|Chrome/i.test(ua)) return 'chrome'
  if (/Safari/i.test(ua)) return 'safari'
  return 'other'
}

export const IN_APP: Browser[] = ['kakao', 'naver', 'instagram', 'facebook', 'line', 'daum']

/**
 * 이 브라우저 탭에서 로그인해 두면 설치한 홈 화면 앱도 그 로그인을 쓰는지: 안드로이드의 진짜 브라우저 (같은 쿠키).
 * 아이폰의 홈 화면 앱은 사파리와 저장소가 따로고, 앱 안 브라우저(카톡 등)는 바깥 브라우저로 넘어가야 한다
 */
export const sharesLoginWithInstalledApp = () =>
  detectOS() === 'android' && (['chrome', 'samsung', 'edge', 'firefox', 'whale', 'opera'] as Browser[]).includes(detectBrowser())

/** 크롬 계열의 '앱 설치' 창. 일찍 오기도 해서 main.tsx가 시작하자마자 잡아 둔다 */
export interface InstallPrompt extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}
let pending: InstallPrompt | null = null
let installed = false
type Waiter = (s: { prompt: InstallPrompt | null; installed: boolean }) => void
const waiters = new Set<Waiter>()
const tell = () => {
  for (const w of waiters) w({ prompt: pending, installed })
}
export function captureInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    pending = e as InstallPrompt
    tell()
  })
  window.addEventListener('appinstalled', () => {
    pending = null
    installed = true
    tell()
  })
}
/** 설치 창을 띄울 수 있게 되거나 설치가 끝나면 알려 준다 (지금 상태도 바로 한 번) */
export function onInstallPrompt(cb: Waiter) {
  waiters.add(cb)
  cb({ prompt: pending, installed })
  return () => void waiters.delete(cb)
}

/** 개발 중 폰 화면 확인용: dev 서버에서 ?inbrowser 를 붙이면 이 탭에선 안내 없이 연다 */
export function devBrowserBypass() {
  if (!import.meta.env.DEV) return false
  try {
    if (new URLSearchParams(location.search).has('inbrowser')) sessionStorage.setItem('midify.inbrowser', '1')
    return sessionStorage.getItem('midify.inbrowser') === '1'
  } catch {
    return false
  }
}

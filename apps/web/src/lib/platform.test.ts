/** 'Linux 앱 받기'를 누구에게 보일지: Linux라고 말하는 기기가 많다 (안드로이드·크롬북·ARM 보드). 올려 둔 .deb는 x86_64용이다 */
import { afterEach, expect, test } from 'bun:test'
import { isLinuxDesktop, isMacDesktop, isWebKitGTK, isWindowsDesktop } from './platform.ts'

const g = globalThis as Record<string, unknown>
const saved = { navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'), window: Object.getOwnPropertyDescriptor(globalThis, 'window') }
afterEach(() => {
  for (const [k, d] of Object.entries(saved)) {
    if (d) Object.defineProperty(globalThis, k, d)
    else delete g[k]
  }
})

type Fake = { userAgent: string; platform: string; maxTouchPoints?: number; userAgentData?: { platform?: string; mobile?: boolean } }
function which(nav: Fake, inApp = false) {
  Object.defineProperty(globalThis, 'navigator', { value: { maxTouchPoints: 0, ...nav }, configurable: true })
  Object.defineProperty(globalThis, 'window', { value: inApp ? { __MIDIFY_DESKTOP__: {} } : {}, configurable: true })
  return [isMacDesktop() && 'mac', isWindowsDesktop() && 'windows', isLinuxDesktop() && 'linux'].filter(Boolean)
}
const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0'

test('Linux PC의 크롬·파이어폭스 (터치 화면이어도)', () => {
  expect(which({ userAgent: `Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36`, platform: 'Linux x86_64', userAgentData: { platform: 'Linux', mobile: false } })).toEqual(['linux'])
  expect(which({ userAgent: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', platform: 'Linux x86_64', maxTouchPoints: 10 })).toEqual(['linux'])
})

test('안드로이드(데스크톱 모드 포함)·크롬북·ARM Linux는 아니다', () => {
  expect(which({ userAgent: `Mozilla/5.0 (Linux; Android 10; K) ${CHROME} Mobile Safari/537.36`, platform: 'Linux armv81', userAgentData: { platform: 'Android', mobile: true } })).toEqual([])
  expect(which({ userAgent: `Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36`, platform: 'Linux armv81', maxTouchPoints: 5 })).toEqual([])
  expect(which({ userAgent: `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${CHROME} Safari/537.36`, platform: 'Linux x86_64', userAgentData: { platform: 'Chrome OS', mobile: false } })).toEqual([])
  expect(which({ userAgent: `Mozilla/5.0 (X11; Linux aarch64) ${CHROME} Safari/537.36`, platform: 'Linux aarch64' })).toEqual([])
})

test('앱 안에선 앱 받기를 보이지 않는다', () => {
  expect(which({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', platform: 'Linux x86_64' }, true)).toEqual([])
})

test('맥·Windows는 그대로', () => {
  expect(which({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', platform: 'MacIntel' })).toEqual(['mac'])
  expect(which({ userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`, platform: 'Win32', userAgentData: { platform: 'Windows' } })).toEqual(['windows'])
})

test('WebKitGTK만 가려낸다 (같은 엔진인 맥 사파리, 같은 Linux의 크롬은 아니다)', () => {
  const gtk = (userAgent: string) => (which({ userAgent, platform: '' }), isWebKitGTK())
  expect(gtk('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15')).toBe(true)
  expect(gtk(`Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36`)).toBe(false)
  expect(gtk('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15')).toBe(false)
  expect(gtk('Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe(false)
})

/**
 * '위로' 이동. 모바일(홈 화면 앱)의 뒤로는 방금 본 화면이 아니라 지금 화면의 상위 화면으로 간다:
 *   플레이리스트·좋아요한 곡 → 보관함, 관리 → 설정, 검색·트렌딩·보관함·설정 → 홈, 크게 보기 → 열기 전 화면.
 * 상위 화면이 이 탭의 기록 뒤쪽에 있으면 그만큼 기록을 되돌린다 (스크롤·상태가 그대로 살아 있다).
 * 없으면 지금 기록 칸을 상위 화면으로 바꿔 끼운다 (기록이 쌓이지 않게).
 *
 * 크게 보기(/now)는 덮개다: 기록에 남아 있어도 '뒤로'의 목적지가 아니다. 거슬러 갈 때 건너뛰고, 크게 보기에서 다른 화면으로
 * 갈 땐 그 칸을 바꿔 끼운다 (홈 → 크게 보기 → 아티스트 → 크게 보기 → 닫기 → 아티스트에서 뒤로 = 홈. 크게 보기가 다시 열리지 않게).
 *
 * 그러려고 기록 칸 번호(TanStack history의 __TSR_index)마다 어떤 화면이었는지 적어 둔다 (탭 단위 sessionStorage).
 * 왼쪽 가장자리 스와이프, 안드로이드 뒤로 버튼/제스처, 크게 보기 닫기, 모바일 머리의 ‹ 버튼이 모두 이 규칙을 따른다.
 * 데스크톱 브라우저의 뒤로 버튼은 건드리지 않는다.
 */
import type { RouterHistory } from '@tanstack/solid-router'

const KEY = 'midify.trail'

interface Nav {
  history: RouterHistory
  navigate: (o: { to: string; replace?: boolean }) => unknown
}
let nav: Nav | null = null

let trail: string[] = (() => {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
})()
const save = () => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(trail))
  } catch {
    /* 저장 안 돼도 그만: 그땐 상위 화면으로 바꿔 끼운다 */
  }
}

/** 지금 화면의 상위 화면. 홈이면 null. 크게 보기는 '열기 전 화면'이라 따로 ('back') */
export function parentOf(path: string): string | 'back' | null {
  if (path === '/' || path === '') return null
  // 크게 보기·아티스트·앨범은 어디서든 열린다 → 연 화면으로
  if (path === '/now' || path.startsWith('/artist/') || path.startsWith('/album/')) return 'back'
  if (path === '/liked' || path === '/history' || path.startsWith('/playlist/')) return '/library'
  if (path === '/admin') return '/settings'
  return '/'
}

export const canGoUp = (path: string) => parentOf(path) !== null

const index = (h: RouterHistory) => h.location.state.__TSR_index ?? 0
/** 덮개 화면: 닫으면 연 화면이 그대로 보이는 것 */
const isCover = (path: string) => path === '/now'

/** 기록 칸 from에서 위로 가려면: 되돌릴 칸 수(음수) 또는 바꿔 끼울 주소 */
function plan(path: string, from: number): { go: number } | { to: string } | null {
  const parent = parentOf(path)
  if (parent === null) return null
  if (parent === 'back') {
    // 연 화면으로: 앞 칸부터 거슬러 덮개(크게 보기)가 아닌 첫 화면. 모르는 칸(기록이 끊김)을 만나면 홈으로
    for (let j = from - 1; j >= 0; j--) {
      const p = trail[j]
      if (!p) break
      if (!isCover(p)) return { go: j - from }
    }
    return { to: '/' }
  }
  for (let j = from - 1; j >= 0; j--) if (trail[j] === parent) return { go: j - from }
  return { to: parent }
}

let internal = false
function run(p: { go: number } | { to: string }) {
  if (!nav) return
  if ('go' in p) {
    internal = true
    nav.history.go(p.go)
  } else void nav.navigate({ to: p.to, replace: true })
}

/**
 * 앱 안 어디서나 화면 이동 (라우터 훅을 못 쓰는 곳: 곡 메뉴 등).
 * 크게 보기에서 떠날 땐 그 칸을 바꿔 끼운다: 덮개는 기록에 남기지 않는다 (브라우저 뒤로로도 다시 열리지 않게)
 */
export function go(to: string) {
  if (!nav) return
  void nav.navigate({ to, replace: isCover(nav.history.location.pathname) })
}

/** 위로 (‹ 버튼, 가장자리 스와이프, 크게 보기 닫기) */
export function goUp() {
  if (!nav) return
  const p = plan(nav.history.location.pathname, index(nav.history))
  if (p) run(p)
}

/** 브라우저 뒤로 대신 상위 화면으로 보낼지: 홈 화면 앱(모바일)에서만 */
const standaloneTouch = () =>
  (matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true) &&
  matchMedia('(pointer: coarse)').matches

export function installNav(router: unknown) {
  nav = router as Nav
  const h = nav.history
  let last = { path: h.location.pathname, i: index(h) }
  trail[last.i] = last.path
  save()

  h.subscribe(({ action }) => {
    const i = index(h)
    const path = h.location.pathname
    if (action.type === 'PUSH') trail.length = i // 앞으로 가기 기록은 사라졌다
    trail[i] = path
    save()

    const from = last
    last = { path, i }
    // 안드로이드 뒤로 버튼/제스처: 한 칸 돌아온 자리가 상위 화면이 아니면 상위 화면으로 고쳐 간다
    if (internal) return void (internal = false)
    if (!standaloneTouch() || i !== from.i - 1) return
    const p = plan(from.path, from.i)
    if (!p || ('go' in p && p.go === -1)) return
    if ('go' in p) run({ go: p.go + 1 }) // 이미 한 칸 돌아왔다
    else run(p)
  })
}

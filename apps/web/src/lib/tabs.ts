/**
 * 아래 탭 (홈 · 검색 · 트렌딩 · 보관함) 사이를 오갈 때 화면이 그대로 남아 있게.
 * - 스크롤: 화면(경로)마다 떠날 때 위치를 적어 두고, 탭으로 돌아오거나 뒤로 갈 때 되살린다. 새 화면으로 들어가면 맨 위.
 * - 검색어·차트 국가 같은 화면 상태는 각 화면이 스스로 기억한다 (routes/Search.tsx, routes/Trending.tsx).
 * - 펼친 것·선반 가로 위치는 여기(recallFlag·recallShelf)에 스크롤과 같은 규칙으로 (routes/Catalog.tsx, components/Shelf.tsx).
 * - 지금 탭을 다시 누르면 맨 위로 (이미 맨 위인 검색 탭이면 검색창에 커서).
 * - 탭 화면에선 좌우로 밀어 옆 탭으로 (lib/gestures.ts installTabSwipe). 미는 동안 옆 탭이 마지막으로 본 모습 그대로
 *   (떠날 때 찍어 둔 화면 복사본) 따라 들어오고, 옆 탭 데이터는 미리 받아 둔다 → 넘어가면 바로 그려진다.
 */
import { createSignal } from 'solid-js'
import { parentOf } from './nav.ts'
import { scrollGlide } from './motion.ts'

export const TABS = ['/', '/search', '/trending', '/library'] as const
export type Tab = (typeof TABS)[number]
export const isTab = (p: string): p is Tab => (TABS as readonly string[]).includes(p)

/** 이 화면이 속한 탭 (플레이리스트 → 보관함, 설정 → 홈). 크게 보기는 열기 전 탭 그대로 */
export function tabOf(path: string, fallback: Tab = '/'): Tab {
  let p = path
  for (let i = 0; i < 4; i++) {
    if (isTab(p)) return p
    const up = parentOf(p)
    if (up === 'back') return fallback
    if (!up) return '/'
    p = up
  }
  return '/'
}

interface Router {
  history: { subscribe: (cb: (o: { action: { type: string } }) => void) => () => void }
  state: { location: { pathname: string } }
  navigate: (o: { to: string }) => unknown
  subscribe: (ev: 'onBeforeNavigate' | 'onResolved', cb: (e: { pathChanged: boolean; fromLocation?: { pathname: string }; toLocation: { pathname: string } }) => void) => () => void
}
let router: Router | null = null
const main = () => document.getElementById('main')

const [active, setActive] = createSignal<Tab>('/')
/** 지금 강조할 탭 */
export const activeTab = active

const scrolls = new Map<string, number>()
/** 다음 화면 바뀜에서 스크롤을 되살릴지 (탭 이동·뒤로) */
let restoreNext = false

/** 내용이 다 그려질 때까지 몇 프레임 기다리며 스크롤을 맞춘다 (캐시에 있는 목록은 바로, 늦게 오는 건 0.6초까지). 맞추고 나면 끝 */
function scrollMainTo(top: number): Promise<void> {
  const el = main()
  if (!el) return Promise.resolve()
  return new Promise((done) => {
    const until = performance.now() + 600
    const step = () => {
      el.scrollTop = Math.max(0, top)
      if (Math.abs(el.scrollTop - Math.max(0, top)) > 1 && performance.now() < until) requestAnimationFrame(step)
      else requestAnimationFrame(() => done())
    }
    requestAnimationFrame(step)
  })
}

// ---------------------------------------------------------------- 화면 안 상태 (펼침 · 선반 가로 위치)

/**
 * 화면(경로)마다 보던 상태: 아티스트 '모두 보기'처럼 펼친 것, 선반을 넘겨 둔 자리.
 * 스크롤과 같은 규칙: 뒤로·탭으로 돌아오면 되살리고, 새로 들어오면 처음 모습 (그때 지난 기억은 버린다).
 * 펼친 게 접혀 버리면 되살린 스크롤 자리도 없어지므로 같이 기억한다. 화면이 처음 그려질 때(마운트) 부른다
 */
const memo = new Map<string, Map<string, unknown>>()
const here = () => location.pathname

function recall<T>(key: string, fallback: T): T {
  const m = memo.get(here())
  if (!restoreNext) {
    m?.delete(key)
    return fallback
  }
  return m?.has(key) ? (m.get(key) as T) : fallback
}

function keep(key: string, value: unknown, path = here()) {
  let m = memo.get(path)
  if (!m) memo.set(path, (m = new Map()))
  m.set(key, value)
}

/** 펼침 (예: 'artist.all') */
export const recallFlag = (name: string) => recall(`flag:${name}`, false)
export const keepFlag = (name: string, on: boolean) => keep(`flag:${name}`, on)
/** 선반 가로 위치 (선반 제목별). path: 그 선반이 그려진 화면 (스크롤 이벤트가 화면이 바뀐 뒤에 와도 제자리에 적게) */
export const recallShelf = (title: string) => recall(`shelf:${title}`, 0)
export const keepShelf = (title: string, left: number, path: string) => keep(`shelf:${title}`, left, path)

/** 다음 화면 바뀜이 다 그려지면 (스크롤까지) 부를 것 */
let settled: (() => void) | null = null

// ---------------------------------------------------------------- 옆 탭 미리보기 (스와이프)

/** 지금 본문에 그려진 탭 화면 (각 탭 화면 맨 바깥에 data-tab) */
const shownTab = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-tab]')?.dataset.tab

/** 탭 화면을 떠날 때 찍어 둔 복사본과 그때 스크롤 */
const shots = new Map<Tab, { node: HTMLElement; top: number }>()

/** 지금 본문의 복사본과 스크롤 (보이기만 하는 그림: id·testid는 지운다). 옆 탭 미리보기, 크게 보기 뒤에 깔리는 화면 */
export function snapshotMain(): { node: HTMLElement; top: number } | null {
  const el = main()
  if (!el) return null
  const wrap = document.createElement('div')
  for (const c of el.children) wrap.appendChild(c.cloneNode(true))
  // 입력칸의 지금 값(검색어)은 속성이 아니라 복사되지 않는다
  const src = el.querySelectorAll('input')
  wrap.querySelectorAll('input').forEach((d, i) => d.setAttribute('value', src[i]?.value ?? ''))
  wrap.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'))
  wrap.querySelectorAll('[data-testid]').forEach((n) => n.removeAttribute('data-testid'))
  return { node: wrap, top: el.scrollTop }
}

function capture(tab: Tab) {
  const shot = snapshotMain()
  if (shot) shots.set(tab, shot)
}

const TITLE: Record<Tab, string> = { '/': '홈', '/search': '검색', '/trending': '트렌딩', '/library': '보관함' }

/** 아직 안 가 본 탭: 제목 + 뼈대 (넘어가면 미리 받아 둔 데이터로 바로 채워진다) */
function placeholder(t: Tab) {
  const rows = Array.from({ length: 9 }, () =>
    '<div class="flex items-center gap-3 px-4 py-1.5"><div class="skeleton size-11 rounded-md"></div><div class="flex-1 space-y-2"><div class="skeleton h-3.5 w-2/5 rounded"></div><div class="skeleton h-3 w-1/4 rounded"></div></div></div>',
  ).join('')
  const head =
    t === '/search'
      ? '<div class="px-3 pt-3 pb-5"><div class="h-12 rounded-full border border-white/[0.08] bg-raise/70"></div></div>'
      : `<div class="px-4 pt-6 pb-4"><div class="text-[28px] font-bold tracking-tight">${TITLE[t]}</div></div>`
  return head + rows
}

/** 옆 탭 미리보기: 본문(#main)과 같은 자리·크기의 고정된 상자. 스크롤도 그때 그대로 (붙어 있는 검색창도 제자리) */
export function buildPeek(dir: 1 | -1): HTMLElement | null {
  const t = neighborTab(dir)
  const el = main()
  if (!t || !el) return null
  const r = el.getBoundingClientRect()
  const box = document.createElement('div')
  box.setAttribute('aria-hidden', 'true')
  box.inert = true
  box.className = 'pt-safe bg-bg'
  Object.assign(box.style, {
    position: 'fixed',
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
    overflow: 'hidden',
    zIndex: '20',
    pointerEvents: 'none',
    transform: `translateX(${dir * r.width}px)`,
  })
  const shot = shots.get(t)
  if (shot) box.appendChild(shot.node.cloneNode(true))
  else box.innerHTML = placeholder(t)
  document.body.appendChild(box)
  if (shot) box.scrollTop = shot.top
  return box
}

// ---------------------------------------------------------------- 옆 탭 데이터 미리 받기

const prefetchers = new Map<Tab, () => void>()
/** 각 탭 화면이 자기 데이터를 미리 받는 법을 알려 둔다 (routes/*.tsx) */
export const onPrefetch = (t: Tab, fn: () => void) => void prefetchers.set(t, fn)

function prefetchNeighbors() {
  const run = () => {
    for (const d of [-1, 1] as const) {
      const t = neighborTab(d)
      if (t) prefetchers.get(t)?.()
    }
  }
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback
  if (idle) idle(run)
  else setTimeout(run, 300)
}

export function installTabs(r: unknown) {
  router = r as Router
  setActive(tabOf(router.state.location.pathname))
  router.history.subscribe(({ action }) => {
    if (action.type !== 'PUSH' && action.type !== 'REPLACE') restoreNext = true
  })
  router.subscribe('onBeforeNavigate', (e) => {
    const el = main()
    if (!e.fromLocation || !el || !e.pathChanged) return
    const from = e.fromLocation.pathname
    // 주소가 아니라 실제로 그려진 화면 기준: 새 화면이 뜨자마자 주소를 고치면(검색어 되살리기) from은 아직 옛 탭인데
    // 화면은 이미 새 탭이다 → 옛 탭 자리에 새 화면을 찍거나 스크롤을 덮어쓰지 않게
    if (isTab(from) && shownTab(el) !== from) return
    scrolls.set(from, el.scrollTop)
    if (isTab(from)) capture(from)
  })
  router.subscribe('onResolved', (e) => {
    const path = e.toLocation.pathname
    setActive((t) => tabOf(path, t))
    if (!e.pathChanged) {
      restoreNext = false // 검색어처럼 주소 뒤쪽만 바뀜: 그대로
      return
    }
    const restore = restoreNext
    restoreNext = false
    const done = settled
    settled = null
    void scrollMainTo(restore ? (scrolls.get(path) ?? 0) : 0).then(() => done?.())
    if (isTab(path)) prefetchNeighbors()
  })
  if (isTab(router.state.location.pathname)) prefetchNeighbors()
}

/** 탭으로 이동 (탭 바·스와이프). 그 탭 화면의 스크롤을 되살린다. 새 화면이 다 그려지면 끝나는 약속 */
export function goTab(t: Tab): Promise<void> {
  if (!router) return Promise.resolve()
  const path = router.state.location.pathname
  if (path === t) {
    // 지금 탭을 다시 누름: 맨 위로, 이미 맨 위인 검색이면 검색창에
    const el = main()
    // 프레임마다 직접 옮겨서 관성 스크롤 중에도 맨 위까지 간다 (브라우저의 smooth는 그럴 때 무시되기도 했다)
    if (el && el.scrollTop > 0) void scrollGlide(el, { top: 0 })
    else if (t === '/search') document.querySelector<HTMLInputElement>('[data-testid="search-input"]')?.focus()
    return Promise.resolve()
  }
  restoreNext = true
  const r = router
  return new Promise<void>((resolve) => {
    settled?.() // 앞선 이동을 기다리던 쪽은 놓아준다
    settled = resolve
    void r.navigate({ to: t })
    setTimeout(() => settled === resolve && ((settled = null), resolve()), 1500) // 혹시 화면이 안 바뀌어도 멈추지 않게
  })
}

/** 옆 탭 (스와이프). 없으면 null */
export function neighborTab(dir: 1 | -1): Tab | null {
  const path = router?.state.location.pathname ?? '/'
  if (!isTab(path)) return null
  return TABS[TABS.indexOf(path) + dir] ?? null
}

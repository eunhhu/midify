/**
 * 라우트 트리와 '뒤로'.
 *
 * 주소가 곧 트리다. 화면의 상위(부모) 화면은 주소에서 바로 나온다 (마지막 마디를 떼면 부모):
 *
 *   /                                홈 (탭)
 *   ├─ /queue                        재생 목록
 *   /search                          검색 (탭)
 *   └─ /search/history               재생 기록 (검색의 '최근 재생 › 모두 보기')
 *   /trending                        트렌딩 (탭)
 *   /library                         보관함 (탭)
 *   ├─ /library/liked                좋아요한 곡
 *   ├─ /library/playlist/:id         플레이리스트
 *   ├─ /library/shared/:token        공유받은 플레이리스트 (링크로 연 것)
 *   └─ /library/history              재생 기록 (보관함의 '최근 재생 › 모두 보기')
 *   /settings                        나: 계정·설정 (탭. 휴대폰 탭 바의 '나')
 *   └─ /settings/admin               관리
 *   …/artist/:id · …/album/:id       아티스트·앨범: 연 화면 아래에 붙는다 (/search/artist/1/album/2 의 부모는 /search/artist/1).
 *                                    이미 지나온 아티스트·앨범을 다시 열면 그 칸으로 돌아가고, 4단을 넘으면 그 아래 화면에서 새로 쌓는다
 *   /now                             크게 보기: 트리 밖의 덮개. 닫으면 연 화면
 *
 * 탭(검색·트렌딩·보관함·나)의 부모는 홈. 홈은 뿌리라 '뒤로'가 없다.
 *
 * 휴대폰(터치)에선 이 탭의 브라우저 기록을 늘 "뿌리 → … → 지금 화면" 사슬과 똑같이 맞춘다
 * (아래로 가면 쌓고, 조상으로 가면 되돌리고, 다른 가지로 가면 갈라지는 곳까지 되돌린 뒤 쌓는다. 주소로 바로 열면 조상 칸을 깔아 둔다).
 * 그래서 안드로이드 뒤로 버튼, ‹ 버튼, 왼쪽 가장자리 스와이프가 따로 가로채지 않아도 언제나 부모 화면으로 간다.
 * 데스크톱 브라우저는 평소처럼 (뒤로 = 방금 본 화면). ‹ 버튼·Esc는 어디서나 부모.
 *
 * 기록 칸 번호(TanStack history의 __TSR_index)마다 어떤 화면이었는지 적어 둔다 (탭 단위 sessionStorage).
 */
import type { RouterHistory } from '@tanstack/solid-router'
import { tr, type PlainKey } from './i18n.ts'

// ---------------------------------------------------------------- 트리 (순수 함수)

export type Kind = 'tab' | 'admin' | 'pair' | 'uploads' | 'queue' | 'liked' | 'playlist' | 'shared' | 'history' | 'artist' | 'album' | 'now'
export interface RouteNode {
  kind: Kind
  /** 주소 전체 (뿌리부터 이 마디까지) */
  path: string
  id?: number
  /** 공유받은 플레이리스트의 링크 열쇠 */
  token?: string
}

const ID = /^[0-9]{1,15}$/
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/
/** QR 로그인 코드 (서버 qrLogin.ts: Crockford base32 8글자) */
const PAIR_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/
/** 아티스트·앨범이 연달아 쌓일 수 있는 깊이 */
export const MAX_CATALOG = 4

/** 주소 → 뿌리(홈)부터 이 화면까지의 마디들. 트리에 없는 주소면 null. 크게 보기는 덮개 한 마디 */
export function nodesOf(path: string): RouteNode[] | null {
  const seg = path.split('/').filter(Boolean)
  if (seg[0] === 'now') return seg.length === 1 ? [{ kind: 'now', path: '/now' }] : null
  const out: RouteNode[] = [{ kind: 'tab', path: '/' }]
  let i = 0
  let cur = ''
  const take = (kind: Kind, n: number, id?: number) => {
    cur += `/${seg.slice(i, i + n).join('/')}`
    out.push(id === undefined ? { kind, path: cur } : { kind, path: cur, id })
    i += n
  }
  if (seg[0] === 'search' || seg[0] === 'trending' || seg[0] === 'library' || seg[0] === 'settings') take('tab', 1)
  const tab = out[out.length - 1]!.path
  // 탭 바로 아래의 정해진 화면
  if (tab === '/library') {
    if (seg[i] === 'liked') take('liked', 1)
    else if (seg[i] === 'playlist' && ID.test(seg[i + 1] ?? '')) take('playlist', 2, Number(seg[i + 1]))
    else if (seg[i] === 'shared' && TOKEN.test(seg[i + 1] ?? '')) {
      take('shared', 2)
      out[out.length - 1]!.token = seg[i - 1]
    }
    else if (seg[i] === 'history') take('history', 1)
    else if (seg[i] === 'uploads') take('uploads', 1)
  } else if (tab === '/search') {
    if (seg[i] === 'history') take('history', 1)
  } else if (tab === '/settings') {
    if (seg[i] === 'admin') take('admin', 1)
    // PC 로그인 승인 (코드가 붙어 오면 바로 확인 화면)
    else if (seg[i] === 'pair') {
      const code = PAIR_CODE.test(seg[i + 1] ?? '') ? seg[i + 1] : undefined
      take('pair', code ? 2 : 1)
      if (code) out[out.length - 1]!.token = code
    }
  } else if (tab === '/') {
    if (seg[i] === 'queue') take('queue', 1)
  }
  // 그 위로 아티스트·앨범
  while (i < seg.length) {
    const k = seg[i]
    const id = seg[i + 1] ?? ''
    if ((k === 'artist' || k === 'album') && ID.test(id)) take(k, 2, Number(id))
    else return null
  }
  return out
}

/** 뿌리부터 이 화면까지의 주소들 ('/search/history' → ['/', '/search', '/search/history']) */
export function chainOf(path: string): string[] {
  return nodesOf(path)?.map((n) => n.path) ?? ['/']
}

/** 이 화면 (마지막 마디) */
export function topOf(path: string): RouteNode | null {
  return nodesOf(path)?.at(-1) ?? null
}

/** 덮개 화면: 닫으면 연 화면이 그대로 보이는 것 */
export const isCover = (path: string) => path === '/now'

/** 부모 화면. 홈이면 null. 크게 보기는 '연 화면'이라 'back' */
export function parentOf(path: string): string | 'back' | null {
  if (isCover(path)) return 'back'
  const chain = chainOf(path)
  return chain.length > 1 ? chain[chain.length - 2]! : null
}

export const canGoUp = (path: string) => parentOf(path) !== null

export const TABS = ['/', '/search', '/trending', '/library', '/settings'] as const
export type Tab = (typeof TABS)[number]
export const isTab = (p: string): p is Tab => (TABS as readonly string[]).includes(p)

/** 이 화면이 속한 탭 (주소의 첫 마디). 크게 보기는 모른다 (null) */
export function tabOf(path: string): Tab | null {
  if (isCover(path)) return null
  const second = chainOf(path)[1]
  return second && isTab(second) ? second : '/'
}

/**
 * 아티스트·앨범 화면 주소: 지금 화면(from) 아래에. 이미 지나온 같은 화면이 사슬에 있으면 그 칸 (위로 돌아가기),
 * 아티스트·앨범이 MAX_CATALOG단 쌓였으면 그 아래 화면(탭·플레이리스트 등)에서 새로 쌓는다
 */
export function catalogHref(kind: 'artist' | 'album', id: number, from: string): string {
  const nodes = nodesOf(from) ?? [{ kind: 'tab' as const, path: '/' }]
  const same = nodes.find((n) => n.kind === kind && n.id === id)
  if (same) return same.path
  const catalog = nodes.filter((n) => n.kind === 'artist' || n.kind === 'album').length
  const base = catalog >= MAX_CATALOG ? nodes.filter((n) => n.kind !== 'artist' && n.kind !== 'album').at(-1)!.path : nodes.at(-1)!.path
  return `${base === '/' ? '' : base}/${kind}/${id}`
}

/** 재생 기록 화면: 연 탭 아래 (검색에서 열면 /search/history, 아니면 보관함 아래) */
export const historyHref = (from: string) => (tabOf(from) === '/search' ? '/search/history' : '/library/history')
export const likedHref = '/library/liked'
export const playlistHref = (id: number) => `/library/playlist/${id}`
export const sharedHref = (token: string) => `/library/shared/${token}`
export const adminHref = '/settings/admin'
export const uploadsHref = '/library/uploads'
export const pairHref = (code?: string) => (code ? `/settings/pair/${code}` : '/settings/pair')

/** 예전(평평한) 주소 → 새 주소. 설치해 둔 앱이 예전 주소로 다시 열릴 때. 해당 없으면 null */
export function legacyPath(path: string): string | null {
  if (path === '/liked') return likedHref
  if (path === '/history') return '/library/history'
  if (path === '/admin') return adminHref
  // 공유 링크 (/s/토큰): 짧게 보내고, 열면 보관함 아래로
  const s = path.match(/^\/s\/([A-Za-z0-9_-]{16,64})$/)
  if (s) return sharedHref(s[1]!)
  // PC 로그인 QR (/pair/코드): 안드로이드는 카메라로 찍으면 설치한 앱이 이 주소로 열린다
  const q = path.match(/^\/pair\/([0-9A-HJKMNP-TV-Z]{8})$/)
  if (q) return pairHref(q[1]!)
  const m = path.match(/^\/playlist\/([0-9]+)$/)
  return m ? playlistHref(Number(m[1])) : null
}

const TITLE: Record<Exclude<Kind, 'tab'>, PlainKey> = {
  admin: 'nav.admin',
  pair: 'pair.title',
  queue: 'nav.queue',
  liked: 'nav.liked',
  uploads: 'nav.uploads',
  playlist: 'nav.playlist',
  shared: 'nav.playlist',
  history: 'nav.history',
  artist: 'nav.artist',
  album: 'nav.album',
  now: 'nav.now',
}
const TAB_TITLE: Record<Tab, PlainKey> = { '/': 'nav.home', '/search': 'nav.search', '/trending': 'nav.trending', '/library': 'nav.library', '/settings': 'nav.settings' }
export const tabTitle = (t: Tab) => tr(TAB_TITLE[t])

/** 화면 이름 (탭 제목, 화면 읽기 안내) */
export function titleOf(path: string): string {
  const top = topOf(path)
  if (!top) return 'midify'
  return top.kind === 'tab' ? tabTitle(top.path as Tab) : tr(TITLE[top.kind])
}

// ---------------------------------------------------------------- 기록 (브라우저 history)

const KEY = 'midify.trail.v2' // v1은 평평한 주소 시절 것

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
    /* 저장 안 돼도 그만: 그땐 부모 화면으로 바꿔 끼운다 */
  }
}

const index = (h: RouterHistory) => h.location.state.__TSR_index ?? 0

/** 기록을 트리 사슬과 맞출지: 터치 기기(휴대폰·태블릿). 데스크톱 브라우저의 뒤로는 평소대로 */
const treeHistory = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

/** 되돌아간 뒤 마저 할 일: at번째 칸에 닿으면 rest[0]으로 바꿔 끼우고 나머지는 쌓는다 */
let pending: { at: number; rest: string[] } | null = null
let internal = false

/** 다른 가지로 가는 중간(되돌아간 칸)인지: 화면 안내·움직임·스크롤은 마지막 칸에서만 */
export const inTransit = () => pending !== null

/**
 * 기록 칸 여럿을 한 번에 쓴다. TanStack history는 같은 틱의 push·replace를 마지막 하나로 합쳐 브라우저에 쓰므로
 * (queueHistoryAction) 칸마다 flush해야 칸이 실제로 생긴다
 */
function write(paths: string[], replaceFirst: boolean) {
  if (!nav) return
  const h = nav.history
  paths.forEach((p, j) => {
    if (j === 0 && replaceFirst) h.replace(p)
    else h.push(p)
    h.flush()
  })
}

/** 지금 칸을 rest[0]으로 바꿔 끼우고 나머지는 쌓는다 */
const settle = (rest: string[]) => write(rest, true)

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

function run(p: { go: number } | { to: string }) {
  if (!nav) return
  if ('go' in p) {
    internal = true
    nav.history.go(p.go)
  } else void nav.navigate({ to: p.to, replace: true })
}

/** 크게 보기 아래 깔린 화면 (크게 보기가 아니면 지금 화면) */
export function currentPage(): string {
  if (!nav) return '/'
  const path = nav.history.location.pathname
  if (!isCover(path)) return path
  for (let j = index(nav.history) - 1; j >= 0; j--) if (trail[j] && !isCover(trail[j]!)) return trail[j]!
  return '/'
}

/**
 * 앱 안 어디서나 화면 이동. 휴대폰에선 기록을 트리 사슬과 맞춘다 (파일 맨 위 설명).
 * 크게 보기에서 떠날 땐 그 칸을 바꿔 끼운다: 덮개는 기록에 남기지 않는다
 */
export function go(to: string) {
  if (!nav) return
  const h = nav.history
  const here = h.location.pathname
  if (!treeHistory() || isCover(to)) return void nav.navigate({ to, replace: !isCover(to) && isCover(here) })
  const i = index(h)
  const want = chainOf(to.split('?')[0]!)
  // 트리 밖 주소(모르는 곳)는 그냥 쌓는다
  if (!nodesOf(to.split('?')[0]!)) return void nav.navigate({ to })
  // 지금 기록 칸들과 원하는 사슬이 어디까지 같은지 (덮개 칸은 사슬에 없으니 거기서 갈라진다)
  let k = 0
  while (k <= i && k < want.length && trail[k] === want[k]) k++
  if (k === want.length && to === want[want.length - 1]) {
    // 조상(또는 지금 화면)으로: 그만큼 되돌린다
    const n = i - (k - 1)
    if (n > 0) run({ go: -n })
    else if (to !== here) void nav.navigate({ to, replace: true }) // 같은 화면, 주소 뒤쪽(?q=)만 다름
    return
  }
  if (k === want.length) k-- // 같은 화면인데 ?검색어만 다름: 마지막 칸을 바꿔 끼운다
  const rest = [...want.slice(k, -1), to]
  if (k === i + 1) {
    // 지금 화면 아래로: 쌓는다 (보통 한 칸)
    if (rest.length === 1) void nav.navigate({ to: rest[0]! })
    else write(rest, false)
    return
  }
  if (k === i) return settle(rest) // 지금 칸(크게 보기·옆 탭)을 바꿔 끼우고 쌓는다
  // 다른 가지: 갈라지는 칸까지 되돌아간 뒤 그 칸을 바꿔 끼우고 쌓는다 (installNav의 구독이 마저 한다)
  pending = { at: k, rest }
  internal = true
  h.go(k - i)
}

/** 위로 (‹ 버튼, 가장자리 스와이프, 크게 보기 닫기, Esc) */
export function goUp() {
  if (!nav) return
  const p = plan(nav.history.location.pathname, index(nav.history))
  if (p) run(p)
}

/** 브라우저 뒤로 대신 부모 화면으로 고쳐 보낼지: 휴대폰(터치)에서만 */
const standaloneTouch = treeHistory

export function installNav(router: unknown) {
  nav = router as Nav
  const h = nav.history

  // 예전 주소로 열렸으면 새 주소로
  const old = legacyPath(h.location.pathname)
  if (old) h.replace(old + h.location.search)

  // 휴대폰에서 주소로 바로 열렸으면(깊은 화면) 조상 칸을 깔아 둔다: 뒤로 = 부모
  const start = h.location.pathname
  const i0 = index(h)
  // 새로 연 문서(새로고침·뒤로 온 게 아님)면 이 탭에 남은 예전 문서의 기록 표는 믿지 않는다
  const fresh = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'navigate'
  if (fresh && i0 === 0) trail = []
  if (treeHistory() && trail[i0] !== start) {
    const chain = chainOf(start)
    if (i0 === 0 && chain.length > 1 && nodesOf(start)) {
      const full = h.location.pathname + h.location.search + h.location.hash
      write([chain[0]!, ...chain.slice(1, -1), full], true)
      trail = [...chain]
    }
  }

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
    // 다른 가지로 가는 중: 되돌아가기가 닿으면 마저 (갈라지는 칸이면 바꿔 끼우고 쌓기, 엉뚱한 칸이면 그만둔다: 멈춰 있지 않게).
    // 그사이 들어온 쌓기·바꿔 끼우기는 지나보낸다
    if (pending) {
      if (action.type === 'PUSH' || action.type === 'REPLACE') return
      const r = pending
      pending = null
      internal = false
      if (i === r.at) settle(r.rest)
      return
    }
    if (internal) return void (internal = false)
    // 뒤로 버튼으로 한 칸 돌아온 자리가 부모 화면이 아니면 부모로 고쳐 간다 (기록이 트리와 어긋났을 때만: 데스크톱에서 넘어온 기록 등)
    if (!standaloneTouch() || i !== from.i - 1) return
    const p = plan(from.path, from.i)
    if (!p || ('go' in p && p.go === -1)) return
    if ('go' in p) run({ go: p.go + 1 }) // 이미 한 칸 돌아왔다
    else run(p)
  })
}

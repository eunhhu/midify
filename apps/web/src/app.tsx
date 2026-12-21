/** 로그인한 뒤의 앱 전체 (main.tsx가 로그인을 확인하고 나서 불러온다) */
import { createRootRoute, createRoute, createRouter, Outlet, redirect, RouterProvider, useNavigate, useRouterState } from '@tanstack/solid-router'
import ListMusic from 'lucide-solid/icons/list-music'
import MicVocal from 'lucide-solid/icons/mic-vocal'
import X from 'lucide-solid/icons/x'
import { createEffect, createRoot, createSignal, For, Match, on, Show, Switch } from 'solid-js'
import { render } from 'solid-js/web'
import { Lyrics } from './components/Lyrics.tsx'
import { MenuHost } from './components/Menu.tsx'
import { Sidebar, TabBar } from './components/Nav.tsx'
import { DialogHost, Toaster } from './components/Overlays.tsx'
import { MiniPlayer, PlayerBar } from './components/PlayerBar.tsx'
import { QueueView } from './components/QueueView.tsx'
import { ScrollTop } from './components/ScrollTop.tsx'
import { ShortcutHelp } from './components/Shortcuts.tsx'
import { me } from './lib/library.ts'
import './lib/queue.ts' // 큐 동기화 + 엔진 훅 시작
import { installEdgeBack, installTabSwipe, isIOSStandalone } from './lib/gestures.ts'
import { installShortcuts } from './lib/keys.ts'
import { DUR, fx, pageIn, play, Reveal, skipNextPage } from './lib/motion.ts'
import { canGoUp, go, goUp, inTransit, installNav, legacyPath, nodesOf, titleOf, topOf } from './lib/nav.ts'
import { installNowSheet, openNow } from './lib/nowSheet.ts'
import { buildGhost, buildPeek, goTab, installTabs, isTab, neighborTab } from './lib/tabs.ts'
import { announce, announcement, panel, setPanel } from './lib/ui.ts'
import { installVolume } from './lib/volume.ts'
import { engine, fx as soundFx } from './player/store.ts'
import { AdminPage } from './routes/Admin.tsx'
import { AlbumPage, ArtistPage } from './routes/Catalog.tsx'
import { HomePage } from './routes/Home.tsx'
import { HistoryPage } from './routes/History.tsx'
import { LibraryPage, LikedPage, PlaylistPage, SharedPlaylistPage } from './routes/Library.tsx'
import { PairPage } from './routes/Pair.tsx'
import { UploadsPage } from './routes/Uploads.tsx'
import { NowLayer } from './routes/Now.tsx'
import { SearchPage } from './routes/Search.tsx'
import { QueuePage, SettingsPage } from './routes/Settings.tsx'
import { TrendingPage } from './routes/Trending.tsx'
import './styles.css'
import { tr } from './lib/i18n.ts'

const PANEL_TABS = [
  { id: 'queue', get label() { return tr('nav.queue') }, key: 'Q', icon: ListMusic },
  { id: 'lyrics', get label() { return tr('nav.lyrics') }, key: 'Y', icon: MicVocal },
] as const

/**
 * 데스크톱 오른쪽 패널: 재생 목록 / 가사.
 * 탭 묶음은 Tab 한 번으로 지나가고(고른 탭만 Tab에 걸린다), ←→로 옆 탭을 고른다
 */
function SidePanel(p: { inert?: boolean }) {
  const tabs: HTMLButtonElement[] = []
  let body: HTMLDivElement | undefined
  // 재생 목록 ↔ 가사를 바꾸면 내용이 살짝 또렷해지게 (패널이 열릴 땐 패널 자체가 움직인다)
  createEffect(on(panel, (now, before) => now && before && play(body, { opacity: [0, 1] }, { duration: DUR.fast }), { defer: true }))
  const onKey = (e: KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault() // 앞뒤 5초 이동 단축키(lib/keys.ts)는 이미 처리된 키를 건너뛴다
    const n = (i + (e.key === 'ArrowRight' ? 1 : -1) + PANEL_TABS.length) % PANEL_TABS.length
    setPanel(PANEL_TABS[n]!.id)
    tabs[n]?.focus()
  }
  return (
    // 닫혀도 마지막 탭(pv)으로 그린 채 빠져나간다
    <Reveal when={panel()} fx={fx.side}>
      {(pv) => (
        <aside
          class="hidden w-[340px] shrink-0 flex-col border-l border-line bg-panel/60 lg:flex xl:w-[380px]"
          aria-label={pv() === 'queue' ? tr('nav.queue') : tr('nav.lyrics')}
          inert={p.inert || undefined}
        >
          <div class="flex items-center justify-between px-4 pt-4 pb-2">
            <div class="flex gap-1" role="tablist" aria-label={tr('nav.rightPanel')}>
              <For each={PANEL_TABS}>
                {(t, i) => (
                  <button
                    ref={(el) => (tabs[i()] = el)}
                    role="tab"
                    id={`panel-tab-${t.id}`}
                    aria-controls="panel-body"
                    aria-selected={pv() === t.id}
                    tabIndex={pv() === t.id ? 0 : -1}
                    class={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium ${pv() === t.id ? 'bg-white/10' : 'text-dim hover:text-fg'}`}
                    onClick={() => setPanel(t.id)}
                    onKeyDown={(e) => onKey(e, i())}
                    title={`${t.label} (${t.key})`}
                  >
                    <t.icon class="size-4" /> {t.label}
                  </button>
                )}
              </For>
            </div>
            <button class="grid size-8 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg" onClick={() => setPanel(null)} aria-label={tr('nav.closePanel')} title={tr('nav.closeEsc')}>
              <X class="size-4" />
            </button>
          </div>
          <div ref={body} id="panel-body" role="tabpanel" aria-labelledby={`panel-tab-${pv()}`} class="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <Switch>
              <Match when={pv() === 'queue'}>
                <div class="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-4">
                  <QueueView compact />
                </div>
              </Match>
              <Match when={pv() === 'lyrics'}>
                <Lyrics class="min-h-0 flex-1 px-6 [mask-image:linear-gradient(to_bottom,transparent,black_12%,black_88%,transparent)]" />
              </Match>
            </Switch>
          </div>
        </aside>
      )}
    </Reveal>
  )
}


function Root() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  // 크게 보기는 화면 전체를 덮는다: 가려진 사이드바·하단 막대·탭으로 Tab·화면 읽기가 새지 않게
  const covered = () => path() === '/now'
  // 크게 보기는 경로가 아니라 덮개 층(NowLayer)이 그린다: 주소가 /now로 바뀌면 열고, 벗어나면 닫는다
  const navigate = useNavigate()
  installNowSheet({ path, open: () => void navigate({ to: '/now' }), back: goUp })
  // 본문이 위로 밀려 올라가면 상태 표시줄(시계·노치) 자리를 흐리게 덮는다 (홈 화면 앱)
  const [scrolled, setScrolled] = createSignal(false)
  let first = true
  createEffect(() => {
    if (inTransit()) return // 다른 가지로 가는 중간 칸은 안내하지 않는다
    const t = titleOf(path())
    document.title = path() === '/' ? 'midify' : `${t} · midify`
    // 첫 화면은 읽어 주지 않는다 (페이지 제목이 이미 읽힘)
    if (first) first = false
    else announce(tr('nav.screen', t))
  })
  // 화면이 바뀌면 본문이 살짝 또렷해지게. 크게 보기는 스스로 올라오므로 빼고, 거기서 돌아올 땐 한다
  createEffect(on(path, (to) => to !== '/now' && !inTransit() && pageIn(document.getElementById('main')), { defer: true }))
  return (
    <div class="flex h-app flex-col">
      <a
        href="#main"
        class="fixed top-2 left-2 z-[90] -translate-y-20 rounded-full bg-fg px-4 py-2 text-sm font-semibold text-bg transition-transform focus:translate-y-[var(--safe-top)]"
        onClick={(e) => {
          e.preventDefault()
          document.getElementById('main')?.focus()
        }}
      >
        {tr('nav.skip')}
      </a>
      <div class="sr-only" aria-live="polite" aria-atomic="true">
        {announcement()}
      </div>
      {/* 탭을 밀 때 본문이 옆으로 빠져도 페이지가 가로로 넓어지지 않게 */}
      <div class="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar inert={covered()} />
        <main
          class="thin-scrollbar pt-safe relative min-w-0 flex-1 overflow-y-auto outline-none"
          id="main"
          tabIndex={-1}
          aria-label={titleOf(path())}
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)}
        >
          <Outlet />
        </main>
        <SidePanel inert={covered()} />
      </div>
      {/* #main 밖에 둔다: 탭을 밀 때 #main이 옆으로 움직인다 */}
      <div
        aria-hidden="true"
        class={`calm-when-sheet pointer-events-none fixed inset-x-0 top-0 z-30 h-[var(--safe-top)] bg-bg/90 backdrop-blur-xl transition-opacity android:bg-bg/97 duration-200 md:hidden ${scrolled() ? 'opacity-100' : 'opacity-0'}`}
      />
      <ScrollTop path={path()} />
      <MiniPlayer covered={covered()} />
      <PlayerBar inert={covered()} />
      <TabBar inert={covered()} />
      <NowLayer />
      <MenuHost />
      <Toaster low={covered()} />
      <DialogHost />
      <ShortcutHelp />
    </div>
  )
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/** 트리 안 화면 하나 (lib/nav.ts의 마디 종류로 고른다). 같은 종류에서 id가 바뀌면 새로 그린다 */
function StackPage() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const top = () => topOf(path())
  const idOf = (kind: string) => (top()?.kind === kind ? top()!.id : undefined)
  return (
    <Switch>
      <Match when={top()?.kind === 'liked'}>
        <LikedPage />
      </Match>
      <Match when={top()?.kind === 'history'}>
        <HistoryPage />
      </Match>
      <Match when={top()?.kind === 'uploads'}>
        <UploadsPage />
      </Match>
      <Match when={top()?.kind === 'admin'}>
        <AdminPage />
      </Match>
      <Match when={top()?.kind === 'pair' && { code: top()!.token }} keyed>
        {(m) => <PairPage code={m.code} />}
      </Match>
      <Match when={idOf('playlist')} keyed>
        {(id) => <PlaylistPage id={id} />}
      </Match>
      <Match when={top()?.kind === 'shared' && top()!.token} keyed>
        {(token) => <SharedPlaylistPage token={token} />}
      </Match>
      <Match when={idOf('artist')} keyed>
        {(id) => <ArtistPage id={id} />}
      </Match>
      <Match when={idOf('album')} keyed>
        {(id) => <AlbumPage id={id} />}
      </Match>
    </Switch>
  )
}

const rootRoute = createRootRoute({ component: Root })
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/search',
    component: SearchPage,
    validateSearch: (s: Record<string, unknown>): { q?: string } => ({ q: str(s.q) }),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/trending',
    component: TrendingPage,
    validateSearch: (s: Record<string, unknown>): { country?: string } => ({ country: str(s.country) }),
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/library', component: LibraryPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/queue', component: QueuePage }),
  // 크게 보기: 본문엔 아무것도 그리지 않는다 (Root의 NowLayer가 덮는다)
  createRoute({ getParentRoute: () => rootRoute, path: '/now', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsPage }),
  // 그 밖의 트리 안 화면 (탭 아래 화면·아티스트·앨범): 주소의 마지막 마디로 그린다. 트리 밖 주소는 홈으로, 예전 주소는 새 주소로
  createRoute({
    getParentRoute: () => rootRoute,
    path: '$',
    component: StackPage,
    beforeLoad: ({ location }) => {
      const old = legacyPath(location.pathname)
      if (old) throw redirect({ href: old, replace: true })
      if (!nodesOf(location.pathname)) throw redirect({ to: '/', replace: true })
    },
  }),
])
const router = createRouter({ routeTree, defaultPreload: 'intent', scrollRestoration: true })

// 본문 스크롤: 새 화면은 맨 위, 탭으로 돌아오거나 뒤로 가면 보던 자리 (본문이 window가 아니라 <main>이라 직접. lib/tabs.ts)
installTabs(router)

declare module '@tanstack/solid-router' {
  interface Register {
    router: typeof router
  }
}

// 뒤로 = 상위 화면 (lib/nav.ts). 기록 칸마다 화면을 적어 두고, 안드로이드 뒤로도 상위 화면으로 고쳐 보낸다
installNav(router)

// 홈 화면 앱엔 브라우저 뒤로 스와이프가 없다 → 왼쪽 가장자리에서 밀면 상위 화면으로
if (isIOSStandalone()) {
  installEdgeBack({
    canGoBack: () => canGoUp(router.state.location.pathname),
    back: goUp,
    // 크게 보기에선 본문이 비어 있다: 밀리는 화면 없이 닫기만 (시트가 미니 플레이어로 줄어든다)
    target: () => (router.state.location.pathname === '/now' ? null : document.getElementById('main')),
  })
}

// 휴대폰: 탭 화면에서 좌우로 밀면 옆 탭으로
installTabSwipe({
  target: () => document.getElementById('main'),
  enabled: () =>
    innerWidth < 768 && isTab(router.state.location.pathname) && !document.querySelector('[role="menu"], [role="dialog"][aria-modal="true"]'),
  neighbor: neighborTab,
  peek: buildPeek,
  ghost: buildGhost,
  go: (dir) => {
    const t = neighborTab(dir)
    if (t) skipNextPage() // 옆 탭은 이미 손가락을 따라 들어왔다
    return t ? goTab(t) : Promise.resolve()
  },
})

// 데스크톱 키보드 단축키 (? 로 목록)
installShortcuts({
  go: (to) => (to === '/now' ? openNow() : go(to)),
  path: () => router.state.location.pathname,
  back: goUp,
})

engine() // <audio> 생성 + Media Session 핸들러 등록
soundFx() // 소리 처리: 음량 평준화·EQ·크로스페이드·gapless (lib/sound.ts 설정)
installVolume() // 이 기기에서 맞춰 둔 음량
// 반복 설정은 서버(사용자 설정)에 있고, 곡 끝에서 반복하는 건 엔진
createRoot(() => createEffect(() => engine().setRepeat(me()?.settings.repeat ?? 'off')))
render(() => <RouterProvider router={router} />, document.getElementById('app')!)

import { Link } from '@tanstack/solid-router'
import Heart from 'lucide-solid/icons/heart'
import House from 'lucide-solid/icons/house'
import LibraryBig from 'lucide-solid/icons/library-big'
import Plus from 'lucide-solid/icons/plus'
import Search from 'lucide-solid/icons/search'
import Settings from 'lucide-solid/icons/settings'
import TrendingUp from 'lucide-solid/icons/trending-up'
import { For, type JSX } from 'solid-js'
import { createPlaylist, me, playlists } from '../lib/library.ts'
import { activeTab, goTab } from '../lib/tabs.ts'
import { likedHref, playlistHref, sharedHref } from '../lib/nav.ts'
import { followed } from '../lib/share.ts'
import { RouteLink } from './RouteLink.tsx'
import { Mosaic } from './Artwork.tsx'
import { Wordmark } from './Brand.tsx'
import { tr } from '../lib/i18n.ts'

const NAV: { to: '/' | '/search' | '/trending' | '/library' | '/settings'; label: string; icon: (p: { class?: string }) => JSX.Element; exact?: boolean }[] = [
  { to: '/', get label() { return tr('nav.home') }, icon: House, exact: true },
  { to: '/search', get label() { return tr('nav.search') }, icon: Search },
  { to: '/trending', get label() { return tr('nav.trending') }, icon: TrendingUp },
  { to: '/library', get label() { return tr('nav.library') }, icon: LibraryBig },
]

/** 휴대폰 탭 바의 다섯째 '나': 이름 첫 글자 동그라미 (사이드바엔 맨 아래 계정 줄로 따로 있다) */
function MeIcon(p: { class?: string }) {
  return (
    <span class={`grid place-items-center rounded-full bg-white/[0.14] text-[11px] font-semibold leading-none text-fg ${p.class ?? ''}`} aria-hidden="true">
      {(me()?.name ?? '?').slice(0, 1).toUpperCase()}
    </span>
  )
}
const TABS_MOBILE = [...NAV, { to: '/settings' as const, get label() { return tr('nav.me') }, icon: MeIcon }]

/** 사이드바·모바일 홈 머리의 로고 = 워드마크 (components/Brand.tsx) */
export function Logo(p: { class?: string }) {
  return <Wordmark class={`text-[30px] text-cream ${p.class ?? ''}`} />
}

export function Sidebar(p: { inert?: boolean }) {
  const item = 'flex items-center gap-3 rounded-lg px-3 py-2 text-[15px] font-medium text-dim transition-colors hover:text-fg'
  return (
    <aside class="hidden w-60 shrink-0 flex-col gap-2 border-r border-line bg-panel/60 p-3 md:flex lg:w-64" aria-label={tr('nav.sidebar')} inert={p.inert || undefined}>
      <div class="px-3 pt-2 pb-4">
        <Logo />
      </div>
      <nav class="flex flex-col gap-0.5" aria-label={tr('nav.main')}>
        <For each={NAV}>
          {(n) => (
            <Link to={n.to} class={item} activeProps={{ class: '!text-fg bg-white/[0.06]' }} activeOptions={{ exact: n.exact }}>
              <n.icon class="size-5" />
              {n.label}
            </Link>
          )}
        </For>
      </nav>

      <div class="mt-4 flex items-center justify-between px-3 text-xs font-semibold tracking-wide text-faint">
        {tr('nav.myPlaylists')}
        <button class="grid size-6 place-items-center rounded-md hover:bg-white/10 hover:text-fg" onClick={() => void createPlaylist()} aria-label={tr('playlist.new')}>
          <Plus class="size-4" />
        </button>
      </div>
      <div class="thin-scrollbar -mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1">
        <RouteLink href={likedHref} class="flex items-center gap-3 rounded-lg p-1.5 hover:bg-white/[0.05]" activeClass="bg-white/[0.06]">
          <div class="grid size-9 place-items-center rounded-md bg-gradient-to-br from-violet-500 to-sky-400">
            <Heart class="size-4 text-white" fill="currentColor" />
          </div>
          <span class="truncate text-sm">{tr('nav.liked')}</span>
        </RouteLink>
        <For each={playlists()}>
          {(pl) => (
            <RouteLink href={playlistHref(pl.id)} class="flex items-center gap-3 rounded-lg p-1.5 hover:bg-white/[0.05]" activeClass="bg-white/[0.06]">
              <Mosaic urls={pl.artwork} class="size-9" />
              <div class="min-w-0">
                <div class="truncate text-sm">{pl.name}</div>
                <div class="text-xs text-faint">{tr('count.songs', pl.count)}</div>
              </div>
            </RouteLink>
          )}
        </For>
        {/* 공유받은(팔로우한) 플레이리스트: 누가 만들었는지 */}
        <For each={followed()}>
          {(pl) => (
            <RouteLink href={sharedHref(pl.shareToken)} class="flex items-center gap-3 rounded-lg p-1.5 hover:bg-white/[0.05]" activeClass="bg-white/[0.06]">
              <Mosaic urls={pl.artwork} class="size-9" />
              <div class="min-w-0">
                <div class="truncate text-sm">{pl.name}</div>
                <div class="truncate text-xs text-faint">{pl.owner}</div>
              </div>
            </RouteLink>
          )}
        </For>
      </div>

      <Link to="/settings" class={`${item} mt-1`} activeProps={{ class: '!text-fg bg-white/[0.06]' }}>
        <div class="grid size-6 place-items-center rounded-full bg-raise text-xs font-semibold text-fg">{(me()?.name ?? '?').slice(0, 1).toUpperCase()}</div>
        <span class="min-w-0 flex-1 truncate text-sm">{me()?.name ?? '…'}</span>
        <Settings class="size-4" />
      </Link>
    </aside>
  )
}

/**
 * 휴대폰 아래 탭 (홈·검색·트렌딩·보관함·나). 플레이리스트·관리처럼 탭 아래 화면에 있어도 그 탭을 밝힌다.
 * 다른 탭으로 가면 그 탭에서 보던 자리(검색어·스크롤)로, 지금 탭을 다시 누르면 맨 위로 (lib/tabs.ts)
 */
export function TabBar(p: { inert?: boolean }) {
  return (
    <nav class="pb-safe calm-when-sheet grid grid-cols-5 border-t border-line bg-bg/90 backdrop-blur-xl android:bg-bg/97 md:hidden" aria-label={tr('nav.tabs')} inert={p.inert || undefined}>
      <For each={TABS_MOBILE}>
        {(n) => (
          <Link
            to={n.to}
            class={`flex min-w-0 flex-col items-center gap-1 pt-2 pb-1.5 text-[11px] transition-colors active:opacity-60 ${activeTab() === n.to ? 'text-fg' : 'text-faint'}`}
            aria-current={activeTab() === n.to ? 'page' : undefined}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return
              e.preventDefault()
              goTab(n.to)
            }}
          >
            <n.icon class="size-[22px]" />
            <span class="max-w-full truncate px-0.5">{n.label}</span>
          </Link>
        )}
      </For>
    </nav>
  )
}

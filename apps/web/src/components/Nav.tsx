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
import { likedHref, playlistHref } from '../lib/nav.ts'
import { RouteLink } from './RouteLink.tsx'
import { Mosaic } from './Artwork.tsx'
import { Wordmark } from './Brand.tsx'

const NAV: { to: '/' | '/search' | '/trending' | '/library'; label: string; icon: (p: { class?: string }) => JSX.Element; exact?: boolean }[] = [
  { to: '/', label: '홈', icon: House, exact: true },
  { to: '/search', label: '검색', icon: Search },
  { to: '/trending', label: '트렌딩', icon: TrendingUp },
  { to: '/library', label: '보관함', icon: LibraryBig },
]

/** 사이드바·모바일 홈 머리의 로고 = 워드마크 (components/Brand.tsx) */
export function Logo(p: { class?: string }) {
  return <Wordmark class={`text-[30px] text-cream ${p.class ?? ''}`} />
}

export function Sidebar(p: { inert?: boolean }) {
  const item = 'flex items-center gap-3 rounded-lg px-3 py-2 text-[15px] font-medium text-dim transition-colors hover:text-fg'
  return (
    <aside class="hidden w-60 shrink-0 flex-col gap-2 border-r border-line bg-panel/60 p-3 md:flex lg:w-64" aria-label="사이드바" inert={p.inert || undefined}>
      <div class="px-3 pt-2 pb-4">
        <Logo />
      </div>
      <nav class="flex flex-col gap-0.5" aria-label="주 메뉴">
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
        내 플레이리스트
        <button class="grid size-6 place-items-center rounded-md hover:bg-white/10 hover:text-fg" onClick={() => void createPlaylist()} aria-label="새 플레이리스트">
          <Plus class="size-4" />
        </button>
      </div>
      <div class="thin-scrollbar -mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1">
        <RouteLink href={likedHref} class="flex items-center gap-3 rounded-lg p-1.5 hover:bg-white/[0.05]" activeClass="bg-white/[0.06]">
          <div class="grid size-9 place-items-center rounded-md bg-gradient-to-br from-violet-500 to-sky-400">
            <Heart class="size-4 text-white" fill="currentColor" />
          </div>
          <span class="truncate text-sm">좋아요한 곡</span>
        </RouteLink>
        <For each={playlists()}>
          {(pl) => (
            <RouteLink href={playlistHref(pl.id)} class="flex items-center gap-3 rounded-lg p-1.5 hover:bg-white/[0.05]" activeClass="bg-white/[0.06]">
              <Mosaic urls={pl.artwork} class="size-9" />
              <div class="min-w-0">
                <div class="truncate text-sm">{pl.name}</div>
                <div class="text-xs text-faint">{pl.count}곡</div>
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
 * 휴대폰 아래 탭. 플레이리스트·설정처럼 탭 아래 화면에 있어도 그 탭을 밝힌다.
 * 다른 탭으로 가면 그 탭에서 보던 자리(검색어·스크롤)로, 지금 탭을 다시 누르면 맨 위로 (lib/tabs.ts)
 */
export function TabBar(p: { inert?: boolean }) {
  return (
    <nav class="pb-safe calm-when-sheet grid grid-cols-4 border-t border-line bg-bg/90 backdrop-blur-xl android:bg-bg/97 md:hidden" aria-label="탭" inert={p.inert || undefined}>
      <For each={NAV}>
        {(n) => (
          <Link
            to={n.to}
            class={`flex flex-col items-center gap-1 pt-2 pb-1.5 text-[11px] transition-colors active:opacity-60 ${activeTab() === n.to ? 'text-fg' : 'text-faint'}`}
            aria-current={activeTab() === n.to ? 'page' : undefined}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return
              e.preventDefault()
              goTab(n.to)
            }}
          >
            <n.icon class="size-[22px]" />
            {n.label}
          </Link>
        )}
      </For>
    </nav>
  )
}

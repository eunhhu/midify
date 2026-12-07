/** 최근 재생 미리 보기 (검색 탭 빈 화면 · 보관함). '모두 보기' → 재생 기록 화면 (routes/History.tsx) */
import { useRouterState } from '@tanstack/solid-router'
import { Show } from 'solid-js'
import { fmtAgo } from '../lib/format.ts'
import { historyHref } from '../lib/nav.ts'
import type { HistoryItem } from '../lib/history.ts'
import { RouteLink } from './RouteLink.tsx'
import { TrackList } from './TrackRow.tsx'

export function RecentPlays(p: {
  items: HistoryItem[]
  onPlay: (items: HistoryItem[], index: number) => void
  /** 작은 제목 (검색 탭: '최근 검색'과 같은 모양) */
  small?: boolean
  class?: string
}) {
  const path = useRouterState({ select: (s) => s.location.pathname })
  return (
    <Show when={p.items.length}>
      <section class={p.class} aria-label="최근 재생">
        <div class={`flex items-end justify-between px-2 ${p.small ? 'mb-1' : 'mb-2'}`}>
          <h2 class={p.small ? 'text-sm font-semibold text-dim' : 'text-xl font-bold tracking-tight'}>최근 재생</h2>
          {/* 연 탭 아래의 재생 기록 (검색 → /search/history, 보관함 → /library/history): 뒤로 = 연 탭 */}
          <RouteLink href={historyHref(path())} class={`shrink-0 font-medium text-dim hover:text-fg ${p.small ? 'text-xs' : 'text-sm'}`}>
            모두 보기
          </RouteLink>
        </div>
        <TrackList tracks={p.items} meta={(t) => fmtAgo((t as HistoryItem).playedAt)} onPlay={(i) => p.onPlay(p.items, i)} />
      </section>
    </Show>
  )
}

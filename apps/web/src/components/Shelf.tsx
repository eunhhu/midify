import Play from 'lucide-solid/icons/play'
import { For, type JSX, Show } from 'solid-js'
import { longPress } from '../lib/gestures.ts'
import { player } from '../player/store.ts'
import { Artwork } from './Artwork.tsx'
import { Eq, type Track, trackMenu } from './TrackRow.tsx'
import { openMenu } from './Menu.tsx'
import { UpButton } from './UpButton.tsx'

/** 가로로 넘기는 선반 (홈) */
export function Shelf(p: { title: string; sub?: string; action?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="animate-fade-in">
      <div class="mb-3 flex items-end justify-between gap-3 px-4 md:px-8">
        <div class="min-w-0">
          <h2 class="truncate text-xl font-bold tracking-tight">{p.title}</h2>
          <Show when={p.sub}>
            <p class="mt-0.5 truncate text-sm text-faint">{p.sub}</p>
          </Show>
        </div>
        {p.action}
      </div>
      <div class="no-scrollbar flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 md:scroll-px-8 md:gap-4 md:px-8">{p.children}</div>
    </section>
  )
}

/** 정사각 아트 카드 (곡) */
export function TrackCard(p: { track: Track; onPlay: () => void; badge?: string }) {
  const active = () => player.item?.itunesId === p.track.itunesId
  return (
    <div
      class="group w-[136px] shrink-0 cursor-pointer snap-start md:w-[164px]"
      onClick={() => p.onPlay()}
      onContextMenu={(e) => (e.preventDefault(), openMenu(e.currentTarget, trackMenu(p.track), p.track.title))}
      ref={(el) => longPress(el, () => openMenu(el, trackMenu(p.track), p.track.title))}
      data-testid="track-card"
    >
      <div class="relative">
        <Artwork url={p.track.artworkUrl} size={400} class="aspect-square w-full shadow-lg shadow-black/30" rounded="rounded-xl" />
        <div class="absolute right-2 bottom-2 grid size-10 translate-y-1 place-items-center rounded-full bg-fg text-bg opacity-0 shadow-lg transition-all group-hover:translate-y-0 group-hover:opacity-100">
          <Play class="size-4 translate-x-px" fill="currentColor" />
        </div>
        <Show when={active()}>
          <div class="absolute top-2 left-2 grid size-7 place-items-center rounded-full bg-black/60 text-accent backdrop-blur">
            <Eq paused={player.paused} />
          </div>
        </Show>
        <Show when={p.badge}>
          <div class="absolute top-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur">{p.badge}</div>
        </Show>
      </div>
      <div class={`mt-2 truncate text-sm font-medium ${active() ? 'text-accent' : ''}`}>{p.track.title}</div>
      <div class="truncate text-[13px] text-dim">{p.track.artist}</div>
    </div>
  )
}

export function ShelfSkeleton() {
  return (
    <div class="flex gap-3 overflow-hidden px-4 md:gap-4 md:px-8">
      <For each={Array.from({ length: 7 })}>
        {() => (
          <div class="w-[136px] shrink-0 md:w-[164px]">
            <div class="skeleton aspect-square w-full rounded-xl" />
            <div class="skeleton mt-2 h-3.5 w-3/4 rounded" />
            <div class="skeleton mt-1.5 h-3 w-1/2 rounded" />
          </div>
        )}
      </For>
    </div>
  )
}

export function Chips<T extends string>(p: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; class?: string }) {
  return (
    <div class={`no-scrollbar flex gap-2 overflow-x-auto ${p.class ?? ''}`}>
      <For each={p.options}>
        {(o) => (
          <button
            class={`shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${p.value === o.value ? 'bg-fg text-bg' : 'bg-white/[0.07] text-fg hover:bg-white/[0.12]'}`}
            onClick={() => p.onChange(o.value)}
          >
            {o.label}
          </button>
        )}
      </For>
    </div>
  )
}

export function PageTitle(p: { children: JSX.Element; sub?: JSX.Element; right?: JSX.Element }) {
  return (
    <header class="flex items-end justify-between gap-3 px-4 pt-6 pb-4 md:px-8 md:pt-10">
      <div class="min-w-0">
        <UpButton class="-mt-3 mb-1 -ml-2" />
        <h1 class="truncate text-[28px] font-bold tracking-tight md:text-4xl">{p.children}</h1>
        <Show when={p.sub}>
          <p class="mt-1 text-sm text-dim">{p.sub}</p>
        </Show>
      </div>
      {p.right}
    </header>
  )
}

export function ErrorNote(p: { error: Error | null; retry?: () => void }) {
  return (
    <div class="mx-4 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-red-200 md:mx-8">
      {p.error?.message ?? '불러오지 못했어요'}
      <Show when={p.retry}>
        <button class="ml-2 underline" onClick={() => p.retry!()}>
          다시 시도
        </button>
      </Show>
    </div>
  )
}

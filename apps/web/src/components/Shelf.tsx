import ChevronLeft from 'lucide-solid/icons/chevron-left'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import Play from 'lucide-solid/icons/play'
import { createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js'
import { Motion } from 'solid-motionone'
import { longPress } from '../lib/gestures.ts'
import { fx, scrollGlide } from '../lib/motion.ts'
import { keepShelf, recallShelf } from '../lib/tabs.ts'
import { player } from '../player/store.ts'
import { Artwork } from './Artwork.tsx'
import { SourceBadge } from './SourceBadge.tsx'
import { Eq, type Track, trackMenu } from './TrackRow.tsx'
import { openMenu } from './Menu.tsx'
import { UpButton } from './UpButton.tsx'
import { tr } from '../lib/i18n.ts'

/**
 * 가로로 넘기는 선반 (홈). 마우스 기기엔 머리 오른쪽에 ‹ › (휠만 있는 마우스로는 가로로 못 넘긴다)
 */
export function Shelf(p: { title: string; sub?: string; action?: JSX.Element; children: JSX.Element }) {
  let row!: HTMLDivElement
  const [edge, setEdge] = createSignal({ start: true, end: true })
  // 넘겨 둔 자리: 뒤로·탭으로 돌아왔으면 그대로 (lib/tabs.ts). 새로 들어왔으면 처음부터.
  // 그리는 동안 읽는다 (마운트 뒤엔 화면 바뀜 처리가 끝나 '돌아온 것'인지 모른다)
  const left = recallShelf(p.title)
  const path = location.pathname
  const update = () => setEdge({ start: row.scrollLeft <= 4, end: row.scrollLeft + row.clientWidth >= row.scrollWidth - 4 })
  onMount(() => {
    // 막 붙은 줄은 아직 폭이 없어 맞춰지지 않는다 → 맞을 때까지 몇 프레임 (본문 스크롤 되살리기와 같이 0.6초까지)
    if (left > 0) {
      const until = performance.now() + 600
      const apply = () => {
        row.scrollLeft = left
        if (Math.abs(row.scrollLeft - left) > 1 && performance.now() < until) requestAnimationFrame(apply)
      }
      apply()
    }
    update()
    // 카드가 나중에 채워지거나 창 크기가 바뀌면 다시
    const ro = new ResizeObserver(update)
    ro.observe(row)
    const mo = new MutationObserver(update)
    mo.observe(row, { childList: true })
    onCleanup(() => (ro.disconnect(), mo.disconnect()))
  })
  /** 한 화면 가까이 넘기되 카드 시작(scroll-snap 자리)에 맞춰 멈춘다 */
  const page = (dir: -1 | 1) => {
    const pad = parseFloat(getComputedStyle(row).scrollPaddingLeft) || 0
    const base = row.getBoundingClientRect().left - row.scrollLeft + pad
    const want = row.scrollLeft + dir * row.clientWidth * 0.85
    const starts = [...row.children].map((c) => c.getBoundingClientRect().left - base)
    const left = starts.reduce((best, x) => (Math.abs(x - want) < Math.abs(best - want) ? x : best), want)
    void scrollGlide(row, { left })
  }
  const arrow = 'grid size-8 place-items-center rounded-full bg-white/[0.06] text-dim transition-colors hover:bg-white/[0.12] hover:text-fg disabled:opacity-30 disabled:hover:bg-white/[0.06]'
  return (
    <Motion.section {...fx.fade}>
      <div class="mb-3 flex items-end justify-between gap-3 px-4 md:px-8">
        <div class="min-w-0">
          <h2 class="truncate text-xl font-bold tracking-tight">{p.title}</h2>
          <Show when={p.sub}>
            <p class="mt-0.5 truncate text-sm text-faint">{p.sub}</p>
          </Show>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          {p.action}
          <Show when={!(edge().start && edge().end)}>
            <div class="hidden gap-1 [@media(hover:hover)]:flex">
              <button class={arrow} onClick={() => page(-1)} disabled={edge().start} aria-label={tr('shelf.prev', p.title)}>
                <ChevronLeft class="size-[18px]" />
              </button>
              <button class={arrow} onClick={() => page(1)} disabled={edge().end} aria-label={tr('shelf.next', p.title)}>
                <ChevronRight class="size-[18px]" />
              </button>
            </div>
          </Show>
        </div>
      </div>
      <div
        ref={row}
        onScroll={() => {
          if (!row.isConnected) return // 화면을 떠나며 떼어진 뒤에 온 이벤트 (위치가 0으로 읽힌다)
          update()
          keepShelf(p.title, row.scrollLeft, path)
        }}
        class="no-scrollbar flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 md:scroll-px-8 md:gap-4 md:px-8">
        {p.children}
      </div>
    </Motion.section>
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
          <div class="absolute top-2 left-2 grid size-7 place-items-center rounded-full bg-black/70 text-accent">
            <Eq paused={player.paused} />
          </div>
        </Show>
        <Show when={p.badge}>
          <div class="absolute top-2 right-2 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white/90">{p.badge}</div>
        </Show>
      </div>
      <div class={`mt-2 truncate text-sm font-medium ${active() ? 'text-accent' : ''}`}>{p.track.title}</div>
      <div class="flex min-w-0 items-center gap-1.5 text-[13px] text-dim">
        <SourceBadge track={p.track} />
        <span class="truncate">{p.track.artist}</span>
      </div>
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
      {p.error?.message ?? tr('common.loadFailed')}
      <Show when={p.retry}>
        <button class="ml-2 underline" onClick={() => p.retry!()}>
          {tr('common.retry')}
        </button>
      </Show>
    </div>
  )
}

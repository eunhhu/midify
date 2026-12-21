import type { TrackSummary } from '@midify/server'
import Check from 'lucide-solid/icons/check'
import CircleArrowDown from 'lucide-solid/icons/circle-arrow-down'
import Disc3 from 'lucide-solid/icons/disc-3'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import GripVertical from 'lucide-solid/icons/grip-vertical'
import Heart from 'lucide-solid/icons/heart'
import LoaderCircle from 'lucide-solid/icons/loader-circle'
import ListMusic from 'lucide-solid/icons/list-music'
import ListPlus from 'lucide-solid/icons/list-plus'
import ListStart from 'lucide-solid/icons/list-start'
import Play from 'lucide-solid/icons/play'
import Plus from 'lucide-solid/icons/plus'
import UserRound from 'lucide-solid/icons/user-round'
import { createSignal, For, type JSX, onCleanup, Show } from 'solid-js'
import { openAlbum, openArtist } from '../lib/catalog.ts'
import { fmtMs } from '../lib/format.ts'
import { longPress } from '../lib/gestures.ts'
import { bump, flipList } from '../lib/motion.ts'
import { reorderHandle } from '../lib/reorder.ts'
import { addToPlaylist, createPlaylist, isLiked, playlists, toggleLike } from '../lib/library.ts'
import { toggleSaveTrack } from '../lib/offline/actions.ts'
import { isSaved, singlePinned } from '../lib/offline/store.ts'
import { enqueue, starting, unavailable } from '../lib/queue.ts'
import { toast } from '../lib/ui.ts'
import { player } from '../player/store.ts'
import { Artwork } from './Artwork.tsx'
import { type MenuItem, openMenu } from './Menu.tsx'
import { noCatalog, SourceBadge } from './SourceBadge.tsx'
import { StatusBadge } from './StatusBadge.tsx'
import { tr } from '../lib/i18n.ts'

export type Track = Pick<TrackSummary, 'itunesId' | 'title' | 'artist' | 'album' | 'durationMs' | 'artworkUrl'> & {
  trackId?: number | null
  status?: TrackSummary['status']
  /** youtube = YouTube에서 가져온 곡 (뱃지, 아티스트·앨범 화면 없음) */
  source?: TrackSummary['source']
}

/** 곡 공통 메뉴: 다음에 재생 · 큐 끝에 · 플레이리스트에 · 좋아요 · 아티스트 · 앨범 (+ 화면별 추가 항목). YouTube 곡은 아티스트·앨범 화면이 없다 */
export function trackMenu(t: Track, extra: MenuItem[] = []): MenuItem[] {
  return [
    { label: tr('queue.playNext'), icon: ListStart, run: () => void enqueue([t.itunesId], 'next') },
    { label: tr('queue.append'), icon: ListPlus, run: () => void enqueue([t.itunesId], 'append') },
    {
      label: tr('track.addToPlaylist'),
      icon: ListMusic,
      items: () => [
        { label: tr('playlist.new'), icon: Plus, run: () => void createPlaylist({ itunesIds: [t.itunesId] }) },
        ...playlists().map((pl) => ({ label: pl.name, hint: tr('count.songs', pl.count), run: () => void addToPlaylist(pl, [t.itunesId]) })),
      ],
    },
    { label: isLiked(t.itunesId) ? tr('track.unlike') : tr('track.like'), icon: Heart, run: () => void toggleLike(t.itunesId, { tell: true }) },
    // 오프라인 저장: 한 곡씩. 좋아요·플레이리스트 저장으로 이미 받아 둔 곡은 그쪽에서 끈다
    ...(singlePinned(t.itunesId) || !isSaved(t.itunesId)
      ? [{ label: singlePinned(t.itunesId) ? tr('track.unsaveOffline') : tr('track.saveOffline'), icon: CircleArrowDown, run: () => toggleSaveTrack({ ...t, trackId: t.trackId ?? null }) }]
      : []),
    ...(noCatalog(t)
      ? []
      : [
          { label: tr('track.goArtist'), icon: UserRound, run: () => void openArtist(t.itunesId) },
          { label: tr('track.goAlbum'), icon: Disc3, run: () => void openAlbum(t.itunesId) },
        ]),
    ...extra,
  ]
}

export function LikeButton(p: { itunesId: number; class?: string; size?: string }) {
  return (
    <button
      class={`grid place-items-center rounded-full transition-colors hover:text-fg active:scale-90 ${isLiked(p.itunesId) ? 'text-accent' : 'text-faint'} ${p.class ?? 'size-8'}`}
      onClick={(e) => {
        e.stopPropagation()
        if (!isLiked(p.itunesId)) bump(e.currentTarget.firstElementChild)
        void toggleLike(p.itunesId)
      }}
      aria-label={isLiked(p.itunesId) ? tr('track.unlike') : tr('track.like')}
      aria-pressed={isLiked(p.itunesId)}
    >
      <Heart class={p.size ?? 'size-[18px]'} fill={isLiked(p.itunesId) ? 'currentColor' : 'none'} />
    </button>
  )
}

/** 큐 맨 뒤에 추가 (행의 빠른 버튼). 누르면 잠깐 체크로 바뀐다 */
export function QueueAddButton(p: { itunesId: number; title: string; class?: string }) {
  const [done, setDone] = createSignal(false)
  let h: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(h))
  return (
    <button
      class={`grid place-items-center rounded-full transition-colors hover:text-fg active:scale-90 ${done() ? 'text-accent' : 'text-faint'} ${p.class ?? 'size-8'}`}
      onClick={(e) => {
        e.stopPropagation()
        const btn = e.currentTarget
        void enqueue([p.itunesId], 'append').then((ok) => {
          if (!ok) return // 못 넣었다고 이미 알렸다
          setDone(true)
          bump(btn.firstElementChild) // 방금 바뀐 체크
          clearTimeout(h)
          h = setTimeout(() => setDone(false), 1400)
        })
      }}
      aria-label={tr('queue.appendItem', p.title)}
      title={tr('queue.append')}
    >
      <Show when={done()} fallback={<ListPlus class="size-[18px]" />}>
        <Check class="size-[18px]" />
      </Show>
    </button>
  )
}

/** 재생 중 표시 (막대 세 개) */
export function Eq(p: { paused?: boolean; class?: string }) {
  return (
    <span class={`eq flex h-3.5 items-end gap-[2px] ${p.paused ? 'paused' : ''} ${p.class ?? ''}`} aria-hidden="true">
      <span class="h-full w-[3px] rounded-full bg-current" />
      <span class="h-full w-[3px] rounded-full bg-current" />
      <span class="h-full w-[3px] rounded-full bg-current" />
    </span>
  )
}

export function TrackRow(p: {
  track: Track
  /** 왼쪽 번호 (순위 등). 없으면 아트만 */
  rank?: number
  onPlay: () => void
  menu?: MenuItem[]
  /** 아래 줄에 덧붙일 정보 (재생 수, 추천 이유 등) */
  meta?: JSX.Element
  /** 오른쪽 끝 추가 버튼 (큐에서 빼기 등) */
  trailing?: JSX.Element
  showStatus?: boolean
  /** 이 행이 지금 곡인지 직접 지정 (큐 화면: 같은 곡이 두 번 있을 수 있음) */
  active?: boolean
  dim?: boolean
  /** 좋아요·큐 추가 빠른 버튼 (큐 화면에선 끈다) */
  quick?: boolean
  /** 끌어서 순서 바꾸기 (목록 안 위치). 주면 오른쪽 끝에 손잡이가 생긴다 */
  onReorder?: (from: number, to: number) => Promise<unknown> | void
}) {
  // 방금 눌러 서버에 보내는 중인 곡은 응답 전에 바로 이 줄이 '준비 중' (lib/queue.ts starting)
  const isStarting = () => starting() === p.track.itunesId
  const active = () => isStarting() || (p.active ?? (starting() === null && player.item?.itunesId === p.track.itunesId && !!player.item))
  const quick = () => p.quick ?? true
  const menu = (el: HTMLElement) => openMenu(el, trackMenu(p.track, p.menu), p.track.title)
  // 오프라인이고 저장 안 된 곡: 흐리게, 눌러도 재생하지 않는다 (메뉴는 연다: 저장 예약 등)
  const off = () => unavailable(p.track)
  // 열 표시는 화면 폭이 아니라 이 행이 놓인 자리의 폭으로 정한다 (오른쪽 큐 패널·두 단 차트에서도 제목이 안 눌리게)
  return (
    <div class="@container break-inside-avoid" data-reorder={p.onReorder ? '' : undefined} data-flip-key={p.track.itunesId}>
    <div
      class={`group flex cursor-pointer select-none items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-white/[0.05] active:bg-white/[0.08] has-[.row-main:focus-visible]:bg-white/[0.06] has-[.row-main:focus-visible]:outline-2 has-[.row-main:focus-visible]:outline-accent ${p.dim || off() ? 'opacity-50' : ''}`}
      onClick={() => (off() ? toast(tr('offline.lost')) : p.onPlay())}
      aria-disabled={off() || undefined}
      onContextMenu={(e) => {
        e.preventDefault()
        menu(e.currentTarget)
      }}
      ref={(el) => longPress(el, () => menu(el))}
      data-testid="track-row"
    >
      <Show when={p.rank !== undefined}>
        <div class="tabular w-6 shrink-0 text-center text-sm text-faint">
          <Show when={active()} fallback={p.rank}>
            <Show when={!isStarting()} fallback={<LoaderCircle class="mx-auto size-4 animate-spin text-accent" />}>
              <Eq paused={player.paused} class="mx-auto text-accent" />
            </Show>
          </Show>
        </div>
      </Show>
      <div class="relative">
        <Artwork url={p.track.artworkUrl} size={120} class="size-11" />
        <div class="absolute inset-0 hidden place-items-center rounded-md bg-black/50 group-hover:grid">
          <Play class="size-4" fill="currentColor" />
        </div>
        <Show when={p.rank === undefined && active()}>
          <div class="absolute inset-0 grid place-items-center rounded-md bg-black/55 group-hover:hidden">
            <Show when={!isStarting()} fallback={<LoaderCircle class="size-5 animate-spin text-accent" />}>
              <Eq paused={player.paused} class="text-accent" />
            </Show>
          </div>
        </Show>
      </div>
      <div class="min-w-0 flex-1">
        {/* 키보드로 행을 고르는 자리: 누르면 클릭이 행까지 올라가 재생된다 */}
        <button
          type="button"
          class={`row-main block w-full truncate text-left text-[15px] leading-tight outline-none ${active() ? 'font-medium text-accent' : ''}`}
          aria-label={tr('track.rowAria', p.track.title, p.track.artist, active())}
          aria-current={active() ? 'true' : undefined}
        >
          {p.track.title}
        </button>
        <div class="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] text-dim">
          <Show when={p.showStatus && p.track.status && p.track.status !== 'ready'}>
            <StatusBadge status={p.track.status!} />
          </Show>
          <SourceBadge track={p.track} />
          <Show when={isSaved(p.track.itunesId)}>
            <CircleArrowDown class="size-3.5 shrink-0 text-accent" aria-label={tr('track.savedOffline')} />
          </Show>
          <span class="truncate">{p.track.artist}</span>
          <Show when={p.meta}>
            <span class="shrink-0 text-faint">·</span>
            <span class="shrink-0 truncate text-faint">{p.meta}</span>
          </Show>
        </div>
      </div>
      <div class="hidden shrink-0 truncate text-sm text-faint @xl:block @xl:w-40 @3xl:w-56">{p.track.album}</div>
      {/* 오른쪽 버튼 묶음: 붙여서 제목 자리를 아낀다. 보이는 원은 동그랗게, 누르는 자리만 세로로 44px (tap-y) */}
      <div class="-mr-1 flex shrink-0 items-center">
        <LikeButton itunesId={p.track.itunesId} class={`tap-y size-8 shrink-0 ${quick() ? '' : 'hidden @md:grid'}`} />
        <div class="tabular hidden w-11 shrink-0 pr-1 text-right text-[13px] text-faint @md:block">{fmtMs(p.track.durationMs)}</div>
        <Show when={quick()}>
          <QueueAddButton itunesId={p.track.itunesId} title={p.track.title} class="tap-y size-8 shrink-0" />
        </Show>
        {p.trailing}
        <button
          class="tap-y grid size-8 shrink-0 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg"
          onClick={(e) => {
            e.stopPropagation()
            menu(e.currentTarget)
          }}
          aria-label={tr('track.menuAria', p.track.title)}
          aria-haspopup="menu"
        >
          <Ellipsis class="size-[18px]" />
        </button>
        <Show when={p.onReorder}>
          <button
            type="button"
            class="tap-y grid size-8 shrink-0 cursor-grab place-items-center rounded-full text-faint hover:text-fg active:cursor-grabbing"
            ref={(el) => reorderHandle(el, { onMove: (from, to) => p.onReorder?.(from, to), label: () => p.track.title })}
            aria-label={tr('track.reorderAria', p.track.title)}
            title={tr('track.reorderHint')}
          >
            <GripVertical class="size-[18px]" />
          </button>
        </Show>
      </div>
    </div>
    </div>
  )
}

/** 목록 전체: 곡을 누르면 이 목록을 큐로, 누른 곡부터 */
export function TrackList(p: {
  tracks: Track[]
  onPlay: (index: number) => void
  ranked?: boolean
  meta?: (t: Track, i: number) => JSX.Element
  menu?: (t: Track, i: number) => MenuItem[]
  showStatus?: boolean
  class?: string
  /** 끌어서 순서 바꾸기 */
  onReorder?: (from: number, to: number) => Promise<unknown> | void
  /** 곡이 빠지고 들어오고 자리 바꿀 때 행이 미끄러지게 (사용자가 고치는 목록: 플레이리스트·좋아요) */
  flip?: boolean
}) {
  return (
    <div class={p.class ?? 'flex flex-col'} ref={(el) => p.flip && flipList(el)}>
      <For each={p.tracks}>
        {(t, i) => (
          <TrackRow
            track={t}
            rank={p.ranked ? i() + 1 : undefined}
            onPlay={() => p.onPlay(i())}
            meta={p.meta?.(t, i())}
            menu={p.menu?.(t, i())}
            showStatus={p.showStatus}
            onReorder={p.onReorder}
          />
        )}
      </For>
    </div>
  )
}

export function TrackListSkeleton(p: { rows?: number }) {
  return (
    <div class="flex flex-col">
      <For each={Array.from({ length: p.rows ?? 8 })}>
        {() => (
          <div class="flex items-center gap-3 px-2 py-1.5">
            <div class="skeleton size-11 rounded-md" />
            <div class="flex-1 space-y-2">
              <div class="skeleton h-3.5 w-2/5 rounded" />
              <div class="skeleton h-3 w-1/4 rounded" />
            </div>
          </div>
        )}
      </For>
    </div>
  )
}

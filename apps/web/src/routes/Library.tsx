import { RouteLink } from '../components/RouteLink.tsx'
import { goUp, likedHref, playlistHref } from '../lib/nav.ts'
import Heart from 'lucide-solid/icons/heart'
import Pencil from 'lucide-solid/icons/pencil'
import Play from 'lucide-solid/icons/play'
import Plus from 'lucide-solid/icons/plus'
import Shuffle from 'lucide-solid/icons/shuffle'
import Trash from 'lucide-solid/icons/trash'
import X from 'lucide-solid/icons/x'
import { For, type JSX, Show } from 'solid-js'
import { Mosaic } from '../components/Artwork.tsx'
import { type MenuItem, openMenu } from '../components/Menu.tsx'
import { longPress } from '../lib/gestures.ts'
import { ErrorNote, PageTitle } from '../components/Shelf.tsx'
import { TrackList, TrackListSkeleton } from '../components/TrackRow.tsx'
import { api, unwrap } from '../lib/api.ts'
import { RecentPlays } from '../components/RecentPlays.tsx'
import { fmtTotal } from '../lib/format.ts'
import { recentPlaysQuery } from '../lib/history.ts'
import { createPlaylist, deletePlaylist, moveInPlaylist, playlists, playlistsQuery, removeFromPlaylist, renamePlaylist } from '../lib/library.ts'
import { createQ } from '../lib/query.ts'
import { playPlaylist, playTracks } from '../lib/queue.ts'
import { UpButton } from '../components/UpButton.tsx'
import { SavedSection, SaveToggle } from '../components/Offline.tsx'
import { offline } from '../lib/net.ts'
import { setSaveLikes, setSavePlaylist } from '../lib/offline/actions.ts'
import { likesPinned, lite, listSnap, playlistPinned } from '../lib/offline/store.ts'

/** 플레이리스트 메뉴 (보관함·홈 타일을 길게 누르거나 우클릭) */
export function playlistMenu(pl: { id: number; name: string; count?: number }): MenuItem[] {
  return [
    { label: '재생', icon: Play, run: () => void playPlaylist(pl.id) },
    { label: '셔플 재생', icon: Shuffle, run: () => void playPlaylist(pl.id, { shuffle: true }) },
    { label: '이름 바꾸기', icon: Pencil, run: () => void renamePlaylist(pl) },
    { label: '삭제', icon: Trash, danger: true, run: () => void deletePlaylist(pl) },
  ]
}

/** 길게 누르기·우클릭으로 메뉴 (링크 타일용) */
export function withMenu(items: () => MenuItem[], title: () => string) {
  return {
    ref: (el: HTMLElement) => longPress(el, () => openMenu(el, items(), title())),
    onContextMenu: (e: MouseEvent) => (e.preventDefault(), openMenu(e.currentTarget as HTMLElement, items(), title())),
  }
}

export function LibraryPage() {
  const recentPlays = createQ(recentPlaysQuery)
  return (
    <div class="pb-10" data-tab="/library">
      <PageTitle
        right={
          <button
            class="flex shrink-0 items-center gap-1.5 rounded-full bg-white/[0.08] px-4 py-2 text-sm font-medium hover:bg-white/[0.12]"
            onClick={() => void createPlaylist()}
          >
            <Plus class="size-4" /> 새 플레이리스트
          </button>
        }
      >
        보관함
      </PageTitle>
      <div class="grid grid-cols-2 gap-x-4 gap-y-6 px-4 sm:grid-cols-3 md:px-8 lg:grid-cols-4 xl:grid-cols-5">
        <RouteLink href={likedHref} class="group">
          <div class="grid aspect-square place-items-center rounded-xl bg-gradient-to-br from-violet-500 via-indigo-500 to-sky-400 shadow-lg shadow-black/30">
            <Heart class="size-12 text-white drop-shadow" fill="currentColor" />
          </div>
          <div class="mt-2 text-sm font-semibold">좋아요한 곡</div>
        </RouteLink>
        <For each={playlists()}>
          {(pl) => (
            <RouteLink href={playlistHref(pl.id)} class="group" {...withMenu(() => playlistMenu(pl), () => pl.name)}>
              <div class="relative">
                <Mosaic urls={pl.artwork} class="aspect-square w-full shadow-lg shadow-black/30" rounded="rounded-xl" />
                {/* 마우스를 올렸을 때만 보이고 눌린다 (휴대폰에선 안 보이는 버튼이 눌려 재생되지 않게. 길게 누르면 메뉴에 재생이 있다) */}
                <button
                  class="pointer-events-none absolute right-2 bottom-2 grid size-11 translate-y-1 place-items-center rounded-full bg-fg text-bg opacity-0 shadow-xl transition-all group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:translate-y-0 focus-visible:opacity-100"
                  onClick={(e) => (e.preventDefault(), e.stopPropagation(), void playPlaylist(pl.id))}
                  aria-label={`${pl.name} 재생`}
                >
                  <Play class="size-4 translate-x-px" fill="currentColor" />
                </button>
              </div>
              <div class="mt-2 truncate text-sm font-semibold">{pl.name}</div>
              <div class="text-[13px] text-dim">{pl.count}곡</div>
            </RouteLink>
          )}
        </For>
      </div>
      {/* 오프라인이면 기다려도 오지 않는다: 이 기기에 저장한 플레이리스트만 위에 보인다 */}
      <Show when={playlistsQuery.isPending && !offline()}>
        <p class="px-8 pt-6 text-sm text-faint">불러오는 중…</p>
      </Show>
      {/* 이 기기에 저장한 곡 (오프라인이면 여기서 바로 듣는다) */}
      <SavedSection class="mt-10 px-2 md:px-6" />
      {/* 최근 들은 곡 10개, 더 길게는 '모두 보기' → 재생 기록. 곡을 누르면 홈의 '최근 들은 곡'처럼 이 목록을 그 곡부터 */}
      <RecentPlays
        items={recentPlays.data?.items ?? []}
        class="mt-10 px-2 md:px-6"
        onPlay={(list, i) =>
          void playTracks(
            list.map((t) => t.itunesId),
            i,
          )
        }
      />
    </div>
  )
}

/** 큰 커버 + 제목 + 재생/셔플 버튼 (플레이리스트·좋아요·아티스트·앨범) */
export function CollectionHeader(p: { cover: JSX.Element; kind: string; title: string; sub: JSX.Element; onPlay: () => void; onShuffle: () => void; extra?: JSX.Element; disabled?: boolean }) {
  return (
    <header class="relative mt-[calc(-1*var(--safe-top))] flex flex-col gap-5 bg-gradient-to-b from-white/[0.07] to-transparent px-4 pt-[calc(var(--safe-top)+32px)] pb-5 md:flex-row md:items-end md:px-8 md:pt-12">
      <UpButton class="absolute top-[calc(var(--safe-top)+4px)] left-2" />
      <div class="mx-auto w-48 shrink-0 shadow-2xl shadow-black/50 md:mx-0 md:w-52">{p.cover}</div>
      <div class="min-w-0 flex-1">
        <div class="text-xs font-semibold text-dim">{p.kind}</div>
        <h1 class="mt-1 text-3xl font-bold tracking-tight break-words md:text-5xl">{p.title}</h1>
        <div class="mt-2 text-sm text-dim">{p.sub}</div>
        <div class="mt-5 flex items-center gap-3">
          <button
            class="grid size-14 place-items-center rounded-full bg-accent-strong text-white shadow-lg shadow-violet-500/30 transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
            onClick={() => p.onPlay()}
            disabled={p.disabled}
            aria-label="재생"
          >
            <Play class="size-6 translate-x-px" fill="currentColor" />
          </button>
          <button
            class="grid size-11 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg disabled:opacity-40"
            onClick={() => p.onShuffle()}
            disabled={p.disabled}
            aria-label="셔플 재생"
          >
            <Shuffle class="size-5" />
          </button>
          {p.extra}
        </div>
      </div>
    </header>
  )
}

export function PlaylistPage(p: { id: number }) {
  const id = () => p.id
  const q = createQ(() => ({ queryKey: ['playlist', id()], queryFn: () => unwrap(api.playlists({ id: id() }).get()) }))
  // 오프라인으로 켜서 아직 못 받았으면: 이 기기에 저장해 둔 사본
  const saved = () => {
    const s = offline() ? listSnap(id()) : null
    return s && { id: id(), name: s.name, count: s.items.length, artwork: s.artwork ?? [], tracks: s.items }
  }
  const pl = () => q.data ?? saved() ?? undefined
  const total = () => (pl()?.tracks ?? []).reduce((s, t) => s + (t.durationMs ?? 0) / 1000, 0)

  return (
    <div class="pb-10">
      <Show when={!q.isError} fallback={<div class="pt-8"><ErrorNote error={q.error} /></div>}>
        <Show
          when={pl()}
          fallback={
            <div class="px-4 pt-10 md:px-8">
              <Show when={offline()} fallback={<TrackListSkeleton />}>
                <UpButton />
                <p class="pt-4 text-dim">오프라인이에요. 이 플레이리스트는 이 기기에 저장하지 않았어요.</p>
              </Show>
            </div>
          }
        >
          <CollectionHeader
            cover={<Mosaic urls={pl()!.artwork} class="aspect-square w-full" rounded="rounded-xl" />}
            kind="플레이리스트"
            title={pl()!.name}
            sub={`${pl()!.count}곡${pl()!.count ? ` · ${fmtTotal(total())}` : ''}`}
            disabled={!pl()!.count}
            onPlay={() => void playPlaylist(id())}
            onShuffle={() => void playPlaylist(id(), { shuffle: true })}
            extra={
              <>
                <SaveToggle
                  on={playlistPinned(id())}
                  items={pl()!.tracks}
                  onChange={(on) => setSavePlaylist(pl()!, on, pl()!.tracks.map((t) => lite({ ...t, trackId: t.trackId ?? null })))}
                />
                <button class="grid size-11 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg" onClick={() => void renamePlaylist(pl()!)} aria-label="이름 바꾸기">
                  <Pencil class="size-[18px]" />
                </button>
                <button
                  class="grid size-11 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-danger"
                  onClick={async () => {
                    if (await deletePlaylist(pl()!)) goUp()
                  }}
                  aria-label="삭제"
                >
                  <Trash class="size-[18px]" />
                </button>
              </>
            }
          />
          <div class="px-2 md:px-6">
            <Show when={pl()!.tracks.length} fallback={<p class="px-4 pt-6 text-dim">아직 곡이 없어요. 곡을 길게 누르거나 ⋯ 메뉴에서 '플레이리스트에 추가'를 눌러보세요.</p>}>
              <TrackList
                tracks={pl()!.tracks}
                ranked
                flip
                onPlay={(i) => void playPlaylist(id(), { startAt: i })}
                menu={(t, i) => [{ label: '이 플레이리스트에서 빼기', icon: X, danger: true, run: () => void removeFromPlaylist(id(), i, t) }]}
                onReorder={(from, to) => moveInPlaylist(id(), from, to)}
              />
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  )
}

export function LikedPage() {
  const q = createQ(() => ({ queryKey: ['liked'], queryFn: () => unwrap(api.likes.get()) }))
  // 오프라인으로 켜서 아직 못 받았으면: 이 기기에 저장해 둔 사본
  const saved = () => (offline() ? listSnap('likes')?.items : undefined)
  const tracks = () => q.data ?? saved() ?? []
  return (
    <div class="pb-10">
      <CollectionHeader
        cover={
          <div class="grid aspect-square place-items-center rounded-xl bg-gradient-to-br from-violet-500 via-indigo-500 to-sky-400">
            <Heart class="size-16 text-white drop-shadow" fill="currentColor" />
          </div>
        }
        kind="모음"
        title="좋아요한 곡"
        sub={`${tracks().length}곡`}
        disabled={!tracks().length}
        onPlay={() => void playTracks(tracks().map((t) => t.itunesId))}
        onShuffle={() => void playTracks(tracks().map((t) => t.itunesId), undefined, { shuffle: true })}
        extra={<SaveToggle on={likesPinned()} items={tracks()} onChange={setSaveLikes} />}
      />
      <div class="px-2 md:px-6">
        <Show when={!q.isPending || saved()} fallback={offline() ? <p class="px-4 pt-6 text-dim">오프라인이에요. 좋아요한 곡을 이 기기에 저장하지 않았어요.</p> : <TrackListSkeleton />}>
          <Show when={tracks().length} fallback={<p class="px-4 pt-6 text-dim">하트를 누른 곡이 여기 모여요.</p>}>
            <TrackList tracks={tracks()} ranked flip onPlay={(i) => void playTracks(tracks().map((t) => t.itunesId), i)} />
          </Show>
        </Show>
      </div>
    </div>
  )
}

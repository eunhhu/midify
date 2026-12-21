import { RouteLink } from '../components/RouteLink.tsx'
import { go, goUp, likedHref, playlistHref, sharedHref, uploadsHref } from '../lib/nav.ts'
import { uploadConfigQuery } from '../lib/uploads.ts'
import Check from 'lucide-solid/icons/check'
import CopyPlus from 'lucide-solid/icons/copy-plus'
import Heart from 'lucide-solid/icons/heart'
import LinkIcon from 'lucide-solid/icons/link'
import Pencil from 'lucide-solid/icons/pencil'
import Play from 'lucide-solid/icons/play'
import Plus from 'lucide-solid/icons/plus'
import Share2 from 'lucide-solid/icons/share-2'
import Shuffle from 'lucide-solid/icons/shuffle'
import Upload from 'lucide-solid/icons/upload'
import UserPlus from 'lucide-solid/icons/user-plus'
import Trash from 'lucide-solid/icons/trash'
import X from 'lucide-solid/icons/x'
import { For, type JSX, Show } from 'solid-js'
import { Mosaic } from '../components/Artwork.tsx'
import { type MenuItem, openMenu } from '../components/Menu.tsx'
import { longPress } from '../lib/gestures.ts'
import { ErrorNote, PageTitle } from '../components/Shelf.tsx'
import { TrackList, TrackListSkeleton } from '../components/TrackRow.tsx'
import { api, ApiError, unwrap } from '../lib/api.ts'
import { RecentPlays } from '../components/RecentPlays.tsx'
import { fmtTotal } from '../lib/format.ts'
import { recentPlaysQuery } from '../lib/history.ts'
import { createPlaylist, deletePlaylist, moveInPlaylist, playlists, playlistsQuery, removeFromPlaylist, renamePlaylist } from '../lib/library.ts'
import { createQ } from '../lib/query.ts'
import { playPlaylist, playShared, playTracks } from '../lib/queue.ts'
import { askShareLink, copyShared, followed, setFollow, sharePlaylist, unsharePlaylist } from '../lib/share.ts'
import { UpButton } from '../components/UpButton.tsx'
import { SavedSection, SaveToggle } from '../components/Offline.tsx'
import { offline } from '../lib/net.ts'
import { setSaveLikes, setSavePlaylist } from '../lib/offline/actions.ts'
import { likesPinned, lite, listSnap, playlistPinned } from '../lib/offline/store.ts'
import { tr } from '../lib/i18n.ts'

/** 플레이리스트 메뉴 (보관함·홈 타일을 길게 누르거나 우클릭) */
export function playlistMenu(pl: { id: number; name: string; count?: number; shareToken?: string | null }): MenuItem[] {
  return [
    { label: tr('play.play'), icon: Play, run: () => void playPlaylist(pl.id) },
    { label: tr('play.shufflePlay'), icon: Shuffle, run: () => void playPlaylist(pl.id, { shuffle: true }) },
    ...shareItems({ ...pl, shareToken: pl.shareToken ?? null }),
    { label: tr('common.rename'), icon: Pencil, run: () => void renamePlaylist(pl) },
    { label: tr('common.delete'), icon: Trash, danger: true, run: () => void deletePlaylist(pl) },
  ]
}

/** 공유 메뉴: 링크 보내기(없으면 만들기) · 공유 중이면 끊기 */
function shareItems(pl: { id: number; name: string; shareToken: string | null }): MenuItem[] {
  return [
    { label: tr(pl.shareToken ? 'share.sendLink' : 'share.share'), icon: Share2, run: () => void sharePlaylist(pl) },
    ...(pl.shareToken ? [{ label: tr('share.stop'), icon: X, danger: true, run: () => void unsharePlaylist(pl) }] : []),
  ]
}

/** 공유받은(팔로우한) 플레이리스트 메뉴 */
function followedMenu(pl: { name: string; shareToken: string }): MenuItem[] {
  return [
    { label: tr('play.play'), icon: Play, run: () => void playShared(pl.shareToken) },
    { label: tr('play.shufflePlay'), icon: Shuffle, run: () => void playShared(pl.shareToken, { shuffle: true }) },
    { label: tr('share.copy'), icon: CopyPlus, run: () => void copyShared(pl.shareToken) },
    { label: tr('share.unfollow'), icon: X, danger: true, run: () => void setFollow(pl.shareToken, false) },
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
          <div class="flex shrink-0 items-center gap-2">
            {/* 메신저에서 받은 링크는 휴대폰에선 앱이 아니라 브라우저로 열린다: 붙여 넣어 앱에서 연다 */}
            <button
              class="grid size-9 place-items-center rounded-full bg-white/[0.08] hover:bg-white/[0.12]"
              onClick={async () => {
                const to = await askShareLink()
                if (to) go(to)
              }}
              aria-label={tr('share.openTitle')}
              title={tr('share.openTitle')}
            >
              <LinkIcon class="size-4" />
            </button>
            <button
              class="flex items-center gap-1.5 rounded-full bg-white/[0.08] px-4 py-2 text-sm font-medium hover:bg-white/[0.12]"
              onClick={() => void createPlaylist()}
            >
              <Plus class="size-4" /> {tr('playlist.new')}
            </button>
          </div>
        }
      >
        {tr('nav.library')}
      </PageTitle>
      <div class="grid grid-cols-2 gap-x-4 gap-y-6 px-4 sm:grid-cols-3 md:px-8 lg:grid-cols-4 xl:grid-cols-5">
        <RouteLink href={likedHref} class="group">
          <div class="grid aspect-square place-items-center rounded-xl bg-gradient-to-br from-violet-500 via-indigo-500 to-sky-400 shadow-lg shadow-black/30">
            <Heart class="size-12 text-white drop-shadow" fill="currentColor" />
          </div>
          <div class="mt-2 text-sm font-semibold">{tr('nav.liked')}</div>
        </RouteLink>
        {/* 직접 올린 음원 (서버에 ffmpeg가 있을 때만) */}
        <Show when={uploadConfigQuery.data?.enabled}>
          <RouteLink href={uploadsHref} class="group" data-testid="uploads-tile">
            <div class="grid aspect-square place-items-center rounded-xl bg-gradient-to-br from-emerald-500 via-teal-500 to-cyan-400 shadow-lg shadow-black/30">
              <Upload class="size-12 text-white drop-shadow" />
            </div>
            <div class="mt-2 text-sm font-semibold">{tr('nav.uploads')}</div>
          </RouteLink>
        </Show>
        <For each={playlists()}>
          {(pl) => (
            <RouteLink href={playlistHref(pl.id)} class="group" {...withMenu(() => playlistMenu(pl), () => pl.name)}>
              <div class="relative">
                <Mosaic urls={pl.artwork} class="aspect-square w-full shadow-lg shadow-black/30" rounded="rounded-xl" />
                {/* 마우스를 올렸을 때만 보이고 눌린다 (휴대폰에선 안 보이는 버튼이 눌려 재생되지 않게. 길게 누르면 메뉴에 재생이 있다) */}
                <button
                  class="pointer-events-none absolute right-2 bottom-2 grid size-11 translate-y-1 place-items-center rounded-full bg-fg text-bg opacity-0 shadow-xl transition-all group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:translate-y-0 focus-visible:opacity-100"
                  onClick={(e) => (e.preventDefault(), e.stopPropagation(), void playPlaylist(pl.id))}
                  aria-label={tr('play.itemAria', pl.name)}
                >
                  <Play class="size-4 translate-x-px" fill="currentColor" />
                </button>
              </div>
              <div class="mt-2 flex items-center gap-1 text-sm font-semibold">
                <span class="truncate">{pl.name}</span>
                <Show when={pl.shareToken}>
                  <Share2 class="size-3 shrink-0 text-faint" aria-label={tr('share.sharing')} />
                </Show>
              </div>
              <div class="text-[13px] text-dim">{tr('count.songs', pl.count)}</div>
            </RouteLink>
          )}
        </For>
      </div>
      {/* 공유받은 플레이리스트: 만든 사람이 곡을 바꾸면 같이 바뀐다 */}
      <Show when={followed().length}>
        <h2 class="mt-10 mb-3 px-4 text-lg font-bold md:px-8">{tr('share.followedTitle')}</h2>
        <div class="grid grid-cols-2 gap-x-4 gap-y-6 px-4 sm:grid-cols-3 md:px-8 lg:grid-cols-4 xl:grid-cols-5">
          <For each={followed()}>
            {(pl) => (
              <RouteLink href={sharedHref(pl.shareToken)} class="group" {...withMenu(() => followedMenu(pl), () => pl.name)}>
                <Mosaic urls={pl.artwork} class="aspect-square w-full shadow-lg shadow-black/30" rounded="rounded-xl" />
                <div class="mt-2 truncate text-sm font-semibold">{pl.name}</div>
                <div class="truncate text-[13px] text-dim">{tr('share.byOwner', pl.owner)}</div>
              </RouteLink>
            )}
          </For>
        </div>
      </Show>
      {/* 오프라인이면 기다려도 오지 않는다: 이 기기에 저장한 플레이리스트만 위에 보인다 */}
      <Show when={playlistsQuery.isPending && !offline()}>
        <p class="px-8 pt-6 text-sm text-faint">{tr('common.loading')}</p>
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
            aria-label={tr('play.play')}
          >
            <Play class="size-6 translate-x-px" fill="currentColor" />
          </button>
          <button
            class="grid size-11 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg disabled:opacity-40"
            onClick={() => p.onShuffle()}
            disabled={p.disabled}
            aria-label={tr('play.shufflePlay')}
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
    return s && { id: id(), name: s.name, count: s.items.length, artwork: s.artwork ?? [], tracks: s.items, shareToken: null as string | null }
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
                <p class="pt-4 text-dim">{tr('playlist.offlineNotSaved')}</p>
              </Show>
            </div>
          }
        >
          <CollectionHeader
            cover={<Mosaic urls={pl()!.artwork} class="aspect-square w-full" rounded="rounded-xl" />}
            kind={tr('nav.playlist')}
            title={pl()!.name}
            sub={`${tr('count.songs', pl()!.count)}${pl()!.count ? ` · ${fmtTotal(total())}` : ''}`}
            disabled={!pl()!.count}
            onPlay={() => void playPlaylist(id())}
            onShuffle={() => void playPlaylist(id(), { shuffle: true })}
            extra={
              <>
                <button
                  class={`grid size-11 place-items-center rounded-full hover:bg-white/10 ${pl()!.shareToken ? 'text-accent' : 'text-dim hover:text-fg'}`}
                  onClick={(e) =>
                    pl()!.shareToken
                      ? openMenu(e.currentTarget, shareItems({ id: id(), name: pl()!.name, shareToken: pl()!.shareToken }), pl()!.name)
                      : void sharePlaylist({ id: id(), name: pl()!.name, shareToken: null })
                  }
                  aria-label={tr(pl()!.shareToken ? 'share.sharing' : 'share.share')}
                  title={tr(pl()!.shareToken ? 'share.sharing' : 'share.share')}
                >
                  <Share2 class="size-[18px]" />
                </button>
                <SaveToggle
                  on={playlistPinned(id())}
                  items={pl()!.tracks}
                  onChange={(on) => setSavePlaylist(pl()!, on, pl()!.tracks.map((t) => lite({ ...t, trackId: t.trackId ?? null })))}
                />
                <button class="grid size-11 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg" onClick={() => void renamePlaylist(pl()!)} aria-label={tr('common.rename')}>
                  <Pencil class="size-[18px]" />
                </button>
                <button
                  class="grid size-11 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-danger"
                  onClick={async () => {
                    if (await deletePlaylist(pl()!)) goUp()
                  }}
                  aria-label={tr('common.delete')}
                >
                  <Trash class="size-[18px]" />
                </button>
              </>
            }
          />
          <div class="px-2 md:px-6">
            <Show when={pl()!.tracks.length} fallback={<p class="px-4 pt-6 text-dim">{tr('playlist.empty')}</p>}>
              <TrackList
                tracks={pl()!.tracks}
                ranked
                flip
                onPlay={(i) => void playPlaylist(id(), { startAt: i })}
                menu={(t, i) => [{ label: tr('playlist.removeFrom'), icon: X, danger: true, run: () => void removeFromPlaylist(id(), i, t) }]}
                onReorder={(from, to) => moveInPlaylist(id(), from, to)}
              />
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  )
}

/** 링크로 연 플레이리스트 (/library/shared/토큰): 남의 것이면 듣기·팔로우·내 것으로 복사 */
export function SharedPlaylistPage(p: { token: string }) {
  const q = createQ(() => ({
    queryKey: ['shared', p.token],
    queryFn: () => unwrap(api.shared({ token: p.token }).get()),
    retry: (n: number, e: Error) => !(e instanceof ApiError && e.status === 404) && n < 2,
  }))
  const pl = () => q.data
  const total = () => (pl()?.tracks ?? []).reduce((s, t) => s + (t.durationMs ?? 0) / 1000, 0)
  const gone = () => q.error instanceof ApiError && q.error.status === 404
  return (
    <div class="pb-10">
      <Show
        when={!q.isError}
        fallback={
          <div class="px-4 pt-10 md:px-8">
            <UpButton />
            <Show when={gone()} fallback={<ErrorNote error={q.error} />}>
              <h1 class="pt-4 text-xl font-bold">{tr('share.goneTitle')}</h1>
              <p class="mt-2 text-dim">{tr('share.goneBody')}</p>
            </Show>
          </div>
        }
      >
        <Show when={pl()} fallback={<div class="px-4 pt-10 md:px-8"><TrackListSkeleton /></div>}>
          <CollectionHeader
            cover={<Mosaic urls={pl()!.artwork} class="aspect-square w-full" rounded="rounded-xl" />}
            kind={pl()!.mine ? tr('nav.playlist') : tr('share.byOwner', pl()!.owner)}
            title={pl()!.name}
            sub={`${tr('count.songs', pl()!.count)}${pl()!.count ? ` · ${fmtTotal(total())}` : ''}`}
            disabled={!pl()!.count}
            onPlay={() => void playShared(p.token)}
            onShuffle={() => void playShared(p.token, { shuffle: true })}
            extra={
              <Show
                when={!pl()!.mine}
                fallback={
                  <RouteLink href={playlistHref(pl()!.id)} class="rounded-full bg-white/[0.08] px-4 py-2 text-sm font-medium hover:bg-white/[0.12]">
                    {tr('share.openMine')}
                  </RouteLink>
                }
              >
                <button
                  class={`flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-medium ${pl()!.following ? 'bg-white/[0.08] text-fg hover:bg-white/[0.12]' : 'bg-fg text-bg hover:opacity-90'}`}
                  onClick={() => void setFollow(p.token, !pl()!.following)}
                  aria-pressed={pl()!.following}
                >
                  <Show when={pl()!.following} fallback={<UserPlus class="size-4" />}>
                    <Check class="size-4" />
                  </Show>
                  {tr(pl()!.following ? 'share.following' : 'share.follow')}
                </button>
                <button
                  class="grid size-11 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg"
                  onClick={async () => {
                    const copy = await copyShared(p.token)
                    if (copy) go(playlistHref(copy.id))
                  }}
                  aria-label={tr('share.copy')}
                  title={tr('share.copy')}
                >
                  <CopyPlus class="size-[18px]" />
                </button>
              </Show>
            }
          />
          <div class="px-2 md:px-6">
            <Show when={pl()!.tracks.length} fallback={<p class="px-4 pt-6 text-dim">{tr('playlist.empty')}</p>}>
              <TrackList tracks={pl()!.tracks} ranked flip onPlay={(i) => void playShared(p.token, { startAt: i })} />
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
        kind={tr('liked.kind')}
        title={tr('nav.liked')}
        sub={tr('count.songs', tracks().length)}
        disabled={!tracks().length}
        onPlay={() => void playTracks(tracks().map((t) => t.itunesId))}
        onShuffle={() => void playTracks(tracks().map((t) => t.itunesId), undefined, { shuffle: true })}
        extra={<SaveToggle on={likesPinned()} items={tracks()} onChange={setSaveLikes} />}
      />
      <div class="px-2 md:px-6">
        <Show when={!q.isPending || saved()} fallback={offline() ? <p class="px-4 pt-6 text-dim">{tr('liked.offlineNotSaved')}</p> : <TrackListSkeleton />}>
          <Show when={tracks().length} fallback={<p class="px-4 pt-6 text-dim">{tr('liked.empty')}</p>}>
            <TrackList tracks={tracks()} ranked flip onPlay={(i) => void playTracks(tracks().map((t) => t.itunesId), i)} />
          </Show>
        </Show>
      </div>
    </div>
  )
}

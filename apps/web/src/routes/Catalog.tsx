/** 아티스트 · 앨범 화면 (iTunes 카탈로그). 곡 메뉴의 '아티스트로 가기'·'앨범 보기', 재생 화면의 아티스트 이름에서 연다 */
import { useRouterState } from '@tanstack/solid-router'
import { RouteLink } from '../components/RouteLink.tsx'
import { catalogHref } from '../lib/nav.ts'
import { createEffect, createSignal, For, on, Show } from 'solid-js'
import { Artwork } from '../components/Artwork.tsx'
import { ErrorNote } from '../components/Shelf.tsx'
import { TrackList, TrackListSkeleton } from '../components/TrackRow.tsx'
import { api, unwrap } from '../lib/api.ts'
import { fmtTotal } from '../lib/format.ts'
import { createQ } from '../lib/query.ts'
import { playTracks } from '../lib/queue.ts'
import { keepFlag, recallFlag } from '../lib/tabs.ts'
import { CollectionHeader } from './Library.tsx'

/** 발매 연도. API 클라이언트(Eden)가 날짜 문자열을 Date로 바꿔 주므로 둘 다 받는다 */
const year = (d: unknown) => (d instanceof Date ? String(d.getFullYear()) : typeof d === 'string' ? d.slice(0, 4) : '')
/** 카탈로그는 자주 안 바뀐다 */
const STALE = 10 * 60_000

export function ArtistPage(p: { id: number }) {
  const id = () => p.id
  // 지금 주소: 아티스트·앨범 링크를 이 화면 아래에 붙인다 (뒤로 = 이 화면)
  const here = useRouterState({ select: (s) => s.location.pathname })
  const q = createQ(() => ({ queryKey: ['artist', id()], queryFn: () => unwrap(api.artists({ artistId: id() }).get()), staleTime: STALE }))
  const a = () => q.data
  // 인기곡 펼침: 앨범에 들어갔다 뒤로 오면 그대로 (접혀 버리면 되살린 스크롤 자리가 없어진다. lib/tabs.ts)
  const [all, setAll] = createSignal(recallFlag('artist.all'))
  const toggleAll = () => {
    setAll(!all())
    keepFlag('artist.all', all())
  }
  // 같은 화면에서 다른 아티스트로 바뀌면 그 아티스트 기준으로 다시
  createEffect(on(id, () => setAll(recallFlag('artist.all')), { defer: true }))
  const ids = () => (a()?.songs ?? []).map((t) => t.itunesId)
  const shown = () => (all() ? a()!.songs : a()!.songs.slice(0, 10))

  return (
    <div class="pb-10">
      <Show when={!q.isError} fallback={<div class="pt-8"><ErrorNote error={q.error} /></div>}>
        <Show when={a()} fallback={<div class="px-4 pt-10 md:px-8"><TrackListSkeleton /></div>}>
          <CollectionHeader
            cover={<Artwork url={a()!.albums[0]?.artworkUrl ?? a()!.songs[0]?.artworkUrl} size={600} class="aspect-square w-full" rounded="rounded-full" />}
            kind="아티스트"
            title={a()!.name}
            sub={`인기곡 ${a()!.songs.length}곡${a()!.albums.length ? ` · 앨범 ${a()!.albums.length}장` : ''}`}
            disabled={!a()!.songs.length}
            onPlay={() => void playTracks(ids())}
            onShuffle={() => void playTracks(ids(), undefined, { shuffle: true })}
          />
          <section class="px-2 md:px-6">
            <h2 class="px-2 pt-2 pb-1 text-xl font-bold tracking-tight">인기곡</h2>
            <TrackList tracks={shown()} ranked onPlay={(i) => void playTracks(ids(), i)} />
            <Show when={a()!.songs.length > 10}>
              <button class="mt-2 ml-2 rounded-full px-3 py-1.5 text-sm text-dim hover:bg-white/[0.06] hover:text-fg" onClick={toggleAll} aria-expanded={all()}>
                {all() ? '접기' : `${a()!.songs.length}곡 모두 보기`}
              </button>
            </Show>
          </section>
          <Show when={a()!.albums.length}>
            <section class="mt-8 px-4 md:px-8">
              <h2 class="pb-3 text-xl font-bold tracking-tight">앨범</h2>
              <div class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-4 gap-y-6">
                <For each={a()!.albums}>
                  {(al) => (
                    <RouteLink href={catalogHref('album', al.collectionId, here())} class="group block min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
                      <Artwork url={al.artworkUrl} size={400} class="aspect-square w-full shadow-lg shadow-black/30 transition-transform group-hover:scale-[1.02]" rounded="rounded-xl" />
                      <div class="mt-2 truncate text-sm font-medium">{al.title}</div>
                      <div class="truncate text-[13px] text-dim">
                        {[year(al.releaseDate), al.trackCount ? `${al.trackCount}곡` : ''].filter(Boolean).join(' · ')}
                      </div>
                    </RouteLink>
                  )}
                </For>
              </div>
            </section>
          </Show>
        </Show>
      </Show>
    </div>
  )
}

export function AlbumPage(p: { id: number }) {
  const id = () => p.id
  // 지금 주소: 아티스트·앨범 링크를 이 화면 아래에 붙인다 (뒤로 = 이 화면)
  const here = useRouterState({ select: (s) => s.location.pathname })
  const q = createQ(() => ({ queryKey: ['album', id()], queryFn: () => unwrap(api.albums({ collectionId: id() }).get()), staleTime: STALE }))
  const al = () => q.data
  const ids = () => (al()?.tracks ?? []).map((t) => t.itunesId)
  const total = () => (al()?.tracks ?? []).reduce((s, t) => s + (t.durationMs ?? 0) / 1000, 0)

  return (
    <div class="pb-10">
      <Show when={!q.isError} fallback={<div class="pt-8"><ErrorNote error={q.error} /></div>}>
        <Show when={al()} fallback={<div class="px-4 pt-10 md:px-8"><TrackListSkeleton /></div>}>
          <CollectionHeader
            cover={<Artwork url={al()!.artworkUrl} size={600} class="aspect-square w-full" rounded="rounded-xl" />}
            kind="앨범"
            title={al()!.title}
            sub={
              <>
                <Show when={al()!.artistId} fallback={al()!.artist}>
                  <RouteLink href={catalogHref('artist', al()!.artistId!, here())} class="font-medium text-fg hover:underline">
                    {al()!.artist}
                  </RouteLink>
                </Show>
                {[year(al()!.releaseDate), `${al()!.tracks.length}곡`, al()!.tracks.length ? fmtTotal(total()) : ''].filter(Boolean).map((x) => ` · ${x}`).join('')}
              </>
            }
            disabled={!al()!.tracks.length}
            onPlay={() => void playTracks(ids())}
            onShuffle={() => void playTracks(ids(), undefined, { shuffle: true })}
          />
          <div class="px-2 md:px-6">
            <TrackList tracks={al()!.tracks} ranked onPlay={(i) => void playTracks(ids(), i)} />
          </div>
        </Show>
      </Show>
    </div>
  )
}

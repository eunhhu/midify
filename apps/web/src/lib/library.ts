/** 내 정보 · 좋아요 · 플레이리스트: 앱 어디서나 쓰는 전역 데이터 + 바꾸는 동작 */
import type { PlaylistInfo, UserSettings } from '@midify/server'
import { createMemo, createRoot } from 'solid-js'
import { api, unwrap } from './api.ts'
import { offline } from './net.ts'
import { likesPinned, offlineData, playlistPinned } from './offline/store.ts'
import { kick } from './offline/sync.ts'
import { observeGlobal, queryClient } from './query.ts'
import { askConfirm, askText, toast, toastError, undoable } from './ui.ts'
import { tr } from './i18n.ts'

export const meQuery = observeGlobal({ queryKey: ['me'], queryFn: () => unwrap(api.me.get()), staleTime: 5 * 60_000 })
export const me = () => meQuery.data

const likeIds = observeGlobal({ queryKey: ['likes', 'ids'], queryFn: () => unwrap(api.likes.ids.get()), staleTime: 60_000 })
// 오프라인으로 켜서 아직 못 받았으면 이 기기에 저장해 둔 좋아요 사본으로 (하트가 비어 보이지 않게)
const likedSet = createRoot(() => createMemo(() => new Set(likeIds.data ?? (offline() ? (offlineData.lists.likes?.items.map((t) => t.itunesId) ?? []) : []))))
export const isLiked = (itunesId: number) => likedSet().has(itunesId)

export const playlistsQuery = observeGlobal<PlaylistInfo[]>({
  queryKey: ['playlists'],
  queryFn: () => unwrap(api.playlists.get()),
  staleTime: 60_000,
})
/** 내 플레이리스트. 오프라인으로 켜서 아직 못 받았으면 이 기기에 저장해 둔 플레이리스트만 (사본으로) */
export const playlists = (): PlaylistInfo[] =>
  playlistsQuery.data ??
  (offline()
    ? offlineData.playlists.flatMap((id) => {
        const s = offlineData.lists[`p${id}`]
        return s ? [{ id, name: s.name, count: s.items.length, artwork: s.artwork ?? [], updatedAt: new Date(s.at).toISOString(), shareToken: null }] : []
      })
    : [])

const refreshLibrary = (playlistId?: number) => {
  // 이 기기에 저장하는 플레이리스트면 바뀐 곡을 따라 받는다
  if (playlistId !== undefined && playlistPinned(playlistId)) kick({ lists: true })
  void queryClient.invalidateQueries({ queryKey: ['playlists'] })
  void queryClient.invalidateQueries({ queryKey: ['home'] })
  if (playlistId !== undefined) void queryClient.invalidateQueries({ queryKey: ['playlist', playlistId] })
}

// ---------------------------------------------------------------- 좋아요

/** tell: 하트가 안 보이는 자리(곡 메뉴)에서 눌렀으면 됐다고 알린다. 하트 버튼은 하트가 바뀌는 게 곧 답이다 */
export async function toggleLike(itunesId: number, opts: { tell?: boolean } = {}) {
  const liked = isLiked(itunesId)
  const show = (on: boolean) =>
    queryClient.setQueryData<number[]>(['likes', 'ids'], (ids = []) => (on ? [...ids.filter((i) => i !== itunesId), itunesId] : ids.filter((i) => i !== itunesId)))
  // 낙관적 반영: 하트가 바로 바뀐다
  show(!liked)
  try {
    const r = liked ? await unwrap(api.likes({ itunesId }).delete()) : await unwrap(api.likes({ itunesId }).put())
    if (!r.ok) throw new Error(tr('track.notFound'))
    void queryClient.invalidateQueries({ queryKey: ['liked'] })
    if (likesPinned()) kick({ lists: true }) // 좋아요한 곡을 저장 중이면 따라 받기·지우기
    if (opts.tell) toast(tr(liked ? 'track.unliked' : 'track.liked'))
  } catch (e) {
    show(liked)
    toastError(e, tr(liked ? 'track.unlikeFailed' : 'track.likeFailed'))
  } finally {
    void queryClient.invalidateQueries({ queryKey: ['likes', 'ids'] })
  }
}

// ---------------------------------------------------------------- 플레이리스트

export async function createPlaylist(opts: { itunesIds?: number[]; fromQueue?: boolean } = {}): Promise<PlaylistInfo | null> {
  const name = await askText({ title: tr('playlist.new'), placeholder: tr('common.name'), confirm: tr('playlist.create') })
  if (!name?.trim()) return null
  try {
    const pl = await unwrap(api.playlists.post({ name: name.trim(), ...opts }))
    refreshLibrary()
    toast(tr('playlist.created', pl.name, pl.count))
    return pl
  } catch (e) {
    toastError(e, tr('playlist.createFailed'))
    return null
  }
}

export async function addToPlaylist(pl: Pick<PlaylistInfo, 'id' | 'name'>, itunesIds: number[]) {
  try {
    const r = await unwrap(api.playlists({ id: pl.id }).tracks.post({ itunesIds }))
    refreshLibrary(pl.id)
    toast(r.added ? tr('playlist.added', pl.name) : tr('playlist.already', pl.name))
  } catch (e) {
    toastError(e, tr('playlist.addFailed'))
  }
}

export async function renamePlaylist(pl: Pick<PlaylistInfo, 'id' | 'name'>) {
  const name = await askText({ title: tr('common.rename'), initial: pl.name, confirm: tr('common.save') })
  if (!name?.trim() || name.trim() === pl.name) return
  try {
    await unwrap(api.playlists({ id: pl.id }).patch({ name: name.trim() }))
    refreshLibrary(pl.id)
    toast(tr('common.renamed', name.trim()))
  } catch (e) {
    toastError(e, tr('common.renameFailed'))
  }
}

export async function deletePlaylist(pl: Pick<PlaylistInfo, 'id' | 'name'>): Promise<boolean> {
  const { name } = pl // 지우고 나면 화면의 목록에서 빠진다
  const ok = await askConfirm({ title: tr('playlist.deleteTitle', name), body: tr('playlist.deleteBody'), confirm: tr('common.delete'), danger: true })
  if (!ok) return false
  try {
    await unwrap(api.playlists({ id: pl.id }).delete())
    refreshLibrary(pl.id)
    toast(tr('playlist.deleted', name))
    return true
  } catch (e) {
    toastError(e, tr('playlist.deleteFailed'))
    return false
  }
}

export async function removeFromPlaylist(playlistId: number, index: number, track?: { itunesId: number; title: string }) {
  // 값으로 복사해 둔다: 목록 항목은 자리 기준 객체라, 빼고 나면 그 자리에 다음 곡이 들어와 있다
  const gone = track && { itunesId: track.itunesId, title: track.title }
  try {
    await unwrap(api.playlists({ id: playlistId }).tracks({ index }).delete())
    refreshLibrary(playlistId)
    if (gone) {
      undoable(tr('playlist.removed', gone.title), async () => {
        await unwrap(api.playlists({ id: playlistId }).tracks.post({ itunesIds: [gone.itunesId], at: index }))
        refreshLibrary(playlistId)
      })
    } else toast(tr('playlist.removedOne'))
  } catch (e) {
    toastError(e, tr('playlist.removeFailed'))
  }
}

/** 끌어서 순서 바꾸기: 화면은 바로 옮기고(낙관적) 서버에 저장 */
export async function moveInPlaylist(playlistId: number, from: number, to: number) {
  const key = ['playlist', playlistId]
  const prev = queryClient.getQueryData<{ tracks: unknown[]; trackIds: number[] }>(key)
  if (prev) {
    const move = <T,>(a: T[]) => {
      const b = [...a]
      const [x] = b.splice(from, 1)
      b.splice(to, 0, x!)
      return b
    }
    queryClient.setQueryData(key, { ...prev, tracks: move(prev.tracks), trackIds: move(prev.trackIds) })
  }
  try {
    await unwrap(api.playlists({ id: playlistId }).move.post({ from, to }))
  } catch (e) {
    toastError(e, tr('common.moveFailed'))
  } finally {
    refreshLibrary(playlistId)
  }
}

// ---------------------------------------------------------------- 내 설정

/** 반복 모드: 화면·엔진에 바로 반영하고(낙관적) 서버에 저장 (기기 간 공유) */
export async function setRepeat(mode: UserSettings['repeat']) {
  queryClient.setQueryData(['me'], (old: { settings: UserSettings } | undefined) => old && { ...old, settings: { ...old.settings, repeat: mode } })
  if (await updateMe({ settings: { repeat: mode } })) toast(tr(mode === 'off' ? 'play.repeatOffToast' : `play.repeat.${mode}`))
}

/** 자동 재생 (끄면 큐·플레이리스트만 재생하고 멈춘다) */
export async function setAutoplay(on: boolean) {
  queryClient.setQueryData(['me'], (old: { settings: UserSettings } | undefined) => old && { ...old, settings: { ...old.settings, autoplay: on } })
  if (await updateMe({ settings: { autoplay: on } })) toast(tr(on ? 'queue.autoplayOn' : 'queue.autoplayOff'))
}

/**
 * 유튜브 소스 사용: 검색에 YouTube 영상도 곡으로 섞는다 (서버가 이 설정을 보고 검색 결과를 만든다: library/search.ts).
 * 낙관적으로 먼저 바꾸지 않는다: 검색 캐시 키가 이 값이라, 저장되기 전에 다시 검색하면 예전 결과가 새 키로 남는다
 */
export async function setYoutubeSource(on: boolean) {
  await updateMe({ settings: { youtube: on } })
}

/** 저장됐으면 true. 실패는 여기서 알린다 */
export async function updateMe(patch: { name?: string; settings?: Partial<UserSettings> }): Promise<boolean> {
  try {
    const next = await unwrap(api.me.patch(patch as never))
    queryClient.setQueryData(['me'], (old: object | undefined) => ({ ...old, ...next }))
    void queryClient.invalidateQueries({ queryKey: ['home'] })
    return true
  } catch (e) {
    toastError(e, tr('set.saveFailed'))
    return false
  }
}

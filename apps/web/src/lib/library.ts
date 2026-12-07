/** 내 정보 · 좋아요 · 플레이리스트: 앱 어디서나 쓰는 전역 데이터 + 바꾸는 동작 */
import type { PlaylistInfo, UserSettings } from '@midify/server'
import { createMemo, createRoot } from 'solid-js'
import { api, unwrap } from './api.ts'
import { offline } from './net.ts'
import { likesPinned, offlineData, playlistPinned } from './offline/store.ts'
import { kick } from './offline/sync.ts'
import { observeGlobal, queryClient } from './query.ts'
import { askConfirm, askText, toast, toastError, undoable } from './ui.ts'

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
        return s ? [{ id, name: s.name, count: s.items.length, artwork: s.artwork ?? [], updatedAt: new Date(s.at).toISOString() }] : []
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

export async function toggleLike(itunesId: number) {
  const liked = isLiked(itunesId)
  // 낙관적 반영: 하트가 바로 바뀐다
  queryClient.setQueryData<number[]>(['likes', 'ids'], (ids = []) => (liked ? ids.filter((i) => i !== itunesId) : [...ids, itunesId]))
  try {
    const r = liked ? await unwrap(api.likes({ itunesId }).delete()) : await unwrap(api.likes({ itunesId }).put())
    if (!r.ok) throw new Error('곡 정보를 찾지 못했어요')
    void queryClient.invalidateQueries({ queryKey: ['liked'] })
    if (likesPinned()) kick({ lists: true }) // 좋아요한 곡을 저장 중이면 따라 받기·지우기
  } catch (e) {
    toastError(e)
  } finally {
    void queryClient.invalidateQueries({ queryKey: ['likes', 'ids'] })
  }
}

// ---------------------------------------------------------------- 플레이리스트

export async function createPlaylist(opts: { itunesIds?: number[]; fromQueue?: boolean } = {}): Promise<PlaylistInfo | null> {
  const name = await askText({ title: '새 플레이리스트', placeholder: '이름', confirm: '만들기' })
  if (!name?.trim()) return null
  try {
    const pl = await unwrap(api.playlists.post({ name: name.trim(), ...opts }))
    refreshLibrary()
    toast(`'${pl.name}' 만들었어요${pl.count ? ` · ${pl.count}곡` : ''}`)
    return pl
  } catch (e) {
    toastError(e)
    return null
  }
}

export async function addToPlaylist(pl: Pick<PlaylistInfo, 'id' | 'name'>, itunesIds: number[]) {
  try {
    const r = await unwrap(api.playlists({ id: pl.id }).tracks.post({ itunesIds }))
    refreshLibrary(pl.id)
    toast(r.added ? `'${pl.name}'에 추가했어요` : `이미 '${pl.name}'에 있어요`)
  } catch (e) {
    toastError(e)
  }
}

export async function renamePlaylist(pl: Pick<PlaylistInfo, 'id' | 'name'>) {
  const name = await askText({ title: '이름 바꾸기', initial: pl.name, confirm: '저장' })
  if (!name?.trim() || name.trim() === pl.name) return
  try {
    await unwrap(api.playlists({ id: pl.id }).patch({ name: name.trim() }))
    refreshLibrary(pl.id)
  } catch (e) {
    toastError(e)
  }
}

export async function deletePlaylist(pl: Pick<PlaylistInfo, 'id' | 'name'>): Promise<boolean> {
  const ok = await askConfirm({ title: `'${pl.name}' 삭제`, body: '플레이리스트만 지워지고 곡은 그대로 남아요.', confirm: '삭제', danger: true })
  if (!ok) return false
  try {
    await unwrap(api.playlists({ id: pl.id }).delete())
    refreshLibrary(pl.id)
    return true
  } catch (e) {
    toastError(e)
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
      undoable(`플레이리스트에서 뺌: ${gone.title}`, async () => {
        try {
          await unwrap(api.playlists({ id: playlistId }).tracks.post({ itunesIds: [gone.itunesId], at: index }))
          refreshLibrary(playlistId)
        } catch (e) {
          toastError(e)
        }
      })
    }
  } catch (e) {
    toastError(e)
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
    toastError(e)
  } finally {
    refreshLibrary(playlistId)
  }
}

// ---------------------------------------------------------------- 내 설정

/** 반복 모드: 화면·엔진에 바로 반영하고(낙관적) 서버에 저장 (기기 간 공유) */
export async function setRepeat(mode: UserSettings['repeat']) {
  queryClient.setQueryData(['me'], (old: { settings: UserSettings } | undefined) => old && { ...old, settings: { ...old.settings, repeat: mode } })
  toast(mode === 'one' ? '한 곡 반복' : mode === 'all' ? '전체 반복' : '반복 끔')
  await updateMe({ settings: { repeat: mode } })
}

/** 자동 재생 (끄면 큐·플레이리스트만 재생하고 멈춘다) */
export async function setAutoplay(on: boolean) {
  queryClient.setQueryData(['me'], (old: { settings: UserSettings } | undefined) => old && { ...old, settings: { ...old.settings, autoplay: on } })
  toast(on ? '자동 재생 켬: 큐가 끝나면 어울리는 곡을 이어서' : '자동 재생 끔: 큐(플레이리스트)만 재생')
  await updateMe({ settings: { autoplay: on } })
}

/**
 * 유튜브 소스 사용: 검색에 YouTube 영상도 곡으로 섞는다 (서버가 이 설정을 보고 검색 결과를 만든다: library/search.ts).
 * 낙관적으로 먼저 바꾸지 않는다: 검색 캐시 키가 이 값이라, 저장되기 전에 다시 검색하면 예전 결과가 새 키로 남는다
 */
export async function setYoutubeSource(on: boolean) {
  await updateMe({ settings: { youtube: on } })
}

export async function updateMe(patch: { name?: string; settings?: Partial<UserSettings> }) {
  try {
    const next = await unwrap(api.me.patch(patch as never))
    queryClient.setQueryData(['me'], (old: object | undefined) => ({ ...old, ...next }))
    void queryClient.invalidateQueries({ queryKey: ['home'] })
  } catch (e) {
    toastError(e)
  }
}

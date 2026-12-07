/** 오프라인 저장을 켜고 끄는 동작 (화면에서 부른다). 실제로 받는 건 sync.ts */
import { askConfirm, toast } from '../ui.ts'
import { offline } from '../net.ts'
import { clearAll, isSaved, lite, offlineData, playlistPinned, singlePinned, type TrackLite, update, wanted } from './store.ts'
import { askPersist, kick } from './sync.ts'

const started = () => {
  askPersist()
  if (offline()) toast('다시 연결되면 받아 둘게요')
}

/** 한 곡 저장 켜기/끄기 */
export function toggleSaveTrack(t: TrackLite) {
  if (singlePinned(t.itunesId)) {
    update((d) => void (d.singles = d.singles.filter((x) => x.itunesId !== t.itunesId)))
    kick()
    // 좋아요·플레이리스트로도 저장된 곡이면 남는다
    toast(wanted().has(t.itunesId) ? '한 곡 저장은 풀었어요 (목록 저장으로 남아 있어요)' : '오프라인 저장을 풀었어요')
    return
  }
  update((d) => void d.singles.push(lite(t)))
  started()
  kick()
  if (!offline()) toast(isSaved(t.itunesId) ? '이미 저장돼 있어요' : `오프라인 저장: ${t.title}`)
}

/** 좋아요한 곡 전체 저장 켜기/끄기 */
export function setSaveLikes(on: boolean) {
  update((d) => {
    d.likes = on
    if (!on) delete d.lists.likes
  })
  if (on) started()
  kick({ lists: true })
  if (!offline()) toast(on ? '좋아요한 곡을 이 기기에 저장해요. 새로 좋아요한 곡도 따라 받아요' : '좋아요한 곡 저장을 껐어요')
}

/** 플레이리스트 저장 켜기/끄기. items: 화면에 이미 있는 곡 (바로 받기 시작하게) */
export function setSavePlaylist(pl: { id: number; name: string; artwork?: string[] }, on: boolean, items?: TrackLite[]) {
  update((d) => {
    if (on) {
      if (!d.playlists.includes(pl.id)) d.playlists.push(pl.id)
      if (items) d.lists[`p${pl.id}`] = { name: pl.name, items: items.map(lite), artwork: pl.artwork, at: Date.now() }
    } else {
      d.playlists = d.playlists.filter((p) => p !== pl.id)
      delete d.lists[`p${pl.id}`]
    }
  })
  if (on) started()
  kick({ lists: true })
  if (!offline()) toast(on ? `'${pl.name}'을(를) 이 기기에 저장해요` : `'${pl.name}' 저장을 껐어요`)
}

/** 목록 안에서 받아 둔 곡 수 (반응형) */
export function savedCount(items: { itunesId: number }[]) {
  let n = 0
  for (const t of items) if (offlineData.tracks[t.itunesId]) n++
  return n
}

export { isSaved, playlistPinned }

export async function confirmClearAll() {
  const ok = await askConfirm({
    title: '이 기기에 저장한 곡을 모두 지울까요?',
    body: '좋아요·플레이리스트 저장도 꺼져요. 서버의 곡과 목록은 그대로예요.',
    confirm: '모두 지우기',
    danger: true,
  })
  if (!ok) return
  await clearAll()
  toast('저장한 곡을 모두 지웠어요')
}

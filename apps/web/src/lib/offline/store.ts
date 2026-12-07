/**
 * 오프라인 저장소: 무엇을 저장하기로 했는지(좋아요 · 플레이리스트 · 한 곡씩), 받아 둔 곡, 목록 사본.
 * - 음원: Cache Storage (`midify-audio-u{사용자}`), 곡 하나 = m4a 하나 (서버 routes/offline.ts가 HLS 조각을 이어 만든 것).
 *   iOS Safari도 되는 방식: 파일을 통째로 받아 blob(객체 URL)으로 <audio>에 넣는다 (네이티브 HLS 요청은 서비스 워커를 안 탈 수 있다)
 * - 아트: Cache Storage `midify-art` (서비스 워커가 <img> 요청을 여기서 먼저 찾는다: vite.config.ts)
 * - 나머지(작다): localStorage, 사용자마다 따로. 로그아웃하면 지운다
 * 사용자는 서버가 알려 준 내 id. 오프라인으로 켜서 아직 모를 땐 마지막으로 쓴 사람
 */
import type { TrackSummary } from '@midify/server'
import { createRoot, createMemo, createSignal } from 'solid-js'
import { createStore, produce, reconcile } from 'solid-js/store'

/** 화면에 그리는 데 필요한 곡 정보 (곡 키 = 서버 API의 itunesId 칸: iTunes 곡은 iTunes id, YouTube 곡은 -trackId) */
export interface TrackLite {
  itunesId: number
  trackId: number | null
  title: string
  artist: string
  album: string | null
  durationMs: number | null
  artworkUrl: string | null
  source?: TrackSummary['source']
}

export interface SavedTrack extends TrackLite {
  trackId: number
  /** 받은 음원 버전 (서버에서 다시 받으면 바뀐다 → 다시 받기) */
  rev: number
  bytes: number
  savedAt: number
  /** 음량 평준화용 (받을 때 서버가 준 값). 이 값이 생기기 전에 저장한 곡엔 없다 */
  loudnessDb?: number | null
}

/** 저장하기로 한 목록의 사본 (오프라인에서도 목록을 보여 주려고) */
export interface ListSnap {
  name: string
  items: TrackLite[]
  /** 플레이리스트 커버 모자이크 */
  artwork?: string[]
  at: number
}

interface Data {
  v: 1
  /** 좋아요한 곡 전체를 저장 */
  likes: boolean
  /** 저장하는 플레이리스트 id */
  playlists: number[]
  /** 한 곡씩 저장한 곡 */
  singles: TrackLite[]
  /** 받아 둔 곡 (곡 키 → ) */
  tracks: Record<string, SavedTrack>
  /** 'likes' · 'p{id}' */
  lists: Record<string, ListSnap>
  /** 받지 못한 곡 (서버에서 못 찾음 등): 곡 키 → 이유·때 */
  failed: Record<string, { message: string; at: number }>
  /** 받아 둔 곡의 음원 버전을 마지막으로 확인한 때 */
  checkedAt: number
}

const empty = (): Data => ({ v: 1, likes: false, playlists: [], singles: [], tracks: {}, lists: {}, failed: {}, checkedAt: 0 })

const LAST_USER = 'midify.offline.user'
const dataKey = (uid: number) => `midify.offline.u${uid}`
export const audioCacheName = (uid: number) => `midify-audio-u${uid}`
export const ART_CACHE = 'midify-art'
/** 캐시 안 열쇠 (실제로 요청하는 주소가 아니다) */
const audioKey = (trackId: number) => `/__offline/audio/${trackId}`

const [uid, setUid] = createSignal<number | null>(null)
export { uid }

const [data, setData] = createStore<Data>(empty())
export { data as offlineData }

let saveTimer: ReturnType<typeof setTimeout> | undefined
/** 곧 저장. 받는 동안 바뀔 때마다 미루면 끝없이 밀려 앱이 닫힐 때 잃는다: 걸린 타이머는 그대로 둔다 */
function scheduleSave() {
  if (saveTimer !== undefined) return
  saveTimer = setTimeout(saveNow, 300)
}
function saveNow() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  const u = uid()
  if (u === null) return
  try {
    localStorage.setItem(dataKey(u), JSON.stringify(data))
  } catch {
    /* 저장 공간이 꽉 참: 다음 변경 때 다시 */
  }
}
addEventListener('pagehide', saveNow)
// 폰 앱은 뒤로 간 채 꺼지면 pagehide가 안 올 수 있다
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveNow())

function load(u: number): Data {
  try {
    const raw = localStorage.getItem(dataKey(u))
    const d = raw ? (JSON.parse(raw) as Data) : null
    return d?.v === 1 ? { ...empty(), ...d } : empty()
  } catch {
    return empty()
  }
}

/** 저장소를 이 사용자 것으로. 처음 한 번은 마지막 사용자로(오프라인 시작), 서버가 내 정보를 주면 그 사람으로 */
export function useOfflineUser(u: number | null) {
  if (u === null) {
    const last = Number(localStorage.getItem(LAST_USER) ?? NaN)
    if (uid() === null && Number.isSafeInteger(last)) u = last
    else return
  }
  if (uid() === u) return
  saveNow()
  setUid(u)
  try {
    localStorage.setItem(LAST_USER, String(u))
  } catch {}
  setData(reconcile(load(u)))
}

/** 저장 정보를 고친다 (곧 디스크에) */
export function update(f: (d: Data) => void) {
  setData(produce(f))
  scheduleSave()
}

// ---------------------------------------------------------------- 조회 (반응형)

const byTrackId = createRoot(() => createMemo(() => new Map(Object.values(data.tracks).map((t) => [t.trackId, t]))))

export const isSaved = (itunesId: number) => !!data.tracks[itunesId]
export const savedByTrackId = (trackId: number) => byTrackId().get(trackId) ?? null
export const savedTracks = () => Object.values(data.tracks).sort((a, b) => b.savedAt - a.savedAt)
export const savedBytes = () => Object.values(data.tracks).reduce((n, t) => n + t.bytes, 0)
export const hasSaved = () => Object.keys(data.tracks).length > 0

export const likesPinned = () => data.likes
export const playlistPinned = (id: number) => data.playlists.includes(id)
export const singlePinned = (itunesId: number) => data.singles.some((t) => t.itunesId === itunesId)
export const listSnap = (list: 'likes' | number): ListSnap | null => data.lists[list === 'likes' ? 'likes' : `p${list}`] ?? null

/** 저장하기로 한 곡 전체 (곡 키 → 정보): 받을 목록 */
export function wanted(): Map<number, TrackLite> {
  const out = new Map<number, TrackLite>()
  for (const t of data.singles) out.set(t.itunesId, t)
  if (data.likes) for (const t of data.lists.likes?.items ?? []) out.set(t.itunesId, t)
  for (const id of data.playlists) for (const t of data.lists[`p${id}`]?.items ?? []) out.set(t.itunesId, t)
  return out
}

export const lite = (t: TrackLite): TrackLite => ({
  itunesId: t.itunesId,
  trackId: t.trackId ?? null,
  title: t.title,
  artist: t.artist,
  album: t.album ?? null,
  durationMs: t.durationMs ?? null,
  artworkUrl: t.artworkUrl ?? null,
  ...(t.source ? { source: t.source } : {}),
})

// ---------------------------------------------------------------- 음원 파일 (Cache Storage)

async function audioCache() {
  const u = uid()
  if (u === null || !('caches' in window)) return null
  return caches.open(audioCacheName(u))
}

export async function putAudio(trackId: number, blob: Blob) {
  const c = await audioCache()
  if (!c) throw new Error('이 브라우저는 오프라인 저장을 지원하지 않아요')
  await c.put(audioKey(trackId), new Response(blob, { headers: { 'content-type': 'audio/mp4', 'content-length': String(blob.size) } }))
}

export async function deleteAudio(trackId: number) {
  forgetUrl(trackId)
  await (await audioCache())?.delete(audioKey(trackId))
}

/** 재생할 때 쓰는 객체 URL. 곡마다 하나씩 만들어 두고 지금·다음·이전 곡 것만 남긴다 */
const urls = new Map<number, string>()
const loading = new Map<number, Promise<string | null>>()

function forgetUrl(trackId: number) {
  const u = urls.get(trackId)
  if (u) URL.revokeObjectURL(u)
  urls.delete(trackId)
}

/** 이미 만들어 둔 URL (곡 끝에서 기다리지 않고 바로 갈아 끼우려고) */
export const peekAudioUrl = (trackId: number) => urls.get(trackId) ?? null

export function audioUrl(trackId: number): Promise<string | null> {
  const hit = urls.get(trackId)
  if (hit) return Promise.resolve(hit)
  let p = loading.get(trackId)
  if (!p) {
    p = (async () => {
      const r = await (await audioCache())?.match(audioKey(trackId))
      if (!r) return null
      const url = URL.createObjectURL(await r.blob())
      urls.set(trackId, url)
      return url
    })()
      .catch(() => null)
      .finally(() => loading.delete(trackId))
    loading.set(trackId, p)
  }
  return p
}

/** 이 곡들 말고는 객체 URL을 놓는다 (메모리) */
export function keepAudioUrls(trackIds: number[]) {
  const keep = new Set(trackIds)
  for (const id of [...urls.keys()]) if (!keep.has(id)) forgetUrl(id)
}

// ---------------------------------------------------------------- 지우기

/** 이 기기의 내 오프라인 저장 전부 (저장 설정도) */
export async function clearAll() {
  const u = uid()
  for (const id of [...urls.keys()]) forgetUrl(id)
  setData(reconcile(empty()))
  saveNow()
  if (u !== null && 'caches' in window) await caches.delete(audioCacheName(u))
  if ('caches' in window) await caches.delete(ART_CACHE)
}

/** 로그아웃: 이 사용자의 저장을 이 기기에서 지운다 (다음 사람이 보지 못하게) */
export async function forgetUser() {
  const u = uid()
  await clearAll()
  if (u !== null) {
    try {
      localStorage.removeItem(dataKey(u))
      localStorage.removeItem(LAST_USER)
      localStorage.removeItem(`midify.plays.outbox.u${u}`)
      localStorage.removeItem(`midify.queue.u${u}`)
    } catch {}
  }
}

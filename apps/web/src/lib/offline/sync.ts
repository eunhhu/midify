/**
 * 오프라인 저장 맞추기: 저장하기로 한 곡(좋아요 · 플레이리스트 · 한 곡씩)을 받아 두고, 빠진 곡은 지운다.
 * - 목록 사본을 서버에서 새로 받는다 (좋아요를 새로 누르거나 플레이리스트에 곡을 넣으면 따라 받는다)
 * - 아직 서버에 없는 곡은 서버가 낮은 우선순위로 받게 하고(POST /api/offline/tracks), 준비되면 m4a를 받는다.
 *   한꺼번에 몇백 곡을 서버 작업 큐에 쌓지 않게 몇 곡씩만 부탁하고, 받으면 다음 묶음
 * - 받아 둔 곡도 가끔(6시간) 음원 버전(rev)을 확인해 서버가 다시 맞춘 곡이면 새로 받는다
 * 한 번에 하나만 돈다 (kick이 겹치면 끝나고 한 번 더)
 */
import type { TrackSummary } from '@midify/server'
import { createSignal } from 'solid-js'
import { api, ApiError, unwrap } from '../api.ts'
import { offline, onNetChange } from '../net.ts'
import { toast } from '../ui.ts'
import {
  ART_CACHE,
  deleteAudio,
  lite,
  offlineData,
  putAudio,
  type TrackLite,
  uid,
  update,
  wanted,
} from './store.ts'

/** 서버에 한 번에 받아 달라고 하는 곡 수 */
const BATCH = 6
/** 받지 못한 곡을 다시 해 볼 때까지 */
const FAILED_RETRY_MS = 6 * 3600_000
const REV_CHECK_MS = 6 * 3600_000
/** 서버가 받는 중일 때 다시 볼 간격 */
const POLL_MS = 4000

const [busy, setBusy] = createSignal(false)
/** 받는 중 (설정·목록 머리에 표시) */
export const syncing = busy

let running = false
let again = false
let listsAgain = false
let timer: ReturnType<typeof setTimeout> | undefined
let quotaWarned = false

/** 맞추기를 시작 (돌고 있으면 끝나고 한 번 더). lists: 목록 사본도 서버에서 새로 */
export function kick(opts: { lists?: boolean } = {}) {
  if (opts.lists) listsAgain = true
  if (running) {
    again = true
    return
  }
  clearTimeout(timer)
  void run()
}

async function run() {
  running = true
  try {
    do {
      again = false
      const lists = listsAgain
      listsAgain = false
      await step(lists)
    } while (again)
  } catch (e) {
    // 네트워크가 끊김 등: 다시 붙으면 net이 kick 한다
    if (!(e instanceof TypeError)) console.warn('[offline] sync', e)
  } finally {
    running = false
    setBusy(false)
  }
}

const later = (ms: number) => {
  clearTimeout(timer)
  timer = setTimeout(() => kick(), ms)
}

let listsAt = 0

async function refreshLists(force: boolean) {
  if (!force && Date.now() - listsAt < 60_000) return
  const d = offlineData
  if (d.likes) {
    const items = (await unwrap(api.likes.get())).map(toLite)
    update((x) => void (x.lists.likes = { name: '좋아요한 곡', items, at: Date.now() }))
  }
  for (const id of [...d.playlists]) {
    try {
      const pl = await unwrap(api.playlists({ id }).get())
      const items = pl.tracks.map(toLite)
      update((x) => void (x.lists[`p${id}`] = { name: pl.name, items, artwork: pl.artwork, at: Date.now() }))
    } catch (e) {
      // 지워진 플레이리스트: 저장도 그만
      if (e instanceof ApiError && e.status === 404)
        update((x) => {
          x.playlists = x.playlists.filter((p) => p !== id)
          delete x.lists[`p${id}`]
        })
      else throw e
    }
  }
  listsAt = Date.now()
}

const toLite = (t: TrackSummary): TrackLite => lite({ ...t, trackId: t.trackId ?? null })

async function step(forceLists: boolean) {
  if (offline() || uid() === null) return
  const d = offlineData
  const anything = d.likes || d.playlists.length > 0 || d.singles.length > 0 || Object.keys(d.tracks).length > 0
  if (!anything) return
  setBusy(true)
  await refreshLists(forceLists)

  const want = wanted()
  // 1) 저장 목록에서 빠진 곡은 지운다
  for (const t of Object.values(d.tracks)) {
    if (!want.has(t.itunesId)) {
      await deleteAudio(t.trackId)
      update((x) => void delete x.tracks[t.itunesId])
    }
  }
  for (const k of Object.keys(d.failed)) if (!want.has(Number(k))) update((x) => void delete x.failed[k])

  // 2) 받아 둔 곡의 음원 버전 확인 (가끔)
  if (Date.now() - d.checkedAt > REV_CHECK_MS && Object.keys(d.tracks).length) {
    const saved = Object.values(d.tracks)
    const stale: number[] = []
    for (let i = 0; i < saved.length; i += 500) {
      const chunk = saved.slice(i, i + 500)
      const r = await unwrap(api.offline.tracks.post({ itunesIds: chunk.map((t) => t.itunesId), ingest: false }))
      for (const s of r) {
        const mine = d.tracks[s.itunesId]
        if (mine && s.status === 'ready' && s.rev !== mine.rev) stale.push(s.itunesId)
      }
    }
    // 새 버전은 아래에서 다시 받는다 (받을 때까지는 예전 파일로)
    update((x) => {
      x.checkedAt = Date.now()
      for (const k of stale) if (x.tracks[k]) x.tracks[k]!.rev = -1
    })
  }

  // 3) 없는 곡을 몇 곡씩
  const now = Date.now()
  const missing = [...want.keys()].filter((k) => {
    const f = d.failed[k]
    const t = d.tracks[k]
    return (!t || t.rev < 0) && !(f && now - f.at < FAILED_RETRY_MS)
  })
  if (!missing.length) return

  let waiting = false
  for (let i = 0; i < missing.length; i += BATCH) {
    if (offline() || uid() === null) return
    const batch = missing.slice(i, i + BATCH)
    const states = await unwrap(api.offline.tracks.post({ itunesIds: batch }))
    let pendingHere = 0
    for (const s of states) {
      if (s.status === 'failed') {
        update((x) => void (x.failed[s.itunesId] = { message: s.error ?? '받지 못했어요', at: Date.now() }))
        continue
      }
      if (s.status !== 'ready') {
        pendingHere++
        continue
      }
      const got = await download(s)
      if (got === 'pending') pendingHere++
      if (got === 'quota') return
    }
    // 이 묶음에 서버가 아직 받는 곡이 있으면: 다음 묶음을 더 쌓지 말고 기다렸다가 다시
    if (pendingHere) {
      waiting = true
      break
    }
  }
  if (waiting) later(POLL_MS)
}

type Got = 'ok' | 'pending' | 'quota'

async function download(s: TrackSummary & { trackId: number; rev: number; loudnessDb?: number | null }): Promise<Got> {
  const r = await fetch(`/api/offline/tracks/${s.trackId}/file`, { cache: 'no-store', credentials: 'same-origin' })
  if (r.status === 404) return 'pending' // 그새 서버 캐시 정리로 지워짐 → 다시 준비
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const blob = await r.blob()
  const rev = Number(r.headers.get('x-midify-rev') ?? s.rev)
  const old = offlineData.tracks[s.itunesId]
  try {
    await putAudio(s.trackId, blob)
  } catch (e) {
    if (e instanceof DOMException && e.name === 'QuotaExceededError') {
      if (!quotaWarned) toast('기기 저장 공간이 부족해서 더 저장하지 못했어요', { tone: 'error' })
      quotaWarned = true
      return 'quota'
    }
    throw e
  }
  if (old && old.trackId !== s.trackId) await deleteAudio(old.trackId)
  await saveArt(s.artworkUrl)
  update((x) => {
    x.tracks[s.itunesId] = {
      ...lite({ ...s, trackId: s.trackId }),
      trackId: s.trackId,
      rev,
      bytes: blob.size,
      savedAt: old?.savedAt ?? Date.now(),
      loudnessDb: s.loudnessDb ?? null,
    }
    delete x.failed[s.itunesId]
  })
  return 'ok'
}

/** 아트도 받아 둔다 (iTunes·YouTube 이미지 서버는 CORS를 허용한다: 2026-12 확인). 실패해도 곡은 저장 */
async function saveArt(url: string | null) {
  if (!url || !('caches' in window)) return
  try {
    const c = await caches.open(ART_CACHE)
    if (await c.match(url, { ignoreVary: true })) return
    const r = await fetch(url, { mode: 'cors', credentials: 'omit' })
    if (r.ok) await c.put(url, r)
  } catch {
    /* 아트 없이 */
  }
}

/** 저장을 처음 켤 때: 브라우저가 공간이 모자랄 때 이 사이트 저장을 지우지 않게 부탁 (안드로이드 크롬 등) */
export function askPersist() {
  void navigator.storage?.persist?.().catch(() => false)
}

onNetChange((off) => {
  if (!off) kick({ lists: true })
})
// 켜 둔 동안 가끔 (다른 기기에서 좋아요·플레이리스트를 바꿨을 때)
setInterval(() => !offline() && kick({ lists: true }), 10 * 60_000)

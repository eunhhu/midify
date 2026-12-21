/**
 * 곡 검색: iTunes 카탈로그 + (설정 '유튜브 소스 사용'을 켠 사람만) YouTube 영상.
 *
 * - YouTube 결과는 영상을 그대로 곡으로 쓴다 (tracks.source = 'youtube', 검색할 때 DB에 넣어 곡 키를 준다)
 * - 같은 노래가 iTunes 결과에 있으면 YouTube 쪽은 뺀다 (메타데이터는 iTunes가 정확하고, 음원은 어차피 YouTube에서 받는다)
 * - 이미 iTunes 곡의 음원으로 쓰는 영상이면 그 iTunes 곡으로 보여 준다 (같은 음원을 두 번 받지 않게)
 * - 순서: iTunes 두 곡마다 YouTube 한 곡. iTunes에 없으면 YouTube만
 * - 한쪽이 실패해도 다른 쪽은 보여 준다. 단 iTunes가 붐벼서(429) 실패하면 그대로 알린다 (화면이 잠시 후 다시 검색한다)
 */
import { and, eq, inArray } from 'drizzle-orm'
import { searchUploads } from './uploads.ts'
import { db } from '../db/client.ts'
import { sources, tracks } from '../db/schema.ts'
import { targetOf } from '../match/index.ts'
import { ACCEPT_SCORE, scoreCandidate } from '../match/score.ts'
import { RateLimitedError, TtlCache } from '../sources/http.ts'
import { searchSongs, type ItunesTrack } from '../sources/itunes.ts'
import { searchVideos } from '../sources/youtube.ts'
import { songOf, type VideoResult, type YoutubeSong } from '../sources/youtube-song.ts'
import type { User } from '../users.ts'
import { attachKnown, summariesByTrackIds, upsertYoutube, type TrackSummary } from './tracks.ts'

const ITUNES_LIMIT = 30
const YOUTUBE_LIMIT = 15
/** YouTube가 늦으면 iTunes 결과만 먼저 (받던 검색은 계속해서 캐시에 남는다 → 다음 검색부터 같이) */
const YOUTUBE_WAIT_MS = 6_000

interface YoutubeHit {
  video: VideoResult
  song: YoutubeSong
}

/** 같은 검색어를 몇 번이고 치는 타이핑 검색이라 결과를 기억한다. 동시에 같은 검색이 오면 한 번만 나간다 */
const cache = new TtlCache<YoutubeHit[]>(30 * 60_000, 300)
const inflight = new Map<string, Promise<YoutubeHit[]>>()
/** YouTube 검색이 실패하면(막힘·응답 형식 바뀜) 잠깐 묻지 않는다: 타이핑마다 다시 두드리면 더 오래 막힌다 (docs/youtube.md) */
const BACKOFF_MS = 2 * 60_000
let backoffUntil = 0

export function searchYoutube(term: string): Promise<YoutubeHit[]> {
  const q = term.trim()
  if (!q || Date.now() < backoffUntil) return Promise.resolve([])
  const key = q.toLowerCase()
  const hit = cache.get(key)
  if (hit) return Promise.resolve(hit)
  let p = inflight.get(key)
  if (!p) {
    p = searchVideos(q)
      .catch((e: unknown) => {
        backoffUntil = Date.now() + BACKOFF_MS
        throw e
      })
      .then((videos) => {
        const seen = new Set<string>()
        const hits = videos.flatMap((video) => {
          const song = songOf(video)
          if (!song || seen.has(song.videoId)) return []
          seen.add(song.videoId)
          return [{ video, song }]
        })
        const out = hits.slice(0, YOUTUBE_LIMIT)
        cache.set(key, out)
        return out
      })
      .finally(() => inflight.delete(key))
    inflight.set(key, p)
  }
  return p
}

/** 같은 노래인가: 인제스트가 iTunes 곡의 음원을 고를 때와 같은 기준 (match/score.ts) */
const sameSong = (t: ItunesTrack, v: VideoResult) => scoreCandidate(targetOf(t), v).score >= ACCEPT_SCORE

function interleave<T>(a: T[], b: T[], every = 2): T[] {
  const out: T[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    for (let k = 0; k < every && i < a.length; k++) out.push(a[i++]!)
    if (j < b.length) out.push(b[j++]!)
  }
  return out
}

/** YouTube 결과 → 요약. iTunes 곡의 음원으로 이미 쓰는 영상은 그 iTunes 곡으로, 나머지는 YouTube 곡으로 넣는다 */
async function youtubeSummaries(hits: YoutubeHit[]): Promise<TrackSummary[]> {
  if (hits.length === 0) return []
  const ids = hits.map((h) => h.song.videoId)
  const used = await db
    .select({ videoId: sources.videoId, trackId: sources.trackId })
    .from(sources)
    .innerJoin(tracks, eq(tracks.id, sources.trackId))
    .where(and(inArray(sources.videoId, ids), eq(tracks.source, 'itunes')))
  const itunesByVideo = new Map(used.map((u) => [u.videoId, u.trackId]))
  const saved = await upsertYoutube(hits.filter((h) => !itunesByVideo.has(h.song.videoId)).map((h) => h.song))
  const trackIds = ids.map((v) => itunesByVideo.get(v) ?? saved.get(v)).filter((id): id is number => id !== undefined)
  return summariesByTrackIds(trackIds)
}

/** 올린 곡(공개 + 내 곡)이 맞으면 맨 앞에. 못 찾아도 나머지 검색은 그대로 */
export async function searchTracks(user: User, q: string, signal?: AbortSignal): Promise<TrackSummary[]> {
  const [uploads, rest] = await Promise.all([searchUploads(user, q).catch(() => [] as TrackSummary[]), searchCatalog(user, q, signal)])
  return uploads.length ? [...uploads, ...rest] : rest
}

async function searchCatalog(user: User, q: string, signal?: AbortSignal): Promise<TrackSummary[]> {
  if (!user.settings.youtube) return attachKnown(await searchSongs(q, ITUNES_LIMIT, signal))

  const youtube = Promise.race([
    searchYoutube(q),
    Bun.sleep(YOUTUBE_WAIT_MS).then(() => {
      throw new Error(`${YOUTUBE_WAIT_MS}ms 안에 답이 없음`)
    }),
  ])
  const [it, yt] = await Promise.allSettled([searchSongs(q, ITUNES_LIMIT, signal), youtube])
  if (yt.status === 'rejected') console.warn('[search] youtube failed:', yt.reason instanceof Error ? yt.reason.message : yt.reason)
  if (it.status === 'rejected') {
    // 붐빔(429)·취소는 그대로. iTunes가 아예 안 될 땐 YouTube 결과라도
    if (it.reason instanceof RateLimitedError || signal?.aborted || yt.status === 'rejected' || yt.value.length === 0) throw it.reason
    console.warn('[search] itunes failed:', it.reason instanceof Error ? it.reason.message : it.reason)
  }
  const itunes = it.status === 'fulfilled' ? it.value : []
  const hits = (yt.status === 'fulfilled' ? yt.value : []).filter((h) => !itunes.some((t) => sameSong(t, h.video)))

  const [a, b] = await Promise.all([attachKnown(itunes), youtubeSummaries(hits)])
  const seen = new Set(a.map((t) => t.itunesId))
  return interleave(
    a,
    b.filter((t) => !seen.has(t.itunesId) && (seen.add(t.itunesId), true)),
  )
}

/**
 * 매칭 다시 하기. 매칭 방식(MATCHER_VERSION)을 고쳐 배포하면, 예전 방식으로 고른 곡을 서버가 혼자 천천히 다시 맞춘다.
 * - 한 번에 한 곡, 곡 받기 작업이 없을 때만, 곡 사이를 쉬어 가며 (YouTube에 검색을 몰아 보내지 않게)
 * - 지금 영상도 새 방식으로 다시 채점해서, 다른 영상이 확실히 더 맞을 때만 바꾼다
 * - 받아 둔 곡은 새 영상을 다 받은 뒤 바꿔 끼운다 (받는 동안엔 옛 음원 그대로 재생된다).
 *   아직 안 받은 곡(지워졌거나 대기 중)은 매칭만 바꾼다
 * - 듣고 있을 수 있는 곡은 미룬다: 최근 6시간 안에 재생됐거나, 최근 6시간 안에 움직인 큐에 있거나, 큐의 지금 곡 근처
 *   (재생 중인 큐 목록의 세그먼트 URL이 다른 영상 조각을 가리키게 되고, 곡 길이가 바뀌면 시간축도 어긋난다)
 * - 직접 지정한 영상(manual)은 건드리지 않는다
 * - 예전 방식으로 '맞는 영상 없음'이었던 곡도 다시 찾아 보고, 찾으면 받는다
 */
import { and, asc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, jobs, queues, sources, tracks } from '../db/schema.ts'
import { nearCursorTrackIds, PRIORITY, requeue } from '../ingest/jobs.ts'
import { ingestVideo } from '../ingest/worker.ts'
import { findCandidates, MATCHER_VERSION, targetOf } from './index.ts'
import { ACCEPT_SCORE, type Candidate, pickBest, scoreCandidate } from './score.ts'

const RECENT_MS = 6 * 60 * 60_000
/** 이만큼 더 나아야 바꾼다: 제3자 업로드끼리 68 → 73처럼 거의 같으면 다시 받지 않는다 */
const MARGIN = 5
/** 지금 영상이 이번 검색 결과에 없으면 채널명 등을 다 몰라 점수가 덜 정확하다 → 더 크게 */
const UNSEEN_MARGIN = 10

type Source = typeof sources.$inferSelect
export type RefreshResult =
  | { kind: 'idle' } // 다시 맞출 곡이 없다
  | { kind: 'waiting' } // 남은 곡이 다 지금 들을 수 있는 곡이라 미룸
  | { kind: 'kept' | 'changed' | 'found' | 'none'; trackId: number }

/** 실패해서 잠깐 미룬 곡 (trackId → 다시 볼 시각). 프로세스를 다시 띄우면 처음부터 */
const deferred = new Map<number, number>()
/** 이번 프로세스에서 다시 찾아 봤는데도 없던 곡 ('맞는 영상 없음'은 버전을 적어 둘 행이 없다) */
const triedMissing = new Set<number>()

const isDeferred = (id: number) => (deferred.get(id) ?? 0) > Date.now()

/** 지금 영상을 새 방식으로 채점. 검색 결과에 있으면 그걸로, 없으면 저장해 둔 정보로 */
function rescoreCurrent(src: Source, found: Candidate[], target: ReturnType<typeof targetOf>) {
  const seen = found.find((c) => c.videoId === src.videoId)
  const cand: Candidate = seen ?? {
    videoId: src.videoId,
    title: src.title,
    artists: src.artists ? src.artists.split(', ') : [],
    channel: src.channel,
    durationSec: src.durationSec,
  }
  return { scored: scoreCandidate(target, cand), seen: !!seen }
}

/** 새 방식으로 다시 찾아, 지금 영상을 바꿀지 정한다 (scripts/rematch.ts 미리보기도 이걸 쓴다) */
export async function judge(src: Source, track: typeof tracks.$inferSelect) {
  const target = targetOf(track)
  const found = await findCandidates(track)
  // 결과가 통째로 비면(YouTube 응답 형식이 바뀌어 파서가 못 읽는 등) 판단하지 않는다 → 미뤘다가 다시
  if (found.length === 0) throw new Error('검색 결과가 비었음')
  const best = pickBest(target, found)
  const cur = rescoreCurrent(src, found, target)
  const better =
    !!best &&
    best.score >= ACCEPT_SCORE &&
    best.candidate.videoId !== src.videoId &&
    best.score > cur.scored.score + (cur.seen ? MARGIN : UNSEEN_MARGIN)
  return { best, current: cur.scored, seen: cur.seen, better, found }
}

async function refreshSource(src: Source, status: string | null): Promise<RefreshResult> {
  const [track] = await db.select().from(tracks).where(eq(tracks.id, src.trackId))
  if (!track) return { kind: 'none', trackId: src.trackId }
  const { best, current, seen, better, found } = await judge(src, track)
  const cur = { scored: current, seen }

  if (!better || !best) {
    await db
      .update(sources)
      .set({
        score: cur.scored.score,
        channel: src.channel ?? (cur.seen ? (found.find((c) => c.videoId === src.videoId)?.channel ?? null) : null),
        matcherVersion: MATCHER_VERSION,
      })
      .where(eq(sources.trackId, src.trackId))
    // 새 방식으론 지금 영상이 기준 미달인데 대신할 영상도 없다: 재생은 그대로 두고 알린다 (수동 지정 후보)
    if (current.score < ACCEPT_SCORE) {
      console.warn(`[rematch] track ${src.trackId} ${track.artist} - ${track.title}: 지금 영상 "${src.title}"가 새 기준 미달(${current.score}), 대신할 영상 없음 → 수동 지정 필요`)
    }
    return { kind: 'kept', trackId: src.trackId }
  }

  const c = best.candidate
  const next = {
    videoId: c.videoId,
    title: c.title,
    artists: c.artists.join(', '),
    durationSec: c.durationSec ?? null,
    channel: c.channel ?? null,
    score: best.score,
    matcherVersion: MATCHER_VERSION,
    matchedAt: new Date(),
  }
  if (status === 'ready') {
    // 다 받고 나서 폴더째 바꿔 끼운다. rev를 올려 세그먼트 URL(영구 캐시)이 바뀐다
    const { dl, hls, sizeBytes } = await ingestVideo(c.videoId, src.trackId)
    await db.transaction(async (tx) => {
      await tx.update(sources).set(next).where(eq(sources.trackId, src.trackId))
      await tx
        .update(assets)
        .set({ sourceCodec: dl.mime, durationSec: hls.duration, sizeBytes, loudnessDb: dl.loudnessDb, rev: sql`${assets.rev} + 1`, updatedAt: new Date(), error: null })
        .where(eq(assets.trackId, src.trackId))
    })
  } else {
    await db.update(sources).set(next).where(eq(sources.trackId, src.trackId))
    // 옛 영상 받기가 실패했던 곡은 새 영상으로 다시 받아 본다
    if (status === 'failed') await requeue(src.trackId, PRIORITY.normal)
  }
  console.log(
    `[rematch] track ${src.trackId} ${track.artist} - ${track.title}: "${src.title}" (${cur.scored.score}) → "${c.title}" [${c.channel ?? '?'}] (${best.score})`,
  )
  return { kind: 'changed', trackId: src.trackId }
}

/** 예전에 '맞는 영상 없음'으로 실패한 곡을 새 방식으로 다시 찾아 본다 */
async function retryMissing(trackId: number): Promise<RefreshResult> {
  triedMissing.add(trackId)
  const [track] = await db.select().from(tracks).where(eq(tracks.id, trackId))
  if (!track) return { kind: 'none', trackId }
  const best = pickBest(targetOf(track), await findCandidates(track))
  if (!best || best.score < ACCEPT_SCORE) return { kind: 'none', trackId }
  const c = best.candidate
  await db
    .insert(sources)
    .values({
      trackId,
      videoId: c.videoId,
      title: c.title,
      artists: c.artists.join(', '),
      durationSec: c.durationSec ?? null,
      channel: c.channel ?? null,
      score: best.score,
      matcherVersion: MATCHER_VERSION,
    })
    .onConflictDoNothing()
  await requeue(trackId, PRIORITY.normal)
  console.log(`[rematch] track ${trackId} ${track.artist} - ${track.title}: 새로 찾음 → "${c.title}" [${c.channel ?? '?'}] (${best.score})`)
  return { kind: 'found', trackId }
}

/**
 * 바꿔 끼우면 안 되는 곡: 최근 6시간 안에 움직인 큐의 모든 곡 + 큐마다 지금 곡 근처.
 * 클라이언트가 들고 있는 큐 재생 목록은 앞으로 나올 곡의 세그먼트 URL을 다 담고 있고, ?r=rev는 파일을 고르지 않는다
 * (같은 URL에서 다른 영상 조각이 나오게 된다)
 */
async function busyTrackIds(now: number): Promise<Set<number>> {
  const ids = await nearCursorTrackIds()
  const active = await db.select({ ids: queues.trackIds }).from(queues).where(gt(queues.updatedAt, new Date(now - RECENT_MS)))
  for (const q of active) for (const id of q.ids) ids.add(id)
  return ids
}

/** 다시 맞출 곡 하나를 골라 처리한다 */
export async function refreshOnce(now = Date.now()): Promise<RefreshResult> {
  const stale = await db
    .select({ source: sources, status: assets.status, lastAccessAt: assets.lastAccessAt })
    .from(sources)
    .leftJoin(assets, eq(assets.trackId, sources.trackId))
    .where(and(eq(sources.manual, false), lt(sources.matcherVersion, MATCHER_VERSION)))
    .orderBy(asc(sources.score), asc(sources.trackId))
    .limit(200)
  const missing = (
    await db
      .select({ trackId: assets.trackId })
      .from(assets)
      .innerJoin(tracks, eq(tracks.id, assets.trackId))
      .leftJoin(sources, eq(sources.trackId, assets.trackId))
      // YouTube 곡은 찾는 곡이 아니다 (영상이 정해져 있다)
      .where(and(eq(assets.status, 'failed'), isNull(sources.trackId), eq(tracks.source, 'itunes')))
  )
    .map((r) => r.trackId)
    .filter((id) => !triedMissing.has(id) && !isDeferred(id))
  if (stale.length === 0 && missing.length === 0) return { kind: 'idle' }

  const ids = stale.map((r) => r.source.trackId)
  const active = new Set(
    ids.length
      ? (await db.select({ trackId: jobs.trackId }).from(jobs).where(and(inArray(jobs.trackId, ids), inArray(jobs.status, ['queued', 'running'])))).map(
          (r) => r.trackId,
        )
      : [],
  )
  const near = await busyTrackIds(now)
  const pick = stale.find(
    (r) =>
      !isDeferred(r.source.trackId) &&
      !active.has(r.source.trackId) &&
      !near.has(r.source.trackId) &&
      !['matching', 'downloading', 'processing'].includes(r.status ?? '') &&
      !(r.status === 'ready' && r.lastAccessAt && now - r.lastAccessAt.getTime() < RECENT_MS),
  )

  const trackId = pick?.source.trackId ?? missing[0]
  if (trackId === undefined) return { kind: 'waiting' }
  try {
    return pick ? await refreshSource(pick.source, pick.status) : await retryMissing(trackId)
  } catch (e) {
    // 검색·받기가 막혔으면 다음에 다시 (한 곡에 매달리지 않게)
    deferred.set(trackId, Date.now() + 60 * 60_000)
    console.warn(`[rematch] track ${trackId} 미룸: ${e instanceof Error ? e.message : e}`)
    return { kind: 'none', trackId }
  }
}

const queueBusy = async () =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(inArray(jobs.status, ['queued', 'running'])))[0]!.n > 0

/** 서버를 띄우고 1분 뒤부터. 곡 사이 30초 (YouTube에 검색을 몰아 보내지 않게), 할 게 없으면 1시간마다 다시 확인 */
export function startRefresher() {
  if (Bun.env.MATCH_REFRESH === '0') return
  let changed = 0
  const loop = async () => {
    for (;;) {
      let wait = 30_000
      try {
        if (await queueBusy()) wait = 10_000
        else {
          const r = await refreshOnce()
          if (r.kind === 'changed' || r.kind === 'found') changed++
          if (r.kind === 'idle' || r.kind === 'waiting') {
            if (changed) console.log(`[rematch] 매칭 방식 v${MATCHER_VERSION}: ${changed}곡 바꿈`)
            changed = 0
            wait = r.kind === 'idle' ? 60 * 60_000 : 10 * 60_000
          }
        }
      } catch (e) {
        console.error('[rematch] failed:', e instanceof Error ? e.message : e)
        wait = 5 * 60_000
      }
      await Bun.sleep(wait)
    }
  }
  setTimeout(() => void loop(), 60_000)
}

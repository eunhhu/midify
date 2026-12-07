/**
 * 음량 평준화 값 채우기: 라우드니스(assets.loudness_db)를 저장하기 전에 받아 둔 곡을 천천히 채운다.
 * 음원은 다시 받지 않고 YouTube 플레이어 응답(getBasicInfo)만 본다. 큐에 들어 있는 곡부터.
 * 다운로드와 같은 YouTube 세션을 쓰므로 느리게(곡 사이 20초), 받기 작업이 있으면 비켜 주고, 막히면 오래 쉰다.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, jobs, queues, sources } from '../db/schema.ts'
import { fetchLoudness } from '../sources/youtube.ts'

/** 이번 프로세스에서 값이 없다고 확인한 곡 (응답에 라우드니스가 없음): 다시 묻지 않는다 */
const noValue = new Set<number>()
/** 물어보다 실패한 곡 (영상이 지워졌거나 막힘): 한동안 건너뛴다. 한 곡 때문에 채우기가 멈추지 않게 */
const deferred = new Map<number, number>()
const DEFER_MS = 6 * 60 * 60_000

export type BackfillResult =
  | { kind: 'idle' }
  | { kind: 'filled' | 'none'; trackId: number; loudnessDb: number | null }
  | { kind: 'failed'; trackId: number; error: string }

/** 값이 없는 곡 하나를 채운다. 큐(누군가 들을 곡)에 있는 곡 먼저 */
export async function backfillLoudnessOnce(): Promise<BackfillResult> {
  const rows = await db
    .select({ trackId: assets.trackId, videoId: sources.videoId })
    .from(assets)
    .innerJoin(sources, eq(sources.trackId, assets.trackId))
    .where(and(eq(assets.status, 'ready'), isNull(assets.loudnessDb)))
    .orderBy(assets.trackId)
    .limit(500)
  const now = Date.now()
  const todo = rows.filter((r) => !noValue.has(r.trackId) && (deferred.get(r.trackId) ?? 0) <= now)
  if (todo.length === 0) return { kind: 'idle' }

  const queued = new Set<number>()
  for (const q of await db.select({ ids: queues.trackIds }).from(queues)) for (const id of q.ids) queued.add(id)
  const pick = todo.find((r) => queued.has(r.trackId)) ?? todo[0]!

  let loudnessDb: number | null
  try {
    loudnessDb = await fetchLoudness(pick.videoId)
  } catch (e) {
    deferred.set(pick.trackId, Date.now() + DEFER_MS)
    return { kind: 'failed', trackId: pick.trackId, error: e instanceof Error ? e.message : String(e) }
  }
  if (loudnessDb === null) {
    noValue.add(pick.trackId)
    return { kind: 'none', trackId: pick.trackId, loudnessDb }
  }
  // 그새 다시 받아(다른 영상) 값이 생겼으면 그 값이 맞다: 비어 있을 때만 채운다
  await db
    .update(assets)
    .set({ loudnessDb })
    .where(and(eq(assets.trackId, pick.trackId), isNull(assets.loudnessDb)))
  return { kind: 'filled', trackId: pick.trackId, loudnessDb }
}

const ingestBusy = async () =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(jobs).where(inArray(jobs.status, ['queued', 'running'])))[0]!.n > 0

/**
 * 서버를 띄우고 2분 뒤부터. 곡 사이 20초, 할 게 없으면 1시간마다.
 * 한 곡이 실패하면 그 곡만 미루고 다음 곡으로, 잇달아 3곡 실패하면(YouTube가 막힘) 30분 쉰다. LOUDNESS_BACKFILL=0이면 끔
 */
export function startLoudnessBackfill() {
  if (Bun.env.LOUDNESS_BACKFILL === '0') return
  let filled = 0
  let failures = 0
  const loop = async () => {
    for (;;) {
      let wait = 20_000
      try {
        if (await ingestBusy()) wait = 15_000
        else {
          const r = await backfillLoudnessOnce()
          if (r.kind === 'failed') {
            failures++
            if (failures >= 3) {
              console.warn(`[loudness] 잇달아 ${failures}곡 실패, 30분 뒤 다시: ${r.error}`)
              wait = 30 * 60_000
            }
          } else failures = 0
          if (r.kind === 'filled') filled++
          if (r.kind === 'idle') {
            if (filled) console.log(`[loudness] 예전 곡 ${filled}개 채움`)
            filled = 0
            wait = 60 * 60_000
          }
        }
      } catch (e) {
        console.warn('[loudness] 채우기 막힘, 30분 뒤 다시:', e instanceof Error ? e.message : e)
        wait = 30 * 60_000
      }
      await Bun.sleep(wait)
    }
  }
  setTimeout(() => void loop(), 2 * 60_000)
}

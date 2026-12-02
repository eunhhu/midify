/**
 * 매칭 규칙을 바꾼 뒤, 이미 매칭된 곡을 새 규칙으로 다시 맞춰 본다. 수동 지정한 곡은 건드리지 않는다.
 *   bun run rematch          → 바뀔 곡만 보여 준다 (아무것도 안 바꿈)
 *   bun run rematch --apply  → 바꾸고, 바뀐 곡은 서버(워커)가 다시 받도록 큐에 넣는다
 * 새 후보가 지금 영상보다 새 규칙으로 확실히 나을 때만 바꾼다 (검색 결과가 조금 흔들려도 왔다 갔다 하지 않게).
 */
import { eq } from 'drizzle-orm'
import { db, pg, runMigrations } from '../src/db/client.ts'
import { assets, sources, tracks } from '../src/db/schema.ts'
import { enqueueIngest } from '../src/ingest/jobs.ts'
import { matchTrack } from '../src/match/index.ts'
import { scoreCandidate, type MatchTarget } from '../src/match/score.ts'

const apply = process.argv.includes('--apply')
const MARGIN = 5

await runMigrations()
const rows = await db
  .select({ track: tracks, source: sources })
  .from(sources)
  .innerJoin(tracks, eq(tracks.id, sources.trackId))
  .where(eq(sources.manual, false))

let changed = 0
for (const { track, source } of rows) {
  const best = await matchTrack(track).catch((e: unknown) => {
    console.warn(`! ${track.artist} - ${track.title}: ${e instanceof Error ? e.message : e}`)
    return null
  })
  if (!best || best.candidate.videoId === source.videoId) continue

  // 지금 영상도 새 규칙으로 다시 채점 (채널명은 저장돼 있지 않아 업로더 이름으로 대신한다)
  const target: MatchTarget = {
    titles: [track.title, track.altTitle].filter((x): x is string => !!x),
    artists: [track.artist, track.altArtist].filter((x): x is string => !!x),
    album: track.album,
    durationSec: track.durationMs ? track.durationMs / 1000 : null,
  }
  const now = scoreCandidate(target, {
    videoId: source.videoId,
    title: source.title,
    artists: [source.artists],
    channel: source.artists,
    durationSec: source.durationSec,
  })
  if (best.score < now.score + MARGIN) continue

  changed++
  console.log(`${track.artist} - ${track.title}\n    ${now.score}  ${source.title} [${source.artists}]\n  → ${best.score}  ${best.candidate.title} [${best.candidate.channel ?? ''}]`)
  if (!apply) continue
  await db
    .update(sources)
    .set({
      videoId: best.candidate.videoId,
      title: best.candidate.title,
      artists: best.candidate.artists.join(', '),
      durationSec: best.candidate.durationSec ?? null,
      score: best.score,
      matchedAt: new Date(),
    })
    .where(eq(sources.trackId, track.id))
  // 받아 둔 음원은 워커가 새 영상으로 원자적으로 바꿔 끼운다 (그때까진 예전 파일이 남아 있음)
  await db.update(assets).set({ status: 'pending', updatedAt: new Date() }).where(eq(assets.trackId, track.id))
  await enqueueIngest([track.id])
}

console.log(`\n${rows.length}곡 중 ${changed}곡 ${apply ? '바꿈 (서버가 다시 받는 중)' : '바뀔 예정 — 적용하려면 --apply'}`)
await pg.end({ timeout: 5 })

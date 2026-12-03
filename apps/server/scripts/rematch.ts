/**
 * 매칭 다시 하기 미리보기. 실제로 바꾸는 건 서버가 혼자 한다 (src/match/refresh.ts):
 * match/index.ts의 MATCHER_VERSION을 올려 배포하면, 예전 버전으로 고른 곡을 천천히 다시 맞춘다.
 *   bun run rematch        → 예전 버전으로 고른 곡 중 바뀔 곡을 보여 준다 (아무것도 안 바꿈)
 *   bun run rematch --all  → 버전과 상관없이 전부 (버전을 올리기 전에 규칙 변경의 효과를 볼 때)
 * 수동 지정한 곡은 보지 않는다.
 */
import { and, eq, lt } from 'drizzle-orm'
import { db, pg, runMigrations } from '../src/db/client.ts'
import { sources, tracks } from '../src/db/schema.ts'
import { MATCHER_VERSION } from '../src/match/index.ts'
import { judge } from '../src/match/refresh.ts'

const all = process.argv.includes('--all')

await runMigrations()
const rows = await db
  .select({ track: tracks, source: sources })
  .from(sources)
  .innerJoin(tracks, eq(tracks.id, sources.trackId))
  .where(all ? eq(sources.manual, false) : and(eq(sources.manual, false), lt(sources.matcherVersion, MATCHER_VERSION)))

let changed = 0
for (const { track, source } of rows) {
  const r = await judge(source, track).catch((e: unknown) => {
    console.warn(`! ${track.artist} - ${track.title}: ${e instanceof Error ? e.message : e}`)
    return null
  })
  if (!r?.better || !r.best) continue
  changed++
  console.log(
    `${track.artist} - ${track.title}\n    ${r.current.score}  ${source.title} [${source.channel ?? source.artists}]\n  → ${r.best.score}  ${r.best.candidate.title} [${r.best.candidate.channel ?? ''}]`,
  )
}

console.log(`\n${rows.length}곡 중 ${changed}곡 바뀔 예정 (매칭 방식 v${MATCHER_VERSION}). 서버가 듣지 않는 틈에 혼자 바꾼다`)
await pg.end({ timeout: 5 })

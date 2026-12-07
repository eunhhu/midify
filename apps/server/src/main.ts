import { app } from './app.ts'
import { runMigrations } from './db/client.ts'
import { keepChartsFresh } from './discover/charts.ts'
import { env } from './env.ts'
import { startLoudnessBackfill } from './ingest/loudness.ts'
import { startWorker } from './ingest/worker.ts'
import { startRefresher } from './match/refresh.ts'

try {
  await runMigrations()
  await startWorker()
  startRefresher() // 매칭 방식이 바뀌었으면 예전 매칭을 천천히 다시 맞춘다
  startLoudnessBackfill() // 음량 평준화 값이 없는 예전 곡을 천천히 채운다
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e)
  if (!env.dev) throw e
  // 개발 중엔 DB 없이도 뜬다 (DB가 필요한 API만 실패)
  console.warn(`[db] unavailable (${msg}). DB가 필요한 API는 실패함. \`bun run db\`로 내장 Postgres를 띄우세요`)
}

keepChartsFresh() // DB 없이 RSS·디스크만 쓴다

app.listen({ hostname: env.host, port: env.port })
console.log(`midify server on http://${env.host}:${env.port}  (media: ${env.mediaDir})`)

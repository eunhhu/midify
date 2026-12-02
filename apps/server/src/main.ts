import { app } from './app.ts'
import { runMigrations } from './db/client.ts'
import { env } from './env.ts'
import { startWorker } from './ingest/worker.ts'

try {
  await runMigrations()
  await startWorker()
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e)
  if (!env.dev) throw e
  // 개발 중엔 DB 없이도 뜬다 (DB가 필요한 API만 실패)
  console.warn(`[db] unavailable (${msg}). DB가 필요한 API는 실패함. \`bun run db\`로 내장 Postgres를 띄우세요`)
}

app.listen({ hostname: env.host, port: env.port })
console.log(`midify server on http://${env.host}:${env.port}  (media: ${env.mediaDir})`)

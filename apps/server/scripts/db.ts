/**
 * 내장 Postgres를 띄운다 (data/pg, 포트 PGPORT=5432, 비밀번호 PGPASSWORD=midify — 처음 만들 때 정해짐). Ctrl+C로 종료.
 *   bun run db          → 시작
 *   bun run db -- --reset → 데이터 지우고 새로
 */
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { startLocalPostgres } from '../src/db/embedded.ts'

const dir = resolve(import.meta.dir, '../../../data/pg')
if (process.argv.includes('--reset')) await rm(dir, { recursive: true, force: true })

const port = Number(Bun.env.PGPORT ?? 5432)
const pg = await startLocalPostgres({ dir, port, password: Bun.env.PGPASSWORD, quiet: true })
console.log(`postgres ready on port ${port}  (data: ${dir})`)

let stopping = false
const stop = async () => {
  if (stopping) return
  stopping = true
  await pg.stop()
  console.log('postgres stopped')
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
await new Promise(() => {})

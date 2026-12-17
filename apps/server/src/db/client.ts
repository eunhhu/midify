import { resolve } from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { env } from '../env.ts'
import * as schema from './schema.ts'

// 연결은 첫 쿼리 때 맺는다. DB 없이도 서버(HLS/개발 픽스처)는 뜬다.
export const pg = postgres(env.databaseUrl, { max: 10, onnotice: () => {} })
export const db = drizzle(pg, { schema })
export type DB = typeof db

export async function runMigrations() {
  const migrationsFolder = resolve(import.meta.dir, Bun.isStandaloneExecutable ? 'drizzle' : '../../drizzle')
  await migrate(db, { migrationsFolder })
}

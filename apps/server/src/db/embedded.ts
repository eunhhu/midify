/**
 * 프로젝트 안에서 도는 실제 PostgreSQL (embedded-postgres: PG 바이너리가 npm 패키지로 들어옴).
 * Docker·시스템 설치 없이 개발/테스트용 DB를 띄운다. 운영에서 별도 Postgres를 쓰면 DATABASE_URL만 바꾸면 된다.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import EmbeddedPostgres from 'embedded-postgres'

export interface LocalPg {
  url: string
  stop: () => Promise<void>
}

export async function startLocalPostgres(opts: { dir: string; port: number; database?: string; password?: string; quiet?: boolean }): Promise<LocalPg> {
  const database = opts.database ?? 'midify'
  // 처음 만들 때(initdb) 정해진다. 여럿이 쓰는 기계에선 바꿔 둘 것 (다른 계정도 localhost로 붙을 수 있다)
  const password = opts.password ?? 'midify'
  const pg = new EmbeddedPostgres({
    databaseDir: opts.dir,
    port: opts.port,
    user: 'midify',
    password,
    authMethod: 'scram-sha-256',
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: opts.quiet ? () => {} : undefined,
    onError: opts.quiet ? () => {} : undefined,
  })
  if (!existsSync(join(opts.dir, 'PG_VERSION'))) await pg.initialise()
  await pg.start()
  try {
    await pg.createDatabase(database)
  } catch {
    // 이미 있음
  }
  return {
    url: `postgres://midify:${encodeURIComponent(password)}@127.0.0.1:${opts.port}/${database}`,
    stop: () => pg.stop(),
  }
}

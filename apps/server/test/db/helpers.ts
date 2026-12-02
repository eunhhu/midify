import { sql } from 'drizzle-orm'
import { db } from '../../src/db/client.ts'
import { ensureUser } from '../../src/users.ts'

/** 테스트 파일끼리 DB를 공유하므로 사용자는 매번 새 식별자로 만든다 */
export const freshUser = (label: string) => ensureUser(`${label}-${crypto.randomUUID().slice(0, 8)}@test.local`)

/** 트랙·사용자는 지우지 않는다 (id가 메모리 캐시에 남아 있으므로). 집계 테이블만 비운다. */
// drizzle 쿼리는 await 해야 실행되는 thenable이라, 훅에서 바로 돌려주면 실행이 안 된다 → async로 감싼다
export async function truncate(...tables: ('plays' | 'jobs' | 'likes' | 'lyrics')[]) {
  await db.execute(sql.raw(`truncate ${tables.join(', ')} restart identity`))
}

export const rows = async <T>(q: Promise<Iterable<T>>) => [...(await q)]

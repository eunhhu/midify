/**
 * 관리자 계정 만들기 / 비밀번호 잊었을 때 다시 발급. 서버 DB에 바로 쓴다 (DB가 떠 있어야 함).
 *   bun run admin            → 아이디 admin
 *   bun run admin sunwoo     → 그 아이디를 관리자로 (없으면 만들고, 있으면 관리자로 올림)
 * 새 비밀번호를 만들어서 한 번 보여준다. 그 아이디로 로그인돼 있던 기기는 모두 로그아웃된다.
 * 친구 계정은 웹/앱의 설정 → 계정 관리에서 발급한다.
 */
import { eq } from 'drizzle-orm'
import { generatePassword, setPassword, USERNAME } from '../src/auth.ts'
import { db, pg, runMigrations } from '../src/db/client.ts'
import { users } from '../src/db/schema.ts'

const username = (process.argv[2] ?? 'admin').trim().toLowerCase()

await runMigrations()
let [user] = await db.select().from(users).where(eq(users.identity, username))
// 새로 만들 때만 규칙 검사 (예전 계정이 이메일 같은 아이디여도 관리자로 올릴 수 있게)
if (!user && !USERNAME.test(username)) {
  console.error('아이디는 영문 소문자·숫자·. _ - 로 2~32자')
  await pg.end({ timeout: 5 })
  process.exit(1)
}
if (user) {
  ;[user] = await db.update(users).set({ isAdmin: true }).where(eq(users.id, user.id)).returning()
} else {
  ;[user] = await db.insert(users).values({ identity: username, name: username, isAdmin: true }).returning()
}
const password = generatePassword()
await setPassword(user!, password)
console.log(`관리자 계정\n  아이디   ${username}\n  비밀번호 ${password}\n(지금 한 번만 보여줘요. 로그인한 뒤 설정 → 계정 관리에서 친구 계정을 발급하세요)`)
await pg.end({ timeout: 5 })

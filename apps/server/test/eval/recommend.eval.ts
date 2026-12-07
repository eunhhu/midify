/**
 * 추천 평가 (가상 기록): bun run eval:recommend
 *
 * 테스트용 임시 DB·가짜망(preload) 위에 world.ts의 가상 카탈로그와 사용자 기록을 깔고,
 * harness.ts의 leave-one-out으로 변형마다 hit@10을 잰다. 실제 기록이 아니라 가정을 옮긴 것이므로
 * 숫자는 '신호가 의도대로 작동하나'를 본다. 실제 기록으로는 scripts/eval-recommend.ts.
 * 환경 변수: EVAL_SEED(세계, 기본 7) · EVAL_USERS(3) · EVAL_PER_USER(사용자당 정답 수, 250) · EVAL_SHORT(모두 끔·모두 켬만)
 */
import { expect, test } from 'bun:test'
import { db } from '../../src/db/client.ts'
import { likes, plays, sources, tracks } from '../../src/db/schema.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { inArray } from 'drizzle-orm'
import { ensureUser } from '../../src/users.ts'
import { addSongs, CHARTS, fakeVideoId, RELATED } from '../db/fake-net.ts'
import { compare, holdouts, type Variant } from './harness.ts'
import { buildWorld } from './world.ts'
import { variants } from './variants.ts'

const PER_USER = Number(Bun.env.EVAL_PER_USER ?? 250)

test(
  '추천 평가 (가상 기록)',
  async () => {
    const world = buildWorld(Number(Bun.env.EVAL_SEED ?? 7), { users: Number(Bun.env.EVAL_USERS ?? 3) })
    addSongs(world.songs)
    Object.assign(RELATED, world.related)
    CHARTS.kr = world.chart

    // 곡을 DB에 (가짜 iTunes lookup) + 매칭된 영상 (비슷한 아티스트를 찾는 데 쓴다)
    const ids = world.songs.map((s) => s.id)
    for (let i = 0; i < ids.length; i += 150) await ensureTracks(ids.slice(i, i + 150))
    const rows = await db.select({ id: tracks.id, itunesId: tracks.itunesId }).from(tracks).where(inArray(tracks.itunesId, ids))
    const trackOf = new Map(rows.map((r) => [r.itunesId!, r.id]))
    expect(trackOf.size).toBe(ids.length)
    await db
      .insert(sources)
      .values(rows.map((r) => ({ trackId: r.id, videoId: fakeVideoId(r.itunesId!), title: 't', artists: 'a', score: 90 })))
      .onConflictDoNothing()

    const cases = []
    for (const u of world.users) {
      const user = await ensureUser(`eval-${u.label}-${crypto.randomUUID().slice(0, 8)}@test.local`)
      let prev: number | null = null
      let prevAt = 0
      const values = u.plays.map((p) => {
        const trackId = trackOf.get(p.itunesId)!
        // 클라이언트처럼: 바로 앞에 기록된 곡 (세션이 끊기면 없음)
        const v = { userId: user.id, trackId, prevTrackId: p.at.getTime() - prevAt < 30 * 60_000 ? prev : null, listenedSec: p.listenedSec, completed: p.completed, playedAt: p.at }
        prev = trackId
        prevAt = p.at.getTime()
        return v
      })
      for (let i = 0; i < values.length; i += 500) await db.insert(plays).values(values.slice(i, i + 500))
      if (u.likes.length) await db.insert(likes).values(u.likes.map((l) => ({ userId: user.id, trackId: trackOf.get(l.itunesId)!, createdAt: l.at }))).onConflictDoNothing()
      const last = u.plays.at(-1)!.at.getTime()
      const hs = await holdouts(user.id, { from: new Date(last - 30 * 86_400_000), max: PER_USER })
      console.log(`${u.label}: 기록 ${u.plays.length} · 좋아요 ${u.likes.length} · 정답 ${hs.length} (낼 수 있는 정답 ${hs.filter((h) => h.reachable).length})`)
      cases.push({ user, holdouts: hs })
    }

    // 캐시 데우기: 처음 보는 아티스트는 추천 한 번에 둘까지만 iTunes에 묻는다. 변형끼리 같은 조건이 되게 한 번 미리 돈다
    // EVAL_SHORT=1: 첫 줄(모두 끔)과 마지막 줄(모두 켬)만 (다른 seed로 빨리 다시 볼 때)
    const all: Variant[] = Bun.env.EVAL_SHORT ? [variants()[0]!, variants().at(-1)!] : variants()
    all[0]!.apply()
    await compare(cases, [all[0]!])
    console.table(await compare(cases, all))
  },
  1_800_000,
)

/**
 * 다음 곡 추천 (키 없음, 외부 추천 API 없이).
 *
 * 점수 = 3 × "이 곡 다음에 내가 이어 들은 곡"(내 plays.prev_track_id 전이)
 *      + 1 × "같은 아티스트의 다른 곡"(iTunes, 인기순에 가까움)
 *      + 0.3 × "내 국가 차트"(데이터가 적을 때 바닥을 채움)
 * 제외: 시드, 이미 큐에 있는 곡, 최근 3시간 안에 내가 들은 곡. 아티스트당 최대 2곡.
 * 다른 사람의 재생 기록은 쓰지 않는다 (친구끼리 쓰는 서비스라 누가 뭘 듣는지 드러나므로).
 */
import { inArray, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { tracks } from '../db/schema.ts'
import { attachKnown, summariesByTrackIds, type TrackSummary } from '../library/tracks.ts'
import { artistSongs } from '../sources/itunes.ts'
import { normalize } from '../match/score.ts'
import type { User } from '../users.ts'
import { chart, CHART_COUNTRIES, type ChartCountry } from './charts.ts'

export interface Recommendation extends TrackSummary {
  score: number
  /** 화면에 보여줄 이유 */
  reason: 'flow' | 'artist' | 'chart'
}

interface Scored {
  s: TrackSummary
  score: number
  reason: Recommendation['reason']
  best: number
}

export async function recommend(
  user: User,
  opts: { seeds: number[]; exclude?: number[]; limit?: number },
): Promise<Recommendation[]> {
  const seeds = [...new Set(opts.seeds)].slice(0, 5)
  const limit = opts.limit ?? 10
  const acc = new Map<number, Scored>() // key: 곡 키 (itunesId 칸: YouTube 곡은 음수)
  const add = (s: TrackSummary, pts: number, reason: Recommendation['reason']) => {
    const cur = acc.get(s.itunesId) ?? { s, score: 0, reason, best: 0 }
    cur.score += pts
    if (pts > cur.best) {
      cur.best = pts
      cur.reason = reason
    }
    acc.set(s.itunesId, cur)
  }

  if (seeds.length) {
    // 1) 전이: 시드 다음에 내가 이어 들은 곡
    const flow = await db.execute<{ track_id: number; n: number }>(sql`
      select track_id, count(*)::int as n from plays
      where user_id = ${user.id} and prev_track_id in ${seeds}
      group by track_id order by n desc limit 30`)
    const flowRows = [...flow]
    const byId = new Map((await summariesByTrackIds(flowRows.map((r) => r.track_id))).map((s) => [s.trackId!, s]))
    for (const r of flowRows) byId.get(r.track_id) && add(byId.get(r.track_id)!, 3 * r.n, 'flow')

    // 2) 같은 아티스트
    const artistIds = [
      ...new Set(
        (await db.select({ artistId: tracks.artistId }).from(tracks).where(inArray(tracks.id, seeds)))
          .map((r) => r.artistId)
          .filter((a): a is number => !!a),
      ),
    ].slice(0, 2)
    for (const artistId of artistIds) {
      try {
        const songs = await attachKnown(await artistSongs(artistId, 15))
        songs.forEach((s, i) => add(s, 1 - i / 20, 'artist'))
      } catch (e) {
        console.warn('[recommend] artist lookup failed:', e instanceof Error ? e.message : e)
      }
    }
  }

  // 3) 차트로 바닥 채우기
  if (acc.size < limit * 2) {
    const country = (CHART_COUNTRIES as readonly string[]).includes(user.settings.chartCountry)
      ? (user.settings.chartCountry as ChartCountry)
      : 'kr'
    try {
      const c = await chart(country, 40, { background: true })
      c.entries.forEach((e, i) => add(e, 0.3 * (1 - i / 50), 'chart'))
    } catch (e) {
      console.warn('[recommend] chart failed:', e instanceof Error ? e.message : e)
    }
  }

  // 제외 목록
  const excluded = new Set<number>([...seeds, ...(opts.exclude ?? [])])
  const recent = await db.execute<{ track_id: number }>(sql`
    select distinct track_id from plays where user_id = ${user.id} and played_at > now() - interval '3 hours'`)
  for (const r of recent) excluded.add(r.track_id)

  // 같은 노래의 다른 발매본(싱글·앨범·리마스터)은 하나로: 제외 목록에 있는 곡의 다른 버전도 뺀다
  const songKey = (t: Pick<TrackSummary, 'title' | 'artist'>) => `${normalize(t.title)}|${normalize(t.artist)}`
  const seen = new Set((await summariesByTrackIds([...excluded])).map(songKey))

  const perArtist = new Map<string, number>()
  const out: Recommendation[] = []
  for (const r of [...acc.values()].sort((a, b) => b.score - a.score)) {
    if (r.s.trackId !== null && excluded.has(r.s.trackId)) continue
    const key = songKey(r.s)
    if (seen.has(key)) continue
    seen.add(key)
    const n = perArtist.get(r.s.artist) ?? 0
    if (n >= 2) continue
    perArtist.set(r.s.artist, n + 1)
    out.push({ ...r.s, score: Math.round(r.score * 100) / 100, reason: r.reason })
    if (out.length >= limit) break
  }
  return out
}

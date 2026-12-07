/**
 * 다음 곡 추천 (키 없음, 외부 추천 API 없이).
 *
 * 점수 = 3 × "이 곡 다음에 내가 이어 들은 곡"(내 plays.prev_track_id 전이)
 *      + 1 × "비슷한 아티스트의 인기곡"(YouTube Music '관련 항목' → iTunes, 장르·분위기가 가까운 가수들)
 *        시드 영상이 비어 오면(가사 영상·재업로드로 매칭된 곡) 그 아티스트의 다른 곡에서 받은 목록 → 같은 아티스트의 다른 영상
 *        → 거꾸로(이 아티스트를 비슷하다고 한 아티스트들). 그래도 없으면 0.5 × "내가 들은 같은 장르 곡"
 *      + 0.9 × "같은 아티스트의 다른 곡"(iTunes, 인기순에 가까움)
 *      + 0.3 × "내 국가 차트"(데이터가 적을 때 바닥을 채움)
 * 장르: 시드와 장르가 같으면 조금 올리고 다르면 내린다 (iTunes primaryGenreName. 내 이어 듣기는 그대로).
 * 제외: 시드, 이미 큐에 있는 곡, 최근 3시간 안에 내가 들은 곡. 아티스트당 최대 2곡.
 * 다른 사람의 재생 기록은 쓰지 않는다 (친구끼리 쓰는 서비스라 누가 뭘 듣는지 드러나므로).
 */
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { sources, tracks } from '../db/schema.ts'
import { attachKnown, summariesByTrackIds, type TrackSummary } from '../library/tracks.ts'
import { artistSongs, artistSongsByName, cachedArtistSongs, type ItunesTrack } from '../sources/itunes.ts'
import { nameVariants, relatedArtists } from '../sources/ytmusic.ts'
import { normalize } from '../match/score.ts'
import type { User } from '../users.ts'
import { chart, CHART_COUNTRIES, type ChartCountry } from './charts.ts'

export interface Recommendation extends TrackSummary {
  score: number
  /** 화면에 보여줄 이유 */
  reason: 'flow' | 'similar' | 'artist' | 'chart'
}

interface Scored {
  s: TrackSummary
  score: number
  reason: Recommendation['reason']
  best: number
  /** 아티스트당 곡 수를 셀 열쇠: iTunes 아티스트 id (한 아티스트 곡인데 한글·영문 표기가 섞여 와도 하나로), 모르면 이름 */
  who: string
}

/** 비슷한 아티스트 몇 명까지 */
const SIMILAR_ARTISTS = 4
/** 추천 한 번에 처음 보는 아티스트를 몇 명까지 iTunes에 물을지 (한 명에 2회. iTunes는 분당 약 20회라 검색 몫을 남긴다) */
const NEW_ARTISTS = 2
/**
 * 비슷한 아티스트 찾기에 쓰는 시간. 넘으면 그때까지 온 것만 쓰고, 늦게 오는 건 캐시만 채운다 (다음 추천부터 바로 쓰임).
 * 자동 재생은 큐 끝 3곡 전에 미리 부르니 몇 초는 괜찮지만, 홈 화면이 이걸 기다린다
 */
const SIMILAR_BUDGET_MS = 3_000

/**
 * 아티스트(iTunes id) → 그 아티스트 곡의 영상에서 받은 비슷한 아티스트 이름들 (메모리, 일주일).
 * 한 곡에서라도 받아 두면 같은 아티스트의 다른 곡(관련 항목이 비어 오는 영상)에도 쓰고,
 * 거꾸로 찾기(누가 이 아티스트를 비슷하다고 했나)에도 쓴다
 */
const similarByArtist = new Map<number, { name: string; names: string[]; at: number }>()
const SIMILAR_MEMORY_MS = 7 * 24 * 60 * 60_000
const SIMILAR_MEMORY_MAX = 2000

function remember(artistId: number, name: string, names: string[]) {
  similarByArtist.delete(artistId)
  if (similarByArtist.size >= SIMILAR_MEMORY_MAX) similarByArtist.delete(similarByArtist.keys().next().value!)
  similarByArtist.set(artistId, { name, names, at: Date.now() })
}

function recalled(artistId: number): string[] | undefined {
  const e = similarByArtist.get(artistId)
  if (!e) return undefined
  if (Date.now() - e.at > SIMILAR_MEMORY_MS) {
    similarByArtist.delete(artistId)
    return undefined
  }
  return e.names
}

/** 이 아티스트를 비슷하다고 한 아티스트들, 그 목록에서 앞에 둔 순으로 (예: 영상이 비어 오는 신인도 선배 그룹 목록엔 있다) */
function namedBy(artist: string): string[] {
  const mine = new Set(nameVariants(artist).map(normalize))
  const hits: { name: string; at: number }[] = []
  for (const [id, e] of similarByArtist) {
    if (!recalled(id)) continue
    const at = e.names.findIndex((n) => nameVariants(n).some((v) => mine.has(normalize(v))))
    if (at >= 0) hits.push({ name: e.name, at })
  }
  return hits.sort((a, b) => a.at - b.at).slice(0, 10).map((h) => h.name)
}

export async function recommend(
  user: User,
  opts: { seeds: number[]; exclude?: number[]; limit?: number },
): Promise<Recommendation[]> {
  const seeds = [...new Set(opts.seeds)].slice(0, 5)
  const limit = opts.limit ?? 10
  const seedRows = seeds.length
    ? await db
        .select({ id: tracks.id, artistId: tracks.artistId, artist: tracks.artist, genre: tracks.genre, videoId: tracks.videoId })
        .from(tracks)
        .where(inArray(tracks.id, seeds))
    : []
  const seedGenres = new Set(seedRows.map((r) => r.genre).filter((g): g is string => !!g))
  /** 시드와 장르가 같으면 조금 위로, 다르면 아래로. 모르면 그대로 */
  const genreFactor = (genre: string | null | undefined) => (!genre || seedGenres.size === 0 ? 1 : seedGenres.has(genre) ? 1.15 : 0.6)

  const acc = new Map<number, Scored>() // key: 곡 키 (itunesId 칸: YouTube 곡은 음수)
  const add = (s: TrackSummary, pts: number, reason: Recommendation['reason'], who = s.artist) => {
    const cur = acc.get(s.itunesId) ?? { s, score: 0, reason, best: 0, who }
    cur.score += pts
    if (pts > cur.best) {
      cur.best = pts
      cur.reason = reason
    }
    acc.set(s.itunesId, cur)
  }
  /** iTunes 곡 목록을 순위대로 점수 매겨 더한다 (top: 1위 점수) */
  const addRanked = async (songs: ItunesTrack[], top: number, reason: Recommendation['reason'], decay: number) => {
    const summaries = await attachKnown(songs)
    summaries.forEach((s, i) => {
      const artistId = songs[i]?.artistId
      add(s, top * Math.max(0, 1 - i / decay) * genreFactor(songs[i]?.genre), reason, artistId ? `#${artistId}` : s.artist)
    })
  }

  if (seeds.length) {
    const seedArtists = new Set(seedRows.map((r) => r.artistId).filter((a): a is number => !!a))
    // 비슷한 아티스트는 오래 걸릴 수 있어 먼저 출발시키고 그동안 나머지를 계산한다
    const similar = similarArtistSongs(seeds, seedRows, seedArtists)

    // 1) 전이: 시드 다음에 내가 이어 들은 곡
    const flow = await db.execute<{ track_id: number; n: number }>(sql`
      select track_id, count(*)::int as n from plays
      where user_id = ${user.id} and prev_track_id in ${seeds}
      group by track_id order by n desc limit 30`)
    const flowRows = [...flow]
    const byId = new Map((await summariesByTrackIds(flowRows.map((r) => r.track_id))).map((s) => [s.trackId!, s]))
    for (const r of flowRows) byId.get(r.track_id) && add(byId.get(r.track_id)!, 3 * r.n, 'flow')

    // 2) 같은 아티스트 (최근 시드 둘)
    const artistIds = [
      ...new Set(seeds.map((id) => seedRows.find((r) => r.id === id)?.artistId).filter((a): a is number => !!a)),
    ].slice(0, 2)
    for (const artistId of artistIds) {
      try {
        await addRanked(await artistSongs(artistId, 15), 0.9, 'artist', 20)
      } catch (e) {
        console.warn('[recommend] artist lookup failed:', e instanceof Error ? e.message : e)
      }
    }

    // 3) 비슷한 아티스트: 순위가 높은 아티스트일수록, 그 아티스트의 인기곡일수록
    const { songs: similarSongs, hadNames } = await similar
    for (const [rank, songs] of similarSongs.entries()) await addRanked(songs.slice(0, 6), 1 - rank * 0.08, 'similar', 12)

    // 3') 비슷한 아티스트를 어디서도 모르면: 내가 들은 곡 중 시드와 장르가 같은 곡 (시드 아티스트 빼고, 많이 들은 순)
    if (!hadNames && seedGenres.size) {
      const notSeed = seedArtists.size ? sql`and (t.artist_id is null or t.artist_id not in ${[...seedArtists]})` : sql``
      const rows = [
        ...(await db.execute<{ track_id: number; artist_id: number | null }>(sql`
          select p.track_id, t.artist_id from plays p join tracks t on t.id = p.track_id
          where p.user_id = ${user.id} and t.genre in ${[...seedGenres]} ${notSeed}
          group by p.track_id, t.artist_id order by count(*) desc, max(p.played_at) desc limit 30`)),
      ]
      const byTrack = new Map((await summariesByTrackIds(rows.map((r) => r.track_id))).map((s) => [s.trackId!, s]))
      rows.forEach((r, i) => {
        const s = byTrack.get(r.track_id)
        if (s) add(s, 0.5 * (1 - i / 30), 'similar', r.artist_id ? `#${r.artist_id}` : s.artist)
      })
    }
  }

  // 4) 차트로 바닥 채우기
  if (acc.size < limit * 2) {
    const country = (CHART_COUNTRIES as readonly string[]).includes(user.settings.chartCountry)
      ? (user.settings.chartCountry as ChartCountry)
      : 'kr'
    try {
      const c = await chart(country, 40, { background: true })
      c.entries.forEach((e, i) => add(e, 0.3 * (1 - i / 50) * genreFactor(e.genre), 'chart'))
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
    const n = perArtist.get(r.who) ?? 0
    if (n >= 2) continue
    perArtist.set(r.who, n + 1)
    out.push({ ...r.s, score: Math.round(r.score * 100) / 100, reason: r.reason })
    if (out.length >= limit) break
  }
  return out
}

/**
 * 최근 시드 둘의 영상 → YouTube Music의 비슷한 아티스트 → iTunes 아티스트의 인기곡 (아티스트 순위대로).
 * 시간 예산(SIMILAR_BUDGET_MS) 안에 온 아티스트만 쓴다. 실패한 재료는 빼고 계산한다
 */
async function similarArtistSongs(
  seeds: number[],
  seedRows: { id: number; artistId: number | null; artist: string; videoId: string | null }[],
  seedArtists: Set<number>,
): Promise<{ songs: ItunesTrack[][]; hadNames: boolean }> {
  const deadline = Date.now() + SIMILAR_BUDGET_MS
  const inTime = <T>(p: Promise<T>, fallback: T): Promise<T> =>
    Promise.race([
      p.catch((e) => {
        console.warn('[recommend] similar failed:', e instanceof Error ? e.message : e)
        return fallback
      }),
      new Promise<T>((done) => setTimeout(() => done(fallback), Math.max(0, deadline - Date.now()))),
    ])

  // 시드 영상: iTunes 곡은 매칭된 영상(sources), YouTube 곡은 그 영상
  const recentSeeds = seeds.slice(0, 2)
  const matched = new Map(
    (await db.select({ trackId: sources.trackId, videoId: sources.videoId }).from(sources).where(inArray(sources.trackId, recentSeeds))).map((r) => [
      r.trackId,
      r.videoId,
    ]),
  )
  /** 시드 하나 → 비슷한 아티스트 이름들: 그 곡 영상 → 그 아티스트로 기억해 둔 목록 → 같은 아티스트의 다른 영상 → 거꾸로 */
  const namesOf = async (seed: (typeof seedRows)[number]): Promise<string[]> => {
    const videoId = matched.get(seed.id) ?? seed.videoId
    if (videoId) {
      const names = await inTime(relatedArtists(videoId), [])
      if (names.length) {
        if (seed.artistId) remember(seed.artistId, seed.artist, names)
        return names
      }
    }
    if (!seed.artistId) return []
    const known = recalled(seed.artistId)
    if (known) return known
    const others = await db
      .select({ videoId: sources.videoId })
      .from(sources)
      .innerJoin(tracks, eq(tracks.id, sources.trackId))
      .where(and(eq(tracks.artistId, seed.artistId), ne(sources.trackId, seed.id)))
      .limit(2)
    for (const o of others) {
      const names = await inTime(relatedArtists(o.videoId), [])
      if (names.length) {
        remember(seed.artistId, seed.artist, names)
        return names
      }
    }
    return namedBy(seed.artist)
  }
  const seedsInOrder = recentSeeds.map((id) => seedRows.find((r) => r.id === id)).filter((r) => !!r)

  // 두 시드의 목록을 번갈아 합친다 (둘 다 비슷하다고 한 아티스트가 위로)
  const lists = await Promise.all(seedsInOrder.map(namesOf))
  const names: string[] = []
  for (let i = 0; i < 10; i++) for (const l of lists) if (l[i] && !names.includes(l[i]!)) names.push(l[i]!)
  if (!names.length) return { songs: [], hadNames: false }
  const picked = names.slice(0, SIMILAR_ARTISTS + 2) // 시드 본인·못 찾는 이름이 섞일 수 있어 조금 넉넉히

  // 이름 → 그 아티스트의 곡. 처음 보는 이름은 iTunes 요청이 2회 들어서 한 번에 NEW_ARTISTS명까지만 새로 묻는다
  // (나머지는 다음 추천 때. 한 번 알아본 이름은 하루 동안 공짜). 'AKMU (악뮤)'처럼 두 표기면 앞에서부터
  let fresh = 0
  const lookups = picked.map((name) => {
    const vs = nameVariants(name)
    for (const v of vs) {
      const c = cachedArtistSongs(v)
      if (c) return Promise.resolve(c)
    }
    const unknown = vs.filter((v) => cachedArtistSongs(v) === undefined)
    if (!unknown.length || fresh >= NEW_ARTISTS) return Promise.resolve(null)
    fresh++
    return inTime(
      (async () => {
        for (const v of unknown) {
          const found = await artistSongsByName(v)
          if (found) return found
        }
        return null
      })(),
      null,
    )
  })
  const found = await Promise.all(lookups)
  const out: ItunesTrack[][] = []
  const used = new Set<number>()
  for (const f of found) {
    if (!f || seedArtists.has(f.artistId) || used.has(f.artistId) || !f.songs.length) continue
    used.add(f.artistId)
    out.push(f.songs)
    if (out.length >= SIMILAR_ARTISTS) break
  }
  return { songs: out, hadNames: true }
}

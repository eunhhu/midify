/**
 * 다음 곡 추천 (키 없음, 외부 추천 API 없이). 다른 사람의 재생 기록은 쓰지 않는다 (친구끼리 쓰는 서비스라 누가 뭘 듣는지 드러나므로).
 *
 * 후보와 점수 (이유 = 가장 크게 더한 재료):
 *   flow    3 × "이 곡 다음에 내가 이어 들은 곡"(plays.prev_track_id 전이, 넘긴 곡은 빼고)
 *           + 1.5 × "같은 세션(앞뒤 30분)에 내가 함께 들은 곡" (시드 뒤에 들은 곡일수록, 최근일수록 크게. 3까지)
 *   similar 1 × "비슷한 아티스트의 인기곡"(YouTube Music '관련 항목' → iTunes, 장르·분위기가 가까운 가수들)
 *             시드 영상이 비어 오면(가사 영상·재업로드로 매칭된 곡) 그 아티스트의 다른 곡에서 받은 목록 → 같은 아티스트의 다른 영상
 *             → 거꾸로(이 아티스트를 비슷하다고 한 아티스트들). 그래도 없으면 0.5 × "내가 들은 같은 장르 곡"
 *           + 0.45 × "내가 즐겨 듣는 곡 중 시드와 장르가 같은 곡"
 *   artist  0.9 × "같은 아티스트의 다른 곡"(iTunes, 인기순에 가까움) + 0.7 × "내가 즐겨 듣는 시드 아티스트 곡"
 *   chart   0.3 × "내 국가 차트"(데이터가 적을 때 바닥을 채움)
 * 곱하기:
 *   장르: 시드와 장르가 같으면 조금 올리고 다르면 내린다 (iTunes primaryGenreName)
 *   취향: 내 재생·좋아요로 잰 아티스트(0.4~1.6배)·장르(0.75~1.25배) 선호. 최근일수록 크게 (반감기 30일, 좋아요 180일)
 *   넘김: 30초~절반만 듣고 넘긴 곡은 내리고(요즘 두어 번 넘겼으면 0.25배, 한 번이면 조금), 자주 넘긴 아티스트는 취향에서 깎는다
 *         (30초 안에 넘기면 서버가 기록하지 않는다: library.ts MIN_LISTEN_SEC)
 *   새 발매: 90일 안에 나온 곡은 조금 위로 (이미 받은 iTunes 결과의 발매일만 본다. 추가 요청 없음)
 * 고르기: 점수순으로 하나씩 고르되 아티스트당 2곡. 이미 고른 아티스트는 조금 덜, 지금 큐 끝에 몰린 아티스트(10곡 중 셋 이상)와
 *   자동 재생이 최근에 붙였던 곡도 덜. 앞에서부터 세어 들어 본 곡이 '내가 요즘 새 곡을 듣는 비율'만큼만 (50~80%,
 *   시드와 장르가 맞고 넘긴 적 없는 새 곡이 남아 있으면).
 * 제외: 시드, 이미 큐에 있는 곡, 최근 3시간 안에 내가 들은 곡.
 * 신호마다 스위치가 있다 (tuning): 평가(test/eval)가 끄고 켜며 비교한다.
 */
import { and, eq, inArray, ne, type SQL, sql } from 'drizzle-orm'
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

/** 신호 스위치 (기본 모두 켬). 평가 스크립트가 하나씩 끄고 켜며 비교한다 */
export const tuning = {
  /** 같은 세션(앞뒤 30분)에 함께 들은 곡 → flow. 전이(flow)에서 넘긴 곡 빼기도 skips와 함께 */
  session: true,
  /** 내 취향(아티스트·장르 선호, 최근일수록 크게)을 점수에 곱한다 */
  profile: true,
  /** 30초~절반만 듣고 넘긴 곡·아티스트를 내린다 */
  skips: true,
  /** 내가 즐겨 듣는 곡 중 시드와 아티스트·장르가 같은 곡을 후보로 */
  familiar: true,
  /** 들어 본 곡이 앞쪽에서 내 요즘 비율(familiarMaxOf)을 넘지 않게 (새 곡이 남아 있으면) */
  mix: true,
  /** 같은 아티스트가 몰리지 않게 다시 고르기 + 큐 끝 아티스트·자동 재생이 최근 붙인 곡은 덜 */
  diversity: true,
  /** 최근 발매를 조금 위로 */
  fresh: true,
}

interface Scored {
  s: TrackSummary
  score: number
  reason: Recommendation['reason']
  best: number
  /** 아는 만큼: iTunes 결과·DB에서 채운다 */
  artistId: number | null
  genre: string | null
  released: string | null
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
 * 들어 본 곡이 추천 앞쪽에서 넘지 않을 비율: 내가 최근 30일에 새 곡을 들은 비율에 맞춘다 (새 곡을 많이 듣는 사람은 새 곡을 더).
 * 그래도 들어 본 곡은 절반~80% 사이로. 기록이 적으면 60%
 */
const familiarMaxOf = (newRate: number | null) => (newRate === null ? 0.6 : Math.min(0.8, Math.max(0.5, 1 - newRate)))
/** 새 발매로 칠 기간 */
const FRESH_DAYS = 90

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

/** 아티스트를 하나로 세는 열쇠: iTunes 아티스트 id (한글·영문 표기가 섞여 와도 하나로), 모르면 이름 */
const artistKey = (artistId: number | null | undefined, artist: string) => (artistId ? `#${artistId}` : `n:${normalize(artist)}`)

/** 끝까지(또는 60% 넘게) 들은 재생 / 30초~절반만 듣고 넘긴 재생 (곡 길이를 모르면 2분 · 75초로) */
const LISTENED = sql`(p.completed or (t.duration_ms > 0 and p.listened_sec * 1000 >= 0.6 * t.duration_ms) or (t.duration_ms is null and p.listened_sec >= 120))`
const SKIPPED = sql`(not p.completed and ((t.duration_ms > 0 and p.listened_sec * 1000 < 0.5 * t.duration_ms) or (t.duration_ms is null and p.listened_sec < 75)))`

/** 내 기록으로 본 취향 (곡·아티스트·장르) */
interface Taste {
  /** 곡별: 들은 정도(pos)·넘긴 정도(neg), 최근일수록 크게. 좋아요는 fav에 더한다 */
  track: Map<number, { pos: number; neg: number; fav: number; artistId: number | null; artist: string; genre: string | null }>
  /** 아티스트 열쇠(#id와 n:이름 둘 다) → 들은 정도·넘긴 정도 */
  artist: Map<string, { pos: number; neg: number }>
  /** 장르 → 들은 정도가 전체에서 차지하는 비율 */
  genreShare: Map<string, number>
  /** 최근 30일 재생 중 처음 들은 곡 비율 (재생이 20번 안 되면 null) */
  newRate: number | null
}

const LN2 = Math.LN2

async function tasteOf(userId: number, nowSql: SQL, before: (col?: SQL) => SQL): Promise<Taste> {
  const [played, liked] = await Promise.all([
    db.execute<{ track_id: number; artist_id: number | null; artist: string; genre: string | null; pos: number; neg: number; first_age: number; n30: number }>(sql`
      select t.id as track_id, t.artist_id, t.artist, t.genre,
        coalesce(sum(exp(-age * ${LN2 / 30})) filter (where listened), 0)::float8 as pos,
        coalesce(sum(exp(-age * ${LN2 / 30})) filter (where skipped), 0)::float8 as neg,
        max(age)::float8 as first_age, count(*) filter (where age <= 30)::int as n30
      from (
        select p.track_id, extract(epoch from (${nowSql} - p.played_at)) / 86400.0 as age, ${LISTENED} as listened, ${SKIPPED} as skipped
        from plays p join tracks t on t.id = p.track_id
        where p.user_id = ${userId} and p.played_at > ${nowSql} - interval '365 days' ${before(sql`p.played_at`)}
      ) x join tracks t on t.id = x.track_id
      group by t.id`),
    db.execute<{ track_id: number; artist_id: number | null; artist: string; genre: string | null; age: number }>(sql`
      select t.id as track_id, t.artist_id, t.artist, t.genre, extract(epoch from (${nowSql} - l.created_at)) / 86400.0 as age
      from likes l join tracks t on t.id = l.track_id
      where l.user_id = ${userId} ${before(sql`l.created_at`)}`),
  ])
  const taste: Taste = { track: new Map(), artist: new Map(), genreShare: new Map(), newRate: null }
  const genre = new Map<string, number>()
  const bump = (r: { track_id: number; artist_id: number | null; artist: string; genre: string | null }, pos: number, neg: number, fav: number) => {
    const t = taste.track.get(r.track_id) ?? { pos: 0, neg: 0, fav: 0, artistId: r.artist_id, artist: r.artist, genre: r.genre }
    t.pos += pos
    t.neg += neg
    t.fav += fav
    taste.track.set(r.track_id, t)
    for (const k of new Set([artistKey(r.artist_id, r.artist), artistKey(null, r.artist)])) {
      const a = taste.artist.get(k) ?? { pos: 0, neg: 0 }
      a.pos += pos + fav
      a.neg += neg
      taste.artist.set(k, a)
    }
    if (r.genre) genre.set(r.genre, (genre.get(r.genre) ?? 0) + pos + fav)
  }
  let plays30 = 0
  let new30 = 0
  for (const r of played) {
    bump(r, r.pos, r.neg, 0)
    plays30 += r.n30
    if (r.first_age <= 30) new30++ // 1년 안에서 처음 들은 게 최근 30일
  }
  if (plays30 >= 20) taste.newRate = new30 / plays30
  // 좋아요는 들은 것보다 강한 신호: 2배, 오래 간다 (반감기 180일)
  for (const r of liked) bump(r, 0, 0, 2 * Math.exp(-Math.max(0, r.age) * (LN2 / 180)))
  const total = [...genre.values()].reduce((a, b) => a + b, 0)
  if (total > 0) for (const [g, v] of genre) taste.genreShare.set(g, v / total)
  return taste
}

/** 내가 즐겨 듣는 정도 (들은 정도 + 좋아요) */
const favOf = (t: { pos: number; neg: number; fav: number }) => t.pos + t.fav

/**
 * 자동 재생이 최근에 붙인 곡 (사용자별, 메모리, 사흘): 다음 날 같은 시드에서 같은 곡만 또 붙지 않게 조금 덜.
 * autofill.ts가 붙인 뒤 기록하고 avoid로 넘긴다
 */
const autoAdded = new Map<number, Map<number, number>>()
const AUTO_MEMORY_MS = 3 * 86_400_000

export function rememberAutoAdded(userId: number, keys: number[]) {
  const m = autoAdded.get(userId) ?? new Map<number, number>()
  for (const k of keys) {
    m.delete(k)
    m.set(k, Date.now())
  }
  while (m.size > 300) m.delete(m.keys().next().value!)
  autoAdded.set(userId, m)
}

export function recentlyAutoAdded(userId: number): number[] {
  const m = autoAdded.get(userId)
  if (!m) return []
  for (const [k, at] of m) if (Date.now() - at > AUTO_MEMORY_MS) m.delete(k)
  return [...m.keys()]
}

export async function recommend(
  user: User,
  opts: {
    seeds: number[]
    exclude?: number[]
    limit?: number
    /** 지금 큐 끝 곡들 (trackId): 이 곡들 아티스트는 덜 (자동 재생이 한 아티스트로만 흘러가지 않게) */
    recent?: number[]
    /** 덜 추천할 곡 키 (자동 재생이 최근에 붙였던 곡) */
    avoid?: number[]
    /** 이 시각 전의 내 기록만 본다 (평가 스크립트가 지난 시점을 재현할 때). 기본: 지금 */
    asOf?: Date
  },
): Promise<Recommendation[]> {
  const seeds = [...new Set(opts.seeds)].slice(0, 5)
  const limit = opts.limit ?? 10
  /** 기준 시각: 평가용 asOf가 있으면 그 전 기록만, 없으면 DB의 지금 (방금 기록된 곡도 빠짐없이) */
  const asOf = opts.asOf?.toISOString()
  const before = (col = sql`played_at`) => (asOf ? sql`and ${col} < ${asOf}::timestamptz` : sql``)
  const nowSql = asOf ? sql`${asOf}::timestamptz` : sql`now()`
  const nowMs = opts.asOf?.getTime() ?? Date.now()
  const seedRows = seeds.length
    ? await db
        .select({ id: tracks.id, artistId: tracks.artistId, artist: tracks.artist, genre: tracks.genre, videoId: tracks.videoId })
        .from(tracks)
        .where(inArray(tracks.id, seeds))
    : []
  const seedGenres = new Set(seedRows.map((r) => r.genre).filter((g): g is string => !!g))
  /** 시드와 장르가 같으면 조금 위로, 다르면 아래로. 모르면 그대로 */
  const genreFactor = (genre: string | null | undefined) => (!genre || seedGenres.size === 0 ? 1 : seedGenres.has(genre) ? 1.15 : 0.6)
  const useTaste = tuning.profile || tuning.skips || tuning.familiar || tuning.mix
  // 취향은 다른 재료와 같이 출발시킨다. 실패하면 취향 없이 (점수에 곱하지 않음)
  const tasteP = useTaste
    ? tasteOf(user.id, nowSql, before).catch((e) => {
        console.warn('[recommend] taste failed:', e instanceof Error ? e.message : e)
        return null
      })
    : null

  const acc = new Map<number, Scored>() // key: 곡 키 (itunesId 칸: YouTube 곡은 음수)
  const add = (s: TrackSummary, pts: number, reason: Recommendation['reason'], meta: Partial<Pick<Scored, 'artistId' | 'genre' | 'released'>> = {}) => {
    const cur = acc.get(s.itunesId) ?? { s, score: 0, reason, best: 0, artistId: null, genre: null, released: null }
    cur.score += pts
    if (pts > cur.best) {
      cur.best = pts
      cur.reason = reason
    }
    cur.artistId ??= meta.artistId ?? null
    cur.genre ??= meta.genre ?? null
    cur.released ??= meta.released ?? null
    acc.set(s.itunesId, cur)
  }
  /** iTunes 곡 목록을 순위대로 점수 매겨 더한다 (top: 1위 점수) */
  const addRanked = async (songs: ItunesTrack[], top: number, reason: Recommendation['reason'], decay: number) => {
    const summaries = await attachKnown(songs)
    summaries.forEach((s, i) => {
      const t = songs[i]
      add(s, top * Math.max(0, 1 - i / decay) * genreFactor(t?.genre), reason, { artistId: t?.artistId, genre: t?.genre, released: t?.releaseDate })
    })
  }
  /** DB 곡(trackId)에 점수를 더한다 */
  const addTracks = async (list: { trackId: number; pts: number }[], reason: Recommendation['reason']) => {
    const byId = new Map((await summariesByTrackIds(list.map((r) => r.trackId))).map((s) => [s.trackId!, s]))
    for (const r of list) {
      const s = byId.get(r.trackId)
      if (s) add(s, r.pts, reason)
    }
  }

  if (seeds.length) {
    const seedArtists = new Set(seedRows.map((r) => r.artistId).filter((a): a is number => !!a))
    // 비슷한 아티스트는 오래 걸릴 수 있어 먼저 출발시키고 그동안 나머지를 계산한다
    const similar = similarArtistSongs(seeds, seedRows, seedArtists)

    // 1) 전이: 시드 다음에 내가 이어 들은 곡 (넘긴 곡은 이어 들은 게 아니다)
    const notSkipped = tuning.skips ? sql`and not ${SKIPPED}` : sql``
    const flow = await db.execute<{ track_id: number; n: number }>(sql`
      select p.track_id, count(*)::int as n from plays p join tracks t on t.id = p.track_id
      where p.user_id = ${user.id} and p.prev_track_id in ${seeds} ${before(sql`p.played_at`)} ${notSkipped}
      group by p.track_id order by n desc limit 30`)
    await addTracks([...flow].map((r) => ({ trackId: r.track_id, pts: 3 * r.n })), 'flow')

    // 1') 같은 세션: 시드를 들은 때 앞뒤 30분 안에 끝까지 들은 곡. 시드 뒤가 앞보다, 가까울수록, 최근일수록 크게.
    //     최근 시드일수록 크게 (자동 재생 시드는 큐 끝부터)
    if (tuning.session) {
      const co = await db.execute<{ seed: number; track_id: number; w: number }>(sql`
        with s as (
          select track_id as seed, played_at from plays
          where user_id = ${user.id} and track_id in ${seeds} ${before()}
          order by played_at desc limit 300
        )
        select s.seed, p.track_id, sum(
          exp(-abs(extract(epoch from (p.played_at - s.played_at))) / 1200.0)
          * case when p.played_at > s.played_at then 1.0 else 0.5 end
          * exp(-extract(epoch from (${nowSql} - p.played_at)) / 86400.0 * ${LN2 / 60})
        )::float8 as w
        from s
        join plays p on p.user_id = ${user.id} and p.track_id <> s.seed
          and p.played_at between s.played_at - interval '30 minutes' and s.played_at + interval '30 minutes'
          ${before(sql`p.played_at`)}
        join tracks t on t.id = p.track_id
        where ${LISTENED}
        group by s.seed, p.track_id`)
      const total = new Map<number, number>()
      for (const r of co) {
        const seedWeight = 1 / (1 + 0.5 * seeds.indexOf(r.seed))
        total.set(r.track_id, (total.get(r.track_id) ?? 0) + seedWeight * r.w)
      }
      await addTracks(
        [...total].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([trackId, w]) => ({ trackId, pts: 1.5 * Math.min(w, 3) })),
        'flow',
      )
    }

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

    // 2') 내가 즐겨 듣는 곡 중 시드 아티스트 곡(artist)·시드와 장르가 같은 곡(similar)
    const taste = tasteP ? await tasteP : null
    if (tuning.familiar && taste) {
      const seedNames = new Set(seedRows.map((r) => artistKey(null, r.artist)))
      const favs = [...taste.track]
        .filter(([, t]) => favOf(t) >= 1 && !(tuning.skips && t.neg > t.pos))
        .sort((a, b) => favOf(b[1]) - favOf(a[1]))
      const sameArtist: { trackId: number; pts: number }[] = []
      const sameGenre: { trackId: number; pts: number }[] = []
      for (const [trackId, t] of favs) {
        const strength = Math.min(1, favOf(t) / 3)
        if ((t.artistId && seedArtists.has(t.artistId)) || seedNames.has(artistKey(null, t.artist))) {
          if (sameArtist.length < 20) sameArtist.push({ trackId, pts: 0.7 * strength })
        } else if (t.genre && seedGenres.has(t.genre) && sameGenre.length < 30) sameGenre.push({ trackId, pts: 0.45 * strength })
      }
      await addTracks(sameArtist, 'artist')
      await addTracks(sameGenre, 'similar')
    }

    // 3) 비슷한 아티스트: 순위가 높은 아티스트일수록, 그 아티스트의 인기곡일수록
    const { songs: similarSongs, hadNames } = await similar
    for (const [rank, songs] of similarSongs.entries()) await addRanked(songs.slice(0, 6), 1 - rank * 0.08, 'similar', 12)

    // 3') 비슷한 아티스트를 어디서도 모르면: 내가 들은 곡 중 시드와 장르가 같은 곡 (시드 아티스트 빼고, 많이 들은 순)
    if (!hadNames && seedGenres.size) {
      const notSeed = seedArtists.size ? sql`and (t.artist_id is null or t.artist_id not in ${[...seedArtists]})` : sql``
      const rows = [
        ...(await db.execute<{ track_id: number }>(sql`
          select p.track_id from plays p join tracks t on t.id = p.track_id
          where p.user_id = ${user.id} ${before(sql`p.played_at`)} and t.genre in ${[...seedGenres]} ${notSeed}
          group by p.track_id order by count(*) desc, max(p.played_at) desc limit 30`)),
      ]
      await addTracks(rows.map((r, i) => ({ trackId: r.track_id, pts: 0.5 * (1 - i / 30) })), 'similar')
    }
  }

  // 4) 차트로 바닥 채우기
  if (acc.size < limit * 2) {
    const country = (CHART_COUNTRIES as readonly string[]).includes(user.settings.chartCountry)
      ? (user.settings.chartCountry as ChartCountry)
      : 'kr'
    try {
      const c = await chart(country, 40, { background: true })
      c.entries.forEach((e, i) => add(e, 0.3 * (1 - i / 50) * genreFactor(e.genre), 'chart', { genre: e.genre, released: e.releaseDate }))
    } catch (e) {
      console.warn('[recommend] chart failed:', e instanceof Error ? e.message : e)
    }
  }

  // 제외 목록
  const excluded = new Set<number>([...seeds, ...(opts.exclude ?? [])])
  const recent = await db.execute<{ track_id: number }>(sql`
    select distinct track_id from plays
    where user_id = ${user.id} and played_at > ${nowSql} - interval '3 hours' ${before()}`)
  for (const r of recent) excluded.add(r.track_id)

  // DB에 있는 곡은 아티스트 id·장르를 DB에서 채운다 (전이·차트 후보는 이름만 알고 온다) + 큐 끝 곡들의 아티스트
  const queueTail = (opts.recent ?? []).slice(-10)
  const needMeta = [...acc.values()].filter((c) => c.s.trackId !== null && (c.artistId === null || c.genre === null)).map((c) => c.s.trackId!)
  const metaRows = needMeta.length || queueTail.length
    ? await db
        .select({ id: tracks.id, artistId: tracks.artistId, artist: tracks.artist, genre: tracks.genre })
        .from(tracks)
        .where(inArray(tracks.id, [...new Set([...needMeta, ...queueTail])]))
    : []
  const meta = new Map(metaRows.map((r) => [r.id, r]))
  for (const c of acc.values()) {
    const m = c.s.trackId !== null ? meta.get(c.s.trackId) : undefined
    if (!m) continue
    c.artistId ??= m.artistId
    c.genre ??= m.genre
  }

  // 같은 노래의 다른 발매본(싱글·앨범·리마스터)은 하나로: 제외 목록에 있는 곡의 다른 버전도 뺀다
  const songKey = (t: Pick<TrackSummary, 'title' | 'artist'>) => `${normalize(t.title)}|${normalize(t.artist)}`
  const seen = new Set((await summariesByTrackIds([...excluded])).map(songKey))

  // 곱하기: 취향 · 넘김 · 새 발매
  const taste = tasteP ? await tasteP : null
  const who = (c: Scored) => artistKey(c.artistId, c.s.artist)
  const factor = (c: Scored) => {
    let f = 1
    if (taste) {
      const a = taste.artist.get(who(c)) ?? taste.artist.get(artistKey(null, c.s.artist))
      if (a) {
        // 아티스트 선호: 들은 만큼 위로, 넘긴 만큼 아래로 (0.4~1.6배). 취향을 끄면 넘긴 쪽만
        const v = (tuning.profile ? a.pos : 0) - (tuning.skips ? 1.5 * a.neg : 0)
        f *= 1 + 0.6 * Math.tanh((tuning.profile ? v : Math.min(0, v)) / 4)
      }
      if (tuning.profile && c.genre && taste.genreShare.size) f *= 0.75 + 0.5 * Math.min(1, 3 * (taste.genreShare.get(c.genre) ?? 0))
      const t = c.s.trackId !== null ? taste.track.get(c.s.trackId) : undefined
      if (tuning.skips && t && t.neg > 0) {
        // 이 곡을 넘긴 적이 있다: 요즘 두어 번 넘겼고 들은 것보다 많으면 크게, 아니면 조금
        // (한 번은 앱을 닫거나 다른 곡을 고른 것일 수도 있다)
        f *= t.neg > t.pos + t.fav && t.neg >= 1.5 ? 0.25 : 1 - (0.4 * t.neg) / (t.pos + t.fav + t.neg)
      }
    }
    if (tuning.fresh && c.released) {
      const days = (nowMs - Date.parse(c.released)) / 86_400_000
      if (days >= 0 && days <= FRESH_DAYS) f *= 1.2
    }
    return f
  }
  /** 들어 본 곡이 앞쪽에서 넘지 않을 비율 */
  const familiarMax = familiarMaxOf(taste?.newRate ?? null)
  /** 들어 본 곡 (들었거나 좋아요) */
  const familiar = (c: Scored) => {
    const t = c.s.trackId !== null ? taste?.track.get(c.s.trackId) : undefined
    return !!t && t.pos + t.fav > 0
  }
  /**
   * 비율 때문에 들어 본 곡 대신 앞에 끼울 새 곡: 차트로 바닥을 채운 곡이 아니고, 시드와 장르가 맞고(모르면 괜찮다), 넘긴 적 없는 곡.
   * 이런 곡이 없으면 끼우지 않는다 (아무 곡이나 끼우면 자동 재생 셋째 곡이 엉뚱해진다)
   */
  const goodNew = (c: Scored) => {
    if (familiar(c) || c.reason === 'chart') return false
    if (c.genre && seedGenres.size && !seedGenres.has(c.genre)) return false
    const t = c.s.trackId !== null ? taste?.track.get(c.s.trackId) : undefined
    return !t || t.neg === 0
  }

  const cands: (Scored & { final: number; who: string })[] = []
  for (const c of [...acc.values()].map((c) => ({ ...c, final: c.score * factor(c), who: who(c) })).sort((a, b) => b.final - a.final)) {
    if (c.s.trackId !== null && excluded.has(c.s.trackId)) continue
    const key = songKey(c.s)
    if (seen.has(key)) continue
    seen.add(key)
    cands.push(c)
  }

  // 고르기: 점수순으로 하나씩. 다양성을 켜면 이미 고른 것과 겹치는 만큼 덜어 가며
  const tailArtists = new Map<string, number>()
  for (const id of queueTail) {
    const m = meta.get(id)
    if (m) tailArtists.set(artistKey(m.artistId, m.artist), (tailArtists.get(artistKey(m.artistId, m.artist)) ?? 0) + 1)
  }
  const avoid = new Set(opts.avoid ?? [])
  const perArtist = new Map<string, number>()
  const taken = new Set<number>()
  let familiarCount = 0
  const capFamiliar = tuning.mix && !!taste
  const out: Recommendation[] = []
  while (out.length < limit) {
    // 앞에서 k곡 중 들어 본 곡은 ⌈k × 비율⌉까지 (부동소수 오차로 한 칸 더 열리지 않게 조금 깎는다)
    const famRoom = familiarCount + 1 <= Math.ceil((out.length + 1) * familiarMax - 1e-9)
    const newLeft = capFamiliar && !famRoom && cands.some((c, i) => !taken.has(i) && (perArtist.get(c.who) ?? 0) < 2 && goodNew(c))
    let best = -1
    let bestScore = -Infinity
    for (const [i, c] of cands.entries()) {
      if (taken.has(i) || (perArtist.get(c.who) ?? 0) >= 2) continue
      if (newLeft && !goodNew(c)) continue
      let v = c.final
      if (tuning.diversity) {
        // 장르는 덜지 않는다: 한 번 들을 때 분위기가 이어지는 게 자연스럽다 (시드와 같은 장르를 올리는 것도 그래서)
        v *= 0.85 ** (perArtist.get(c.who) ?? 0)
        // 큐 끝 10곡에 같은 아티스트가 셋 이상이면 (한 아티스트로만 흘러가는 중) 그 아티스트는 덜
        v *= 0.8 ** Math.max(0, (tailArtists.get(c.who) ?? 0) - 2)
        if (avoid.has(c.s.itunesId)) v *= 0.5
      }
      if (v > bestScore) {
        bestScore = v
        best = i
      }
      // 다양성을 끄면 점수순 그대로라 첫 후보가 답
      if (!tuning.diversity && !newLeft) break
    }
    if (best < 0) break
    const c = cands[best]!
    taken.add(best)
    perArtist.set(c.who, (perArtist.get(c.who) ?? 0) + 1)
    if (familiar(c)) familiarCount++
    out.push({ ...c.s, score: Math.round(c.final * 100) / 100, reason: c.reason })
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

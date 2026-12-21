/**
 * 다음 곡 추천 (키 없음). 우리 서비스의 다른 사람 재생 기록은 쓰지 않는다 (친구끼리 쓰는 서비스라 누가 뭘 듣는지 드러나므로).
 * 바깥 추천은 둘: YouTube Music '비슷한 아티스트', Deezer '아티스트 라디오'(그 아티스트를 듣는 사람들이 함께 듣는 곡). 둘 다 아티스트 이름만 보낸다.
 *
 * 후보와 점수 (이유 = 가장 크게 더한 재료):
 *   flow    3 × "이 곡 다음에 내가 이어 들은 곡"(plays.prev_track_id 전이, 넘긴 곡은 빼고)
 *           + 1.5 × "같은 세션(앞뒤 30분)에 내가 함께 들은 곡" (시드 뒤에 들은 곡일수록, 최근일수록 크게. 3까지)
 *   similar 1 × "비슷한 아티스트의 인기곡"(YouTube Music '관련 항목' → iTunes, 장르·분위기가 가까운 가수들)
 *             시드 영상이 비어 오면(가사 영상·재업로드로 매칭된 곡) 그 아티스트의 다른 곡에서 받은 목록 → 같은 아티스트의 다른 영상
 *             → 거꾸로(이 아티스트를 비슷하다고 한 아티스트들). 그래도 없으면 0.5 × "내가 들은 같은 장르 곡"
 *           + 0.35 × "Deezer 라디오에 나온 무게"(최근 시드 셋의 라디오 1 · 그 비슷한 아티스트 라디오 0.3, 2까지) × Deezer 인기 0.6~1
 *             (discover/radio.ts)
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
import { blockedUploads } from '../library/uploads.ts'
import { db } from '../db/client.ts'
import { sources, tracks } from '../db/schema.ts'
import { attachKnown, summariesByTrackIds, type TrackSummary } from '../library/tracks.ts'
import { RateLimitedError, type TakeOptions } from '../sources/http.ts'
import { artistSongs, artistSongsByName, BACKGROUND, CACHE_ONLY, cachedArtistSongs, type ItunesTrack, loadItunesCache, localizeTracks, SPARE, WARM } from '../sources/itunes.ts'
import { nameVariants, relatedArtists } from '../sources/ytmusic.ts'
import { normalize } from '../match/score.ts'
import type { User } from '../users.ts'
import { chart, CHART_COUNTRIES, type ChartCountry } from './charts.ts'
import { allowedFamilies, type Family, familyOf } from './genre.ts'
import { quickSkipped } from './autoplay-memory.ts'
import { type RadioHits, radioSongs } from './radio.ts'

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
  /**
   * 흐름 관문: 지금 흐름(시드)과 먼 곡(감성 힙합 → 메탈, 리듬 게임 곡 → 걸그룹)은 가까운 후보가 하나도 없을 때 한 곡만.
   * 내 기록(flow)에서 온 후보도 똑같이 거른다. 멀다 = 장르 묶음(discover/genre.ts)이 먼 곡: 곡 하나가 아니라 아티스트 전체에
   * 가장 많이 붙은 묶음으로, 모르면 내가 앞뒤 30분 안에 함께 들은 곡들의 장르로
   */
  genreGate: true,
  /**
   * 내 기록에서 온 점수(전이·세션·즐겨 듣는 곡)에도 지금 흐름(시드) 장르를 곱한다: 같은 묶음 1.15 · 가까운 묶음 0.85 · 먼 묶음 0.6.
   * 비슷한 아티스트·차트 점수에 붙던 것과 같은 모양. 끄면 기록 점수는 장르를 보지 않는다
   */
  context: true,
  /** Deezer 아티스트 라디오 (discover/radio.ts): 시드 아티스트를 듣는 사람들이 함께 듣는 곡 → similar */
  radio: true,
  /**
   * 자동 재생이 붙인 곡을 들은 재생(plays.viaAutoplay)은 전이 · 같은 세션 기록으로 0.4만큼만 (내가 고른 흐름보다 약한 근거).
   * 자동 재생이 잘못 붙인 곡을 그냥 들어도 기록이 쌓여 같은 곡이 또 붙던 고리를 끊는다 (2026-12)
   */
  origin: true,
}

/**
 * 장르를 모르는 곡(YouTube 곡 · Instrumental처럼 형식 이름인 곡)의 아티스트 → 같은 아티스트의 다른 곡에 가장 많이 붙은 장르
 * (묶음을 아는 이름만: Camellia는 Instrumental 3 · Dance 2 · Electronic 2라 Dance). 소문자 이름으로 (DB만)
 */
async function genresByArtist(names: string[]): Promise<Map<string, string>> {
  const want = [...new Set(names.filter(Boolean).map(lowerName).filter(Boolean))]
  if (want.length === 0) return new Map()
  const rows = await db.execute<{ name: string; genre: string; n: number }>(sql`
    select name, genre, count(*)::int as n from (
      select lower(artist) as name, genre from tracks where genre is not null and lower(artist) in ${want}
      union all
      select lower(alt_artist) as name, genre from tracks where genre is not null and lower(alt_artist) in ${want}
    ) x
    group by name, genre order by n desc`)
  // 묶음으로 센다: 리믹스 몇 곡이 Electronic, 일본 발매가 J-Pop이어도 K-Pop 51곡인 아티스트는 K-Pop (2026-12 Hearts2Hearts · ILLIT)
  const votes = new Map<string, Map<Family, { n: number; genre: string }>>()
  for (const r of rows) {
    const f = familyOf(r.genre)
    if (!f) continue
    const byFamily = votes.get(r.name) ?? new Map<Family, { n: number; genre: string }>()
    const v = byFamily.get(f) ?? { n: 0, genre: r.genre } // 줄이 많은 순이라 처음 본 장르가 그 묶음의 대표
    v.n += r.n
    byFamily.set(f, v)
    votes.set(r.name, byFamily)
  }
  const out = new Map<string, string>()
  for (const [name, byFamily] of votes) out.set(name, [...byFamily.values()].sort((a, b) => b.n - a.n)[0]!.genre)
  return out
}
const lowerName = (s: string) => s.trim().toLowerCase()

/**
 * 장르를 모르는 곡(trackId) → 내가 그 곡 앞뒤 30분 안에 함께 들은 곡들에 가장 많이 붙은 장르 묶음의 장르 (DB만).
 * 표가 둘 이상이고 절반을 넘는 묶음만 (어쩌다 한 번 섞인 곡으로 정하지 않게)
 */
async function genresBySession(userId: number, trackIds: number[], before: (col?: SQL) => SQL): Promise<Map<number, string>> {
  if (trackIds.length === 0) return new Map()
  const rows = await db.execute<{ track_id: number; genre: string; n: number }>(sql`
    select p.track_id, t.genre, count(*)::int as n
    from plays p
    join plays q on q.user_id = p.user_id and q.track_id <> p.track_id
      and q.played_at between p.played_at - interval '30 minutes' and p.played_at + interval '30 minutes'
    join tracks t on t.id = q.track_id and t.genre is not null
    where p.user_id = ${userId} and p.track_id in ${trackIds} ${before(sql`p.played_at`)} ${before(sql`q.played_at`)}
    group by p.track_id, t.genre`)
  const votes = new Map<number, Map<Family, { n: number; genre: string; top: number }>>()
  for (const r of rows) {
    const f = familyOf(r.genre)
    if (!f) continue
    const byFamily = votes.get(r.track_id) ?? new Map<Family, { n: number; genre: string; top: number }>()
    const v = byFamily.get(f) ?? { n: 0, genre: r.genre, top: 0 }
    v.n += r.n
    if (r.n > v.top) {
      v.top = r.n
      v.genre = r.genre
    }
    byFamily.set(f, v)
    votes.set(r.track_id, byFamily)
  }
  const out = new Map<number, string>()
  for (const [trackId, byFamily] of votes) {
    const total = [...byFamily.values()].reduce((a, v) => a + v.n, 0)
    const best = [...byFamily.values()].sort((a, b) => b.n - a.n)[0]!
    if (best.n >= 2 && best.n * 2 > total) out.set(trackId, best.genre)
  }
  return out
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
  /** score 중 내 기록(addTracks)에서 온 몫: context가 지금 흐름 장르를 곱한다 */
  hist: number
  /** 영문 등 다른 표기 (DB 곡) */
  alt: string | null
  /** 관문 · context가 볼 장르: 아티스트 전체에 가장 많이 붙은 묶음 → 곡 장르 → 함께 들은 곡 */
  gate: string | null
}

/**
 * Deezer 라디오에 나온 무게 1의 점수 (시드 라디오 1 · 비슷한 아티스트 라디오 0.3, 2까지). 비슷한 아티스트 인기곡(1)보다 낮게:
 * 가상 평가(캐시가 데워진 뒤)에서 0.8·0.5면 그 곡들을 밀어내 새 정답이 7.2% → 3.9%·5.3%, 0.35면 6.6% (처음 듣는 곡은 19.9% → 22.2%)
 */
const RADIO_PTS = 0.35
/** 라디오 곡 점수: 무게 × 풀 안의 Deezer 인기 (가장 인기 1배 ~ 가장 덜 0.6배) */
const radioPts = (r: { count: number; pop: number }) => RADIO_PTS * Math.min(2, r.count) * (0.6 + 0.4 * r.pop)
/** Deezer 라디오 곡 중 처음 보는 곡은 추천 한 번에 몇 곡까지 iTunes에서 찾을지 (곡마다 검색 1회 + 한글 표기 한 번에 1회) */
const NEW_RADIO_TRACKS = 3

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
    /** 덜 추천할 곡 (trackId: 자동 재생이 최근에 붙였던 곡, DB autoplay_adds) */
    avoidTracks?: number[]
    /** 자동 재생: 내가 넣었다 빨리 넘긴 곡도 하루는 뺀다 (홈은 자동 재생이 붙였다 넘긴 곡만) */
    autoplay?: boolean
    /** artistCapOver와 이 목록을 합쳐 한 아티스트는 이만큼까지 (다른 후보가 있으면). 자동 재생 2 */
    artistCap?: number
    /** artistCap을 셀 곡 (기본: 큐 끝 10곡). 자동 재생: 최근 자동 재생이 붙인 곡 (큐를 새로 시작해도 같은 아티스트만 이어지지 않게) */
    artistCapOver?: number[]
    /** 이 시각 전의 내 기록만 본다 (평가 스크립트가 지난 시점을 재현할 때). 기본: 지금 */
    asOf?: Date
    /**
     * 장르 관문의 기준 (genre.ts allowedFamilies). latest(기본, 자동 재생): 최근 시드들의 공통 분모 ·
     * all(홈 화면): 시드 어느 하나와 가까우면 (최근 들은 곡·좋아요가 섞인 시드라)
     */
    genreFrom?: 'latest' | 'all'
    /**
     * 들어 본 곡이 앞쪽에서 넘지 않을 비율의 위쪽 끝 (기본: 내 요즘 새 곡 비율로 50~80%). 자동 재생은 1/3:
     * 새 곡을 잘 안 듣는 사람이라고 셋 다 들은 곡이면 '들었던 것만 추천한다'가 된다 (2026-12)
     */
    familiarMax?: number
    /**
     * iTunes 재료를 어떻게: live(기본) 없으면 몫 안에서 묻는다 · cache 모아 둔 것만 (없는 건 줄 세워 한가할 때) ·
     * warm 한가할 때 줄(WARM)로 넉넉히 모아 두기만 (discover/warm.ts: 결과는 버린다)
     */
    itunes?: 'live' | 'cache' | 'warm'
  },
): Promise<Recommendation[]> {
  await loadItunesCache() // DB에 남겨 둔 추천 재료 (처음 한 번)
  const mode = opts.itunes ?? 'live'
  const lanes: Lanes =
    mode === 'warm'
      ? // 곡 하나에 요청 15회쯤 (아티스트 1 · 이름 6 · 곡 검색 8): WARM 줄(분당 10회)로 1~2분, 곡 하나 듣는 동안 끝난다
        { artist: WARM, names: WARM, newArtists: 6, newTracks: 8, budgetMs: 20_000 }
      : mode === 'cache'
        ? // 묻지 않으니 몇 명이든 캐시만 본다
          { artist: CACHE_ONLY, names: CACHE_ONLY, newArtists: 6, newTracks: 8, budgetMs: SIMILAR_BUDGET_MS }
        : { artist: SPARE, names: BACKGROUND, newArtists: NEW_ARTISTS, newTracks: NEW_RADIO_TRACKS, budgetMs: SIMILAR_BUDGET_MS }
  // 못 듣는 올린 곡은 시드로 쓰지 않는다 (그 아티스트 이름을 밖에 묻지 않게)
  const seedBlocked = await blockedUploads(user.id, opts.seeds)
  const seeds = [...new Set(opts.seeds)].filter((id) => !seedBlocked.has(id)).slice(0, 5)
  const limit = opts.limit ?? 10
  /** 기준 시각: 평가용 asOf가 있으면 그 전 기록만, 없으면 DB의 지금 (방금 기록된 곡도 빠짐없이) */
  const asOf = opts.asOf?.toISOString()
  const before = (col = sql`played_at`) => (asOf ? sql`and ${col} < ${asOf}::timestamptz` : sql``)
  const nowSql = asOf ? sql`${asOf}::timestamptz` : sql`now()`
  const nowMs = opts.asOf?.getTime() ?? Date.now()
  const seedRows = seeds.length
    ? await db
        .select({
          id: tracks.id,
          artistId: tracks.artistId,
          artist: tracks.artist,
          altArtist: tracks.altArtist,
          genre: tracks.genre,
          videoId: tracks.videoId,
        })
        .from(tracks)
        .where(inArray(tracks.id, seeds))
    : []
  // 장르 묶음 (genre.ts): 관문이나 context를 켜면 쓴다
  const useFamilies = tuning.genreGate || tuning.context
  /** 장르를 모르는 곡(YouTube 곡 등): 같은 아티스트의 다른 곡 → 내가 앞뒤 30분 안에 함께 들은 곡들. 그래도 모르면 null */
  const guessGenres = async (items: { trackId: number | null; artist: string }[]): Promise<(string | null)[]> => {
    const byArtist = await genresByArtist(items.map((i) => i.artist))
    const out = items.map((i) => byArtist.get(lowerName(i.artist)) ?? null)
    const left = [...new Set(items.flatMap((i, k) => (!out[k] && i.trackId !== null ? [i.trackId] : [])))]
    if (left.length) {
      const bySession = await genresBySession(user.id, left, before)
      items.forEach((i, k) => {
        if (!out[k] && i.trackId !== null) out[k] = bySession.get(i.trackId) ?? null
      })
    }
    return out
  }
  const seedGenreOf = new Map(seedRows.map((r) => [r.id, r.genre]))
  if (useFamilies) {
    // 곡 하나의 장르보다 아티스트 전체: Camellia 곡은 iTunes에서 Instrumental · Dance · Electronic이 섞여 있다
    const byArtist = await genresByArtist(seedRows.flatMap((r) => [r.artist, r.altArtist ?? '']))
    for (const r of seedRows) {
      const g = byArtist.get(lowerName(r.artist)) ?? (r.altArtist ? byArtist.get(lowerName(r.altArtist)) : undefined)
      if (g) seedGenreOf.set(r.id, g)
    }
    const missing = seedRows.filter((r) => !familyOf(seedGenreOf.get(r.id)))
    if (missing.length) {
      const guessed = await guessGenres(missing.map((r) => ({ trackId: r.id, artist: r.artist })))
      missing.forEach((r, i) => seedGenreOf.set(r.id, guessed[i] ?? r.genre))
    }
  }
  const seedGenres = new Set([...seedGenreOf.values()].filter((g): g is string => !!g))
  /** 시드 장르 묶음 (최근 시드부터) · 지금 흐름과 가까운 묶음 (null = 모름: 거르지도 곱하지도 않음) · 관문 */
  const seedFamilies = seeds.map((id) => familyOf(seedGenreOf.get(id))).filter((f): f is Family => f !== null)
  const near = useFamilies ? allowedFamilies(seedFamilies, opts.genreFrom ?? 'latest') : null
  const allowed = tuning.genreGate ? near : null
  const seedFamilySet = new Set(seedFamilies)
  /** 시드와 같은 장르: 이름이 같거나, 묶음을 쓰면 표기만 다른 같은 묶음 ('Hip-Hop/Rap' · '힙합/랩') */
  const sameGenre = (genre: string | null | undefined) => {
    if (!genre) return false
    if (seedGenres.has(genre)) return true
    if (!useFamilies) return false
    const f = familyOf(genre)
    return f !== null && seedFamilySet.has(f)
  }
  /** 시드와 장르 묶음이 먼 곡 (감성 힙합 → 메탈). 장르를 모르면 아니다 */
  const farGenre = (genre: string | null | undefined) => {
    if (!near) return false
    const f = familyOf(genre)
    return f !== null && !near.has(f)
  }
  /** 시드와 장르가 같으면 조금 위로, 다르면 아래로. 모르면 그대로 */
  const genreFactor = (genre: string | null | undefined) => (!genre || seedGenres.size === 0 ? 1 : sameGenre(genre) ? 1.15 : 0.6)
  /**
   * 내 기록에서 온 점수에 곱한다 (context): 같은 묶음 · 가까운 묶음 · 먼 묶음. 짐작해도 묶음을 모르는 곡은 가까운 묶음만큼만
   * (모른다고 기록 점수를 그대로 받으면, 장르 없는 YouTube 곡이 흐름과 상관없이 올라온다)
   */
  const contextFactor = (c: Scored) => {
    if (!tuning.context || !near) return 1
    return !familyOf(c.gate) ? 0.85 : sameGenre(c.gate) ? 1.15 : farGenre(c.gate) ? 0.6 : 0.85
  }

  const useTaste = tuning.profile || tuning.skips || tuning.familiar || tuning.mix
  // 취향은 다른 재료와 같이 출발시킨다. 실패하면 취향 없이 (점수에 곱하지 않음)
  const tasteP = useTaste
    ? tasteOf(user.id, nowSql, before).catch((e) => {
        console.warn('[recommend] taste failed:', e instanceof Error ? e.message : e)
        return null
      })
    : null

  const acc = new Map<number, Scored>() // key: 곡 키 (itunesId 칸: YouTube 곡은 음수)
  const add = (
    s: TrackSummary,
    pts: number,
    reason: Recommendation['reason'],
    meta: Partial<Pick<Scored, 'artistId' | 'genre' | 'released'>> = {},
    fromHistory = false,
  ) => {
    const cur = acc.get(s.itunesId) ?? { s, score: 0, reason, best: 0, artistId: null, genre: null, released: null, hist: 0, alt: null, gate: null }
    cur.score += pts
    if (fromHistory) cur.hist += pts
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
  /** 모은 iTunes 재료 (카탈로그 표기): 고른 곡 중 DB에 없는 곡만 끝에 한글 표기를 입힌다 */
  const material = new Map<number, ItunesTrack>()
  /** iTunes 재료 → 화면용: DB에 있는 곡은 DB 표기(한글)로 */
  const summarize = async (songs: ItunesTrack[]) => {
    for (const t of songs) material.set(t.itunesId, t)
    const sums = await attachKnown(songs)
    const ids = sums.filter((x) => x.trackId !== null).map((x) => x.trackId!)
    const fromDb = ids.length ? new Map((await summariesByTrackIds(ids)).map((x) => [x.trackId!, x])) : new Map<number, TrackSummary>()
    return sums.map((x) => (x.trackId !== null ? (fromDb.get(x.trackId) ?? x) : x))
  }
  const addRanked = async (songs: ItunesTrack[], top: number, reason: Recommendation['reason'], decay: number) => {
    const summaries = await summarize(songs)
    summaries.forEach((s, i) => {
      const t = songs[i]
      add(s, top * Math.max(0, 1 - i / decay) * genreFactor(t?.genre), reason, { artistId: t?.artistId, genre: t?.genre, released: t?.releaseDate })
    })
  }
  /** DB 곡(trackId)에 점수를 더한다 */
  /** DB 곡(trackId)을 더한다. 기본은 내 기록에서 온 점수 (context가 지금 흐름 장르를 곱한다) */
  const addTracks = async (list: { trackId: number; pts: number }[], reason: Recommendation['reason'], fromHistory = true) => {
    if (!list.length) return
    // 같은 아티스트 이름으로 DB에서 고르면 남이 올린 '나만' 곡도 걸린다: 못 듣는 건 뺀다
    const blocked = await blockedUploads(user.id, list.map((r) => r.trackId))
    if (blocked.size) list = list.filter((r) => !blocked.has(r.trackId))
    const byId = new Map((await summariesByTrackIds(list.map((r) => r.trackId))).map((s) => [s.trackId!, s]))
    for (const r of list) {
      const s = byId.get(r.trackId)
      if (s) add(s, r.pts, reason, {}, fromHistory)
    }
  }

  if (seeds.length) {
    const seedArtists = new Set(seedRows.map((r) => r.artistId).filter((a): a is number => !!a))
    // 비슷한 아티스트는 오래 걸릴 수 있어 먼저 출발시키고 그동안 나머지를 계산한다
    const similar = similarArtistSongs(seeds, seedRows, seedArtists, lanes)
    const radio = tuning.radio ? radioOf(seeds, seedRows, lanes) : null

    // 1) 전이: 시드 다음에 내가 이어 들은 곡 (넘긴 곡은 이어 들은 게 아니다)
    const notSkipped = tuning.skips ? sql`and not ${SKIPPED}` : sql``
    const viaAuto = tuning.origin ? sql`case when p.via_autoplay then 0.4 else 1.0 end` : sql`1.0`
    const flow = await db.execute<{ track_id: number; n: number }>(sql`
      select p.track_id, sum(${viaAuto})::float8 as n from plays p join tracks t on t.id = p.track_id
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
          ${viaAuto} *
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
    const gotArtist = new Set<number>()
    for (const artistId of artistIds) {
      try {
        // 창에 여유가 있을 때만 (못 받으면 2-1이 DB 곡으로): 비슷한 아티스트 · 라디오가 DB 밖의 새 곡을 데려오게 몫을 남긴다
        await addRanked(await artistSongs(artistId, 15, lanes.artist), 0.9, 'artist', 20)
        gotArtist.add(artistId)
      } catch (e) {
        if (!(e instanceof RateLimitedError)) console.warn('[recommend] artist lookup failed:', e instanceof Error ? e.message : e)
      }
    }
    // 2-1) 같은 아티스트 곡을 iTunes에서 못 받았으면 (한도가 바닥났거나, YouTube 곡이라 아티스트 id가 없으면):
    //      DB에 있는 그 아티스트 곡 중 내가 안 들은 곡 (요청 0). 이게 없으면 한도가 바닥날 때 후보가 들은 곡뿐이다 (2026-12)
    const lacking = seeds
      .slice(0, 2)
      .map((id) => seedRows.find((r) => r.id === id))
      .filter((r) => !!r && !(r.artistId && gotArtist.has(r.artistId)))
    if (lacking.length) {
      const ids = lacking.map((r) => r!.artistId).filter((a): a is number => !!a)
      const names = [...new Set(lacking.flatMap((r) => [r!.artist, r!.altArtist]).filter((n): n is string => !!n).map(lowerName))]
      const byId = ids.length ? sql`t.artist_id in ${ids} or` : sql``
      const rows = await db.execute<{ id: number }>(sql`
        select t.id from tracks t
        where (${byId} lower(t.artist) in ${names} or lower(t.alt_artist) in ${names}) and t.id not in ${seeds}
          and not exists (select 1 from plays p where p.user_id = ${user.id} and p.track_id = t.id ${before(sql`p.played_at`)})
        order by t.id desc limit 20`)
      // iTunes 인기곡(0.9)보다 낮게: 인기순이 아니고, 시드가 그 아티스트로 이어지면 한 아티스트로만 흘러간다
      await addTracks([...rows].map((r, k) => ({ trackId: r.id, pts: 0.6 * (1 - k / 20) })), 'artist', false)
    }

    // 2') 내가 즐겨 듣는 곡 중 시드 아티스트 곡(artist)·시드와 장르가 같은 곡(similar)
    const taste = tasteP ? await tasteP : null
    if (tuning.familiar && taste) {
      const seedNames = new Set(seedRows.map((r) => artistKey(null, r.artist)))
      const favs = [...taste.track]
        .filter(([, t]) => favOf(t) >= 1 && !(tuning.skips && t.neg > t.pos))
        .sort((a, b) => favOf(b[1]) - favOf(a[1]))
      const sameArtist: { trackId: number; pts: number }[] = []
      const sameGenreFavs: { trackId: number; pts: number }[] = []
      for (const [trackId, t] of favs) {
        const strength = Math.min(1, favOf(t) / 3)
        if ((t.artistId && seedArtists.has(t.artistId)) || seedNames.has(artistKey(null, t.artist))) {
          if (sameArtist.length < 20) sameArtist.push({ trackId, pts: 0.7 * strength })
        } else if (sameGenre(t.genre) && sameGenreFavs.length < 30) sameGenreFavs.push({ trackId, pts: 0.45 * strength })
      }
      await addTracks(sameArtist, 'artist')
      await addTracks(sameGenreFavs, 'similar')
    }

    // 3) 비슷한 아티스트: 순위가 높은 아티스트일수록, 그 아티스트의 인기곡일수록
    const { songs: similarSongs, hadNames, missed } = await similar
    for (const [rank, songs] of similarSongs.entries()) await addRanked(songs.slice(0, 6), 1 - rank * 0.08, 'similar', 12)

    // 3-1) 이름은 아는데 iTunes 곡을 못 받은 비슷한 아티스트 (한도가 바닥났거나 처음 보는 이름이 많을 때): DB에 있는 그 아티스트 곡 중
    // 내가 안 들은 곡 (요청 0. 들은 곡은 2')가 따로 넣는다).
    // 이게 없으면 iTunes가 막힐 때 후보가 내 기록과 차트만 남는다 (2026-12: 리듬 게임 곡 뒤에 차트의 걸그룹 곡)
    if (missed.length && similarSongs.length < SIMILAR_ARTISTS) {
      const names = [...new Set(missed.flatMap((n) => nameVariants(n).map(lowerName)))]
      const notSeed = seedArtists.size ? sql`and (t.artist_id is null or t.artist_id not in ${[...seedArtists]})` : sql``
      const rows = await db.execute<{ id: number; artist: string; alt: string | null }>(sql`
        select t.id, lower(t.artist) as artist, lower(t.alt_artist) as alt from tracks t
        where (lower(t.artist) in ${names} or lower(t.alt_artist) in ${names}) ${notSeed}
          and not exists (select 1 from plays p where p.user_id = ${user.id} and p.track_id = t.id ${before(sql`p.played_at`)})
        order by t.id desc limit 60`)
      const rankOf = (r: { artist: string; alt: string | null }) =>
        missed.findIndex((n) => nameVariants(n).some((v) => [r.artist, r.alt].includes(lowerName(v))))
      const perName = new Map<number, number>()
      const list: { trackId: number; pts: number }[] = []
      for (const r of rows) {
        const rank = rankOf(r)
        const k = perName.get(rank) ?? 0
        if (rank < 0 || k >= 4) continue
        perName.set(rank, k + 1)
        list.push({ trackId: r.id, pts: 0.6 * (1 - rank * 0.08) * (1 - k / 8) })
      }
      await addTracks(list, 'similar', false)
    }

    // 3'') Deezer 아티스트 라디오: 시드 아티스트를 듣는 사람들이 함께 듣는 곡 (두 시드 라디오에 다 나오면 위로)
    if (radio) {
      const r = await radio
      await addTracks(
        r.known.map((k) => ({ trackId: k.trackId, pts: radioPts(k) })),
        'similar',
        false,
      )
      // 라디오에 나온 아티스트의 다른 DB 곡 중 내가 안 들은 곡: 무게 큰 아티스트부터 15명, 아티스트마다 2곡 (요청 0).
      // 비슷한 아티스트 곡이 모자랄 때만 (iTunes로 다 못 받았거나, 비슷한 아티스트를 모를 때): 넉넉할 땐 그 인기곡이 더 맞다
      // (가상 평가에서 늘 넣으면 새 정답 6.6% → 5.9%)
      const short = !hadNames || (missed.length > 0 && similarSongs.length < SIMILAR_ARTISTS)
      if (short && r.sameArtist.length) {
        const heard = new Set(
          [
            ...(await db.execute<{ track_id: number }>(sql`
              select distinct track_id from plays where user_id = ${user.id} and track_id in ${r.sameArtist.map((x) => x.trackId)} ${before()}`)),
          ].map((x) => x.track_id),
        )
        const byArtist = new Map<string, { trackId: number; weight: number }[]>()
        for (const x of r.sameArtist) {
          if (heard.has(x.trackId)) continue
          const list = byArtist.get(x.artist) ?? []
          if (list.length < 2) list.push(x)
          byArtist.set(x.artist, list)
        }
        const top = [...byArtist.values()].sort((a, b) => b[0]!.weight - a[0]!.weight).slice(0, 15)
        await addTracks(
          top.flatMap((list) => list.map((x, k) => ({ trackId: x.trackId, pts: RADIO_PTS * 0.6 * Math.min(2, x.weight) * (1 - k * 0.3) }))),
          'similar',
          false,
        )
      }
      const summaries = await summarize(r.found.map((f) => f.track))
      summaries.forEach((s, i) => {
        const f = r.found[i]!
        add(s, radioPts(f) * genreFactor(f.track.genre), 'similar', {
          artistId: f.track.artistId,
          genre: f.track.genre,
          released: f.track.releaseDate,
        })
      })
    }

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

  // DB에 있는 곡은 아티스트 id·장르를 DB에서 채운다 (전이·차트 후보는 이름만 알고 온다). 그래도 모르는 장르는 짐작한다.
  // 차트 앞에 한 번 (관문: 가까운 후보가 모자랄 때만 차트로 채우려고) · 뒤에 한 번 (차트 후보 + 큐 끝 곡들의 아티스트)
  const queueTail = (opts.recent ?? []).slice(-10)
  const meta = new Map<number, { id: number; artistId: number | null; artist: string; altArtist: string | null; genre: string | null }>()
  const guessed = new Set<number>()
  const fillMeta = async (extra: number[] = []) => {
    const need = [...acc.values()].filter((c) => c.s.trackId !== null).map((c) => c.s.trackId!)
    const ids = [...new Set([...need, ...extra])].filter((id) => !meta.has(id))
    if (ids.length) {
      const rows = await db
        .select({ id: tracks.id, artistId: tracks.artistId, artist: tracks.artist, altArtist: tracks.altArtist, genre: tracks.genre })
        .from(tracks)
        .where(inArray(tracks.id, ids))
      for (const r of rows) meta.set(r.id, r)
    }
    for (const c of acc.values()) {
      const m = c.s.trackId !== null ? meta.get(c.s.trackId) : undefined
      if (!m) continue
      c.artistId ??= m.artistId
      c.genre ??= m.genre
      c.alt ??= m.altArtist
    }
    if (!near) return
    // 관문 장르: 아티스트 전체에 가장 많이 붙은 묶음 → 곡 장르 → 내가 앞뒤 30분 안에 함께 들은 곡
    const todo = [...acc.values()].filter((c) => !guessed.has(c.s.itunesId))
    if (!todo.length) return
    const byArtist = await genresByArtist(todo.flatMap((c) => [c.s.artist, c.alt ?? '']))
    for (const c of todo) {
      guessed.add(c.s.itunesId)
      c.gate = byArtist.get(lowerName(c.s.artist)) ?? (c.alt ? byArtist.get(lowerName(c.alt)) : undefined) ?? (familyOf(c.genre) ? c.genre : null)
    }
    const unknown = todo.filter((c) => !familyOf(c.gate))
    if (!unknown.length) return
    const g = await guessGenres(unknown.map((c) => ({ trackId: c.s.trackId, artist: c.s.artist })))
    unknown.forEach((c, i) => {
      c.gate = g[i] ?? c.gate ?? c.genre
    })
  }
  /**
   * 관문에 걸리는 후보 (가까운 후보가 하나도 없을 때만): 장르 묶음이 먼 곡. 곡 하나의 장르 이름(매장 분류)은 틀릴 때가 있어
   * (걸그룹 리믹스는 Electronic, 일본 발매는 J-Pop) 아티스트 전체에 가장 많이 붙은 묶음으로 본다 (2026-12)
   */
  const isFar = (c: Scored) => !!allowed && farGenre(c.gate)
  if (tuning.genreGate) await fillMeta()

  // 4) 차트로 바닥 채우기 (관문을 켜면 관문에 걸리는 후보는 세지 않는다)
  if ([...acc.values()].filter((c) => !isFar(c)).length < limit * 2) {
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
  // 30초도 안 듣고 넘긴 곡 (기록엔 없어 '안 들은 곡'으로 보인다): 자동 재생이 붙였다 넘긴 곡은 며칠, 자동 재생이면 내가 넣었다 넘긴 곡도 하루
  if (!asOf) for (const id of await quickSkipped(user.id, { autoplay: !!opts.autoplay })) excluded.add(id)

  // 붙인 횟수대로 센다 (큐를 새로 시작하면 같은 곡이 다시 붙을 수 있다)
  const capOver = opts.artistCapOver ?? queueTail
  await fillMeta([...new Set([...queueTail, ...capOver])])

  // 같은 노래의 다른 발매본(싱글·앨범·리마스터)은 하나로: 제외 목록에 있는 곡의 다른 버전도 뺀다
  const songKey = (t: Pick<TrackSummary, 'title' | 'artist'>) => `${normalize(t.title)}|${normalize(t.artist)}`
  // 재료는 카탈로그(영문) 표기라 DB 곡은 두 표기 다 (한글 · 카탈로그)
  const altKeys = async (ids: number[]) => {
    const m = new Map<number, string[]>()
    if (!ids.length) return m
    const rows = await db
      .select({ id: tracks.id, title: tracks.title, artist: tracks.artist, altTitle: tracks.altTitle, altArtist: tracks.altArtist })
      .from(tracks)
      .where(inArray(tracks.id, ids))
    for (const r of rows) m.set(r.id, [...new Set([songKey(r), songKey({ title: r.altTitle ?? r.title, artist: r.altArtist ?? r.artist })])])
    return m
  }
  const seen = new Set([...(await altKeys([...excluded])).values()].flat())

  // 곱하기: 취향 · 넘김 · 새 발매
  const taste = tasteP ? await tasteP : null
  // 아티스트 열쇠: 한 아티스트가 여러 표기 · 여러 id로 온다 ('카멜리아'(한글) · 'Camellia'(카탈로그 · YouTube 곡은 id 없음) · 스토어마다 다른 id).
  // 이름 표기와 id를 서로 이어(같은 곡의 한글 · 카탈로그 표기, 같은 id) 한 묶음이면 한 아티스트로 센다. 아니면 한 아티스트가 둘로 세어져 묶음을 넘었다
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let r = x
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!
    parent.set(x, r)
    return r
  }
  const link = (a: string, b: string) => {
    const [ra, rb] = [find(a), find(b)]
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb)
  }
  const linkAll = (artistId: number | null | undefined, ...names: (string | null | undefined)[]) => {
    const keys = [...(artistId ? [`#${artistId}`] : []), ...names.filter((n): n is string => !!n).map((n) => `n:${normalize(n)}`)]
    for (const k of keys.slice(1)) link(keys[0]!, k)
  }
  {
    const ids = [...new Set([...[...acc.values()].map((c) => c.s.trackId), ...meta.keys()].filter((id): id is number => id !== null))]
    const rows = ids.length
      ? await db.select({ artistId: tracks.artistId, artist: tracks.artist, altArtist: tracks.altArtist }).from(tracks).where(inArray(tracks.id, ids))
      : []
    for (const r of rows) linkAll(r.artistId, r.artist, r.altArtist)
    for (const t of material.values()) linkAll(t.artistId, t.artist, t.altArtist)
    for (const c of acc.values()) linkAll(c.artistId, c.s.artist)
  }
  const keyOf = (artistId: number | null | undefined, artist: string) => find(artistKey(artistId, artist))
  const who = (c: Scored) => keyOf(c.artistId, c.s.artist)
  const factor = (c: Scored) => {
    let f = 1
    if (taste) {
      const a = taste.artist.get(artistKey(c.artistId, c.s.artist)) ?? taste.artist.get(artistKey(null, c.s.artist))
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
  const familiarMax = Math.min(opts.familiarMax ?? 1, familiarMaxOf(taste?.newRate ?? null))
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
    if (familiar(c) || c.reason === 'chart' || isFar(c)) return false
    if (c.gate && seedGenres.size && !sameGenre(c.gate)) return false
    const t = c.s.trackId !== null ? taste?.track.get(c.s.trackId) : undefined
    return !t || t.neg === 0
  }

  const cands: (Scored & { final: number; who: string; far: boolean })[] = []
  const scoreOf = (c: Scored) => c.score + c.hist * (contextFactor(c) - 1)
  const candAlt = await altKeys([...acc.values()].map((c) => c.s.trackId).filter((id): id is number => id !== null))
  for (const c of [...acc.values()].map((c) => ({ ...c, final: scoreOf(c) * factor(c), who: who(c), far: isFar(c) })).sort((a, b) => b.final - a.final)) {
    if (c.s.trackId !== null && excluded.has(c.s.trackId)) continue
    const keys = (c.s.trackId !== null && candAlt.get(c.s.trackId)) || [songKey(c.s)]
    if (keys.some((k) => seen.has(k))) continue
    for (const k of keys) seen.add(k)
    cands.push(c)
  }

  // 고르기: 점수순으로 하나씩. 다양성을 켜면 이미 고른 것과 겹치는 만큼 덜어 가며
  const tailArtists = new Map<string, number>()
  for (const id of queueTail) {
    const m = meta.get(id)
    if (m) {
      const k = keyOf(m.artistId, m.artist)
      tailArtists.set(k, (tailArtists.get(k) ?? 0) + 1)
    }
  }
  const capArtists = new Map<string, number>()
  for (const id of capOver) {
    const m = meta.get(id)
    if (m) {
      const k = keyOf(m.artistId, m.artist)
      capArtists.set(k, (capArtists.get(k) ?? 0) + 1)
    }
  }
  const avoid = new Set(opts.avoid ?? [])
  const avoidTracks = new Set(opts.avoidTracks ?? [])
  const perArtist = new Map<string, number>()
  const taken = new Set<number>()
  let familiarCount = 0
  const capFamiliar = tuning.mix && !!taste
  const out: Recommendation[] = []
  while (out.length < limit) {
    // 앞에서 k곡 중 들어 본 곡은 ⌈k × 비율⌉까지 (부동소수 오차로 한 칸 더 열리지 않게 조금 깎는다)
    const famRoom = familiarCount + 1 <= Math.ceil((out.length + 1) * familiarMax - 1e-9)
    const newLeft = capFamiliar && !famRoom && cands.some((c, i) => !taken.has(i) && (perArtist.get(c.who) ?? 0) < 2 && goodNew(c))
    // 장르 묶음이 먼 곡은 가까운 후보가 하나도 없을 때 한 곡만 (아무것도 안 붙어 재생이 멈추는 것보단 낫다).
    // 가까운 곡을 다 쓰면 목록을 짧게 끝낸다: 모자란 자리를 먼 곡으로 채우면 '리듬 게임 곡 뒤에 걸그룹 곡'이 된다 (2026-12).
    // 자동 재생은 남은 곡이 적어지면 다시 부르니 그때 새로 모인 후보로 잇는다
    const nearLeft = cands.some((c, i) => !c.far && !taken.has(i) && (perArtist.get(c.who) ?? 0) < 2 && (!newLeft || goodNew(c)))
    // 자동 재생이 최근 많이 붙인 아티스트는 다른 후보가 있으면 건너뛴다 (artistCap)
    const crowded = (c: (typeof cands)[number]) =>
      opts.artistCap !== undefined && (capArtists.get(c.who) ?? 0) + (perArtist.get(c.who) ?? 0) >= opts.artistCap
    const roomyLeft =
      opts.artistCap !== undefined &&
      cands.some(
        (c, i) =>
          !taken.has(i) && (perArtist.get(c.who) ?? 0) < 2 && (!newLeft || goodNew(c)) && !(c.far && (nearLeft || out.length > 0)) && !crowded(c),
      )
    let best = -1
    let bestScore = -Infinity
    for (const [i, c] of cands.entries()) {
      if (taken.has(i) || (perArtist.get(c.who) ?? 0) >= 2) continue
      if (newLeft && !goodNew(c)) continue
      if (c.far && (nearLeft || out.length > 0)) continue
      if (roomyLeft && crowded(c)) continue
      let v = c.final
      if (tuning.diversity) {
        // 장르는 덜지 않는다: 한 번 들을 때 분위기가 이어지는 게 자연스럽다 (시드와 같은 장르를 올리는 것도 그래서)
        v *= 0.85 ** (perArtist.get(c.who) ?? 0)
        // 큐 끝 10곡에 같은 아티스트가 셋 이상이면 (한 아티스트로만 흘러가는 중) 그 아티스트는 덜
        v *= 0.8 ** Math.max(0, (tailArtists.get(c.who) ?? 0) - 2)
        if (avoid.has(c.s.itunesId) || (c.s.trackId !== null && avoidTracks.has(c.s.trackId))) v *= 0.5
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
  // 한글 표기는 고른 곡 중 DB에 없는 곡에만, 한 번에 (재료는 카탈로그 표기로 모은다). 모아 두기(warm)는 결과를 버리니 건너뛴다
  const unknown = out.filter((o) => o.trackId === null && material.has(o.itunesId))
  if (unknown.length && mode !== 'warm') {
    const local = new Map((await localizeTracks(unknown.map((o) => material.get(o.itunesId)!), BACKGROUND)).map((t) => [t.itunesId, t]))
    for (const o of unknown) {
      const t = local.get(o.itunesId)
      if (t) Object.assign(o, { title: t.title, artist: t.artist, album: t.album })
    }
  }
  return out
}

interface Lanes {
  artist: TakeOptions
  names: TakeOptions
  newArtists: number
  newTracks: number
  budgetMs: number
}

/** 최근 시드 셋의 Deezer 아티스트 라디오 + 비슷한 아티스트 라디오 (시간 예산 SIMILAR_BUDGET_MS 안에 온 것만, 실패하면 빈 결과) */
function radioOf(
  seeds: number[],
  seedRows: { id: number; artistId: number | null; artist: string; altArtist: string | null }[],
  lanes: Lanes,
): Promise<RadioHits> {
  const deadline = Date.now() + lanes.budgetMs
  const inTime = <T>(p: Promise<T>, fallback: T): Promise<T> =>
    Promise.race([
      p.catch((e) => {
        console.warn('[recommend] radio failed:', e instanceof Error ? e.message : e)
        return fallback
      }),
      new Promise<T>((done) => setTimeout(() => done(fallback), Math.max(0, deadline - Date.now()))),
    ])
  const recent = seeds
    .slice(0, 3)
    .map((id) => seedRows.find((r) => r.id === id))
    .filter((r) => !!r)
  return radioSongs(recent, { inTime, newTracks: lanes.newTracks, want: lanes.names }).catch((e) => {
    console.warn('[recommend] radio failed:', e instanceof Error ? e.message : e)
    return { known: [], found: [], sameArtist: [], total: 0, radios: 0, asked: 0 }
  })
}

/**
 * 최근 시드 둘의 영상 → YouTube Music의 비슷한 아티스트 → iTunes 아티스트의 인기곡 (아티스트 순위대로).
 * 시간 예산(SIMILAR_BUDGET_MS) 안에 온 아티스트만 쓴다. 실패한 재료는 빼고 계산한다
 */
async function similarArtistSongs(
  seeds: number[],
  seedRows: { id: number; artistId: number | null; artist: string; videoId: string | null }[],
  seedArtists: Set<number>,
  lanes: Lanes,
): Promise<{ songs: ItunesTrack[][]; hadNames: boolean; missed: string[] }> {
  const deadline = Date.now() + lanes.budgetMs
  const inTime = <T>(p: Promise<T>, fallback: T): Promise<T> =>
    Promise.race([
      p.catch((e) => {
        if (!(e instanceof RateLimitedError)) console.warn('[recommend] similar failed:', e instanceof Error ? e.message : e)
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
  if (!names.length) return { songs: [], hadNames: false, missed: [] }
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
    if (!unknown.length || fresh >= lanes.newArtists) return Promise.resolve(null)
    fresh++
    return inTime(
      (async () => {
        for (const v of unknown) {
          const found = await artistSongsByName(v, lanes.names)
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
  // 곡을 못 받은 이름 (시드 본인일 수도 있다: 쓰는 쪽에서 시드 아티스트는 뺀다)
  const missed = picked.filter((_, i) => !found[i])
  return { songs: out, hadNames: true, missed }
}

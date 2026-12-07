/**
 * 추천 평가용 가상 세계: 가짜 카탈로그(장르 6 × 아티스트 12 × 곡 30) + 가상 사용자들의 120일 청취 기록.
 *
 * 실제 기록이 아니다. 아래 가정(음악 청취에서 흔히 보이는 성질)을 그대로 코드로 옮긴 것이라
 * 여기서 잰 숫자는 '신호가 의도대로 작동하는지'를 보여 줄 뿐, 실제로 얼마나 나아지는지는 아니다.
 *  - 좋아하는 장르 두어 개에 몰리고, 장르 안에서도 아티스트 선호가 갈린다 (멱법칙)
 *  - 들었던 곡을 다시 듣는다 (많이·최근에 들은 곡일수록)
 *  - 한 번 들을 때(세션) 분위기(장르)가 이어진다
 *  - 어떤 곡 다음엔 늘 그 곡 (앨범 순서·습관)
 *  - 안 좋아하는 아티스트는 넘긴다. 30초 안에 넘기면 서버가 기록하지 않는다 (library.ts MIN_LISTEN_SEC)
 *  - 취향이 몇 주에 걸쳐 조금씩 바뀐다
 * 같은 seed면 늘 같은 세계가 나온다.
 */
import type { Song } from '../db/fake-net.ts'

export const GENRES = ['K-Pop', 'R&B/Soul', 'Pop', 'Hip-Hop/Rap', 'Rock', 'Jazz'] as const
const PER_GENRE = 12
const PER_ARTIST = 30
const DAY = 86_400_000

export interface SimArtist {
  id: number
  name: string
  genre: string
  /** 전체 인기 (차트) */
  pop: number
  /** YouTube Music '비슷한 아티스트' (관련도 순, 같은 장르 위주에 다른 장르 하나) */
  related: number[]
}
export interface SimPlay {
  itunesId: number
  at: Date
  listenedSec: number
  completed: boolean
}
export interface SimUser {
  label: string
  plays: SimPlay[]
  likes: { itunesId: number; at: Date }[]
}
export interface World {
  songs: Song[]
  artists: SimArtist[]
  /** 영상 id → 비슷한 아티스트 이름 (fake-net RELATED에 넣는다). 일부 영상은 비어 온다 */
  related: Record<string, string[]>
  /** 국가 차트 (kr) */
  chart: number[]
  users: SimUser[]
}

/** mulberry32: 작고 결정적인 난수 */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pickWeighted<T>(r: () => number, items: T[], weight: (t: T) => number): T | undefined {
  const ws = items.map(weight)
  const total = ws.reduce((a, b) => a + b, 0)
  if (!(total > 0)) return undefined
  let x = r() * total
  for (let i = 0; i < items.length; i++) {
    x -= ws[i]!
    if (x <= 0) return items[i]
  }
  return items[items.length - 1]
}

function shuffle<T>(r: () => number, xs: T[]): T[] {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    ;[a[i], a[j]] = [a[j]!, a[i]!]
  }
  return a
}

/**
 * 가짜 iTunes 검색은 부분 문자열로 맞추므로 이름끼리 서로 안에 들어가지 않게 만든다
 * (아티스트 이름으로 찾았는데 다른 아티스트 곡이 섞이면 '비슷한 아티스트'가 null로 버려진다)
 */
function names(r: () => number, n: number, words: number, taken: string[]): string[] {
  const C = 'bdfgklmnprstvz'
  const V = 'aeiou'
  const word = () => {
    let w = ''
    for (let i = 0; i < 2 + Math.floor(r() * 2); i++) w += C[Math.floor(r() * C.length)]! + V[Math.floor(r() * V.length)]!
    return w[0]!.toUpperCase() + w.slice(1)
  }
  const out: string[] = []
  while (out.length < n) {
    const name = Array.from({ length: words }, word).join(' ')
    const low = name.toLowerCase()
    if ([...taken, ...out].some((t) => t.toLowerCase().includes(low) || low.includes(t.toLowerCase()))) continue
    out.push(name)
  }
  return out
}

export function buildWorld(seed = 7, opts: { users?: number; days?: number; now?: number } = {}): World {
  const r = rng(seed)
  const days = opts.days ?? 120
  const end = opts.now ?? Date.now()

  // ---- 카탈로그
  const artistNames = names(r, GENRES.length * PER_GENRE, 2, [])
  const artists: SimArtist[] = artistNames.map((name, i) => ({
    id: 30_000 + i,
    name,
    genre: GENRES[Math.floor(i / PER_GENRE)]!,
    pop: 1 / (1 + Math.floor(r() * 10)),
    related: [],
  }))
  for (const a of artists) {
    const same = shuffle(
      r,
      artists.filter((b) => b.genre === a.genre && b.id !== a.id),
    ).slice(0, 5)
    const other = shuffle(
      r,
      artists.filter((b) => b.genre !== a.genre),
    )[0]!
    a.related = [...same.slice(0, 2), other, ...same.slice(2)].map((b) => b.id)
  }
  const titles = names(r, artists.length * PER_ARTIST, 2, artistNames)
  const songs: Song[] = []
  const songPop = new Map<number, number>()
  for (const [ai, a] of artists.entries()) {
    for (let k = 0; k < PER_ARTIST; k++) {
      const id = 600_000 + ai * 100 + k
      songs.push({
        id,
        artistId: a.id,
        us: [titles[ai * PER_ARTIST + k]!, a.name],
        album: `${a.name} ${k < PER_ARTIST / 2 ? 'One' : 'Two'}`,
        genre: a.genre,
        ms: 150_000 + Math.floor(r() * 120_000),
      })
      songPop.set(id, 1 / (k + 1) ** 0.9)
    }
  }
  const byArtist = new Map(artists.map((a) => [a.id, songs.filter((s) => s.artistId === a.id)]))
  const artistOf = new Map(artists.map((a) => [a.id, a]))
  const songById = new Map(songs.map((s) => [s.id, s]))
  const nameOf = (id: number) => artistOf.get(id)!.name

  const related: Record<string, string[]> = {}
  for (const s of songs) {
    const vid = `vid${String(s.id).padStart(8, '0')}`
    related[vid] = r() < 0.25 ? [] : artistOf.get(s.artistId)!.related.map(nameOf)
  }
  const chart = [...songs]
    .map((s) => ({ id: s.id, v: artistOf.get(s.artistId)!.pop * songPop.get(s.id)! * (0.5 + r()) }))
    .sort((a, b) => b.v - a.v)
    .slice(0, 50)
    .map((x) => x.id)

  // ---- 사용자
  const users: SimUser[] = []
  for (let u = 0; u < (opts.users ?? 3); u++) {
    const ur = rng(seed * 1000 + u + 1)
    const genreOrder = shuffle(ur, [...GENRES])
    const GW = [0.55, 0.3, 0.06, 0.04, 0.03, 0.02]
    const genreW = new Map(genreOrder.map((g, i) => [g as string, GW[i]!]))
    /** 장르 안 아티스트 선호 (1, 1/2, 1/3 …): 취향이 바뀌면 순위가 섞인다 */
    const rank = new Map<number, number>()
    const reshuffle = (partial: boolean) => {
      for (const g of GENRES) {
        const inG = artists.filter((a) => a.genre === g)
        if (!partial) shuffle(ur, inG).forEach((a, i) => rank.set(a.id, i))
        else {
          // 맨 위 아티스트 하나가 아래로, 아래 하나가 위로
          const sorted = [...inG].sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
          const down = sorted[0]!
          const up = sorted[2 + Math.floor(ur() * (sorted.length - 2))]!
          rank.set(down.id, rank.get(up.id)!)
          rank.set(up.id, 0)
        }
      }
    }
    reshuffle(false)
    const disliked = new Set(
      shuffle(
        ur,
        artists.filter((a) => a.genre === genreOrder[0] || a.genre === genreOrder[1]),
      )
        .slice(0, 2)
        .map((a) => a.id),
    )
    const aff = (artistId: number) => (disliked.has(artistId) ? 0.03 : 1 / (rank.get(artistId)! + 1))
    // 습관: 좋아하는 장르 곡의 1/4은 늘 다음 곡이 정해져 있다 (앨범 다음 트랙이거나 비슷한 아티스트 곡)
    const habit = new Map<number, number>()
    for (const s of songs) {
      if (genreW.get(s.genre)! < 0.3 || ur() > 0.25) continue
      const list = byArtist.get(s.artistId)!
      const k = list.indexOf(s)
      if (ur() < 0.6 && list[k + 1]) habit.set(s.id, list[k + 1]!.id)
      else {
        const rel = artistOf.get(artistOf.get(s.artistId)!.related[Math.floor(ur() * 3)]!)!
        habit.set(s.id, byArtist.get(rel.id)![Math.floor(ur() * 4)]!.id)
      }
    }
    const played = new Map<number, { n: number; last: number }>()
    const liked = new Set<number>()
    const plays: SimPlay[] = []
    const likes: SimUser['likes'] = []
    const songOf = (artistId: number, not: Set<number>) =>
      pickWeighted(
        ur,
        byArtist.get(artistId)!.filter((s) => !not.has(s.id)),
        (s) => songPop.get(s.id)!,
      )
    const artistIn = (genre: string) =>
      pickWeighted(
        ur,
        artists.filter((a) => a.genre === genre),
        (a) => aff(a.id),
      )!
    const start = end - (days + 1) * DAY

    for (let d = 0; d < days; d++) {
      if (d === Math.floor(days * 0.4) || d === Math.floor(days * 0.75)) reshuffle(true)
      const x = ur()
      const nSessions = x < 0.15 ? 0 : x < 0.6 ? 1 : x < 0.9 ? 2 : 3
      const hours = Array.from({ length: nSessions }, () => 8 + ur() * 15).sort((a, b) => a - b)
      for (const h of hours) {
        let t = start + d * DAY + h * 3_600_000
        const mood = pickWeighted(ur, [...GENRES], (g) => genreW.get(g)!)!
        const len = 5 + Math.floor(ur() * 14)
        const inSession = new Set<number>()
        const favoriteIn = (genre: string) =>
          pickWeighted(
            ur,
            [...played].filter(([id]) => songById.get(id)!.genre === genre && !inSession.has(id)),
            ([, p]) => p.n * Math.exp(-(d - p.last) / 20),
          )?.[0]
        let cur: number = (ur() < 0.6 ? favoriteIn(mood) : undefined) ?? songOf(artistIn(mood).id, inSession)!.id
        for (let i = 0; i < len; i++) {
          inSession.add(cur)
          const s = songById.get(cur)!
          const durSec = s.ms / 1000
          const skipP = disliked.has(s.artistId) ? 0.85 : Math.min(0.45, Math.max(0.05, 0.45 - 1.2 * aff(s.artistId)))
          let listened = durSec
          let completed = true
          if (ur() < skipP) {
            completed = false
            listened = ur() < 0.5 ? 5 + ur() * 24 : 30 + ur() * 40
          }
          t += listened * 1000
          if (completed || listened >= 30) plays.push({ itunesId: cur, at: new Date(t), listenedSec: Math.round(listened), completed })
          if (completed) {
            const p = played.get(cur) ?? { n: 0, last: d }
            p.n++
            p.last = d
            played.set(cur, p)
            if (p.n >= 3 && !liked.has(cur) && ur() < 0.35) {
              liked.add(cur)
              likes.push({ itunesId: cur, at: new Date(t) })
            }
          }
          t += 2_000
          // 다음 곡
          let next: number | undefined
          for (let tries = 0; tries < 6 && (next === undefined || inSession.has(next)); tries++) {
            const c = ur()
            if (c < 0.22 && habit.has(cur)) next = habit.get(cur)
            else if (c < 0.5) next = favoriteIn(mood)
            else if (c < 0.64) next = songOf(s.artistId, inSession)?.id
            else if (c < 0.86) {
              const rel = artistOf.get(s.artistId)!.related
              const a = pickWeighted(ur, rel, (id) => (aff(id) + 0.05) / (rel.indexOf(id) + 1))!
              next = songOf(a, inSession)?.id
            } else next = songOf(artistIn(mood).id, inSession)?.id
          }
          if (next === undefined || inSession.has(next)) break
          cur = next
        }
      }
    }
    users.push({ label: `sim${u + 1}`, plays, likes })
  }
  return { songs, artists, related, chart, users }
}

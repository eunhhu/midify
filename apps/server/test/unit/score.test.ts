import { describe, expect, test } from 'bun:test'
import { ACCEPT_SCORE, normalize, pickBest, scoreCandidate, splitArtists, type MatchTarget } from '../../src/match/score.ts'

const target: MatchTarget = {
  titles: ['밤양갱', 'Bam Yang Gang'],
  artists: ['비비', 'BIBI'],
  album: '밤양갱',
  durationSec: 146,
}

describe('normalize', () => {
  test('feat/리마스터 표기 제거', () => {
    expect(normalize('Song (feat. Someone)')).toBe('song')
    expect(normalize('Song - 2011 Remaster')).toBe('song')
    expect(normalize('Song [Remastered 2009]')).toBe('song')
  })
  test('splitArtists', () => {
    expect(splitArtists('A & B, C feat. D')).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('scoreCandidate', () => {
  test('공식 음원(길이·제목·아티스트 일치)은 통과', () => {
    const s = scoreCandidate(target, { videoId: 'aaaaaaaaaaa', title: '밤양갱', artists: ['BIBI'], album: '밤양갱', durationSec: 147 })
    expect(s.score).toBeGreaterThanOrEqual(90)
  })

  test('영문 표기만 있어도 alt 이름으로 통과', () => {
    const s = scoreCandidate(target, { videoId: 'bbbbbbbbbbb', title: 'Bam Yang Gang', artists: ['BIBI'], durationSec: 146 })
    expect(s.score).toBeGreaterThanOrEqual(ACCEPT_SCORE)
  })

  test('라이브/커버는 감점, 길이가 크게 다르면 탈락', () => {
    const live = scoreCandidate(target, { videoId: 'ccccccccccc', title: '밤양갱 (Live)', artists: ['BIBI'], durationSec: 180 })
    expect(live.score).toBeLessThan(ACCEPT_SCORE)
  })

  test('pickBest는 중복 videoId를 한 번만 본다', () => {
    const best = pickBest(target, [
      { videoId: 'ddddddddddd', title: '밤양갱 MR', artists: ['BIBI'], durationSec: 146 },
      { videoId: 'eeeeeeeeeee', title: '밤양갱', artists: ['비비 (BIBI)'], durationSec: 146 },
      { videoId: 'eeeeeeeeeee', title: '밤양갱', artists: ['비비 (BIBI)'], durationSec: 146 },
    ])
    expect(best?.candidate.videoId).toBe('eeeeeeeeeee')
  })
})

describe('실제 검색에서 나온 오답 사례 (2026-12)', () => {
  const good = { titles: ['좋은 날', 'Good Day'], artists: ['아이유', 'IU'], durationSec: 234 }
  test('제목에 아티스트명이 있으면 업로더가 달라도 아티스트 점수', () => {
    const s = scoreCandidate(target, { videoId: 'fffffffffff', title: '비비 (BIBI) - 밤양갱 [가사/Lyrics]', artists: ['웅키'], channel: '웅키', durationSec: 147 })
    expect(s.score).toBeGreaterThanOrEqual(ACCEPT_SCORE)
  })
  test('예능·라이브 무대는 길이가 맞아도 탈락', () => {
    const s = scoreCandidate(good, { videoId: 'ggggggggggg', title: "[DJ티비씨] 히든싱어2 아이유 편 - 2R '좋은 날'", artists: ['DJ티비씨'], durationSec: 234 })
    expect(s.score).toBeLessThan(ACCEPT_SCORE)
  })
  test('안무 연습 영상 감점', () => {
    const s = scoreCandidate(
      { titles: ['Hype Boy'], artists: ['뉴진스', 'NewJeans'], durationSec: 179 },
      { videoId: 'hhhhhhhhhhh', title: "NewJeans (뉴진스) 'Hype Boy' Dance Practice", artists: ['NewJeans'], durationSec: 179 },
    )
    expect(s.score).toBeLessThan(ACCEPT_SCORE)
  })
})

describe('채널 관련도', () => {
  test('같은 곡이면 무관한 채널보다 아티스트 공식 채널, 그보다 Topic 공식 음원을 고른다', () => {
    const lyric = { videoId: 'iiiiiiiiiii', title: '비비 - 밤양갱 (가사)', artists: ['Music Lover'], channel: 'Music Lover', durationSec: 146 }
    const official = { videoId: 'jjjjjjjjjjj', title: 'BIBI (비비) - 밤양갱 (Official Audio)', artists: ['BIBI'], channel: 'BIBI', durationSec: 146 }
    const topic = { videoId: 'kkkkkkkkkkk', title: '밤양갱', artists: ['BIBI'], channel: 'BIBI - Topic', durationSec: 146 }
    const s = [lyric, official, topic].map((c) => scoreCandidate(target, c).score)
    expect(s[0]!).toBeLessThan(s[1]!)
    expect(s[1]!).toBeLessThanOrEqual(s[2]!)
    expect(pickBest(target, [lyric, official, topic])?.candidate.videoId).toBe('kkkkkkkkkkk')
    expect(pickBest(target, [lyric, official])?.candidate.videoId).toBe('jjjjjjjjjjj')
  })

  test('제목만 같은 다른 가수 곡(아티스트 근거 없음)은 길이가 맞아도 탈락', () => {
    const s = scoreCandidate(target, { videoId: 'lllllllllll', title: '밤양갱', artists: ['Someone Else'], channel: 'Someone Else', durationSec: 146 })
    expect(s.score).toBeLessThan(ACCEPT_SCORE)
  })

  test('노래방·커버 채널은 탈락', () => {
    const tj = scoreCandidate(target, { videoId: 'mmmmmmmmmmm', title: '밤양갱 - 비비(BIBI)', artists: ['TJ노래방 공식 유튜브채널'], channel: 'TJ노래방 공식 유튜브채널', durationSec: 146 })
    expect(tj.score).toBeLessThan(ACCEPT_SCORE)
  })

  test('레이블 채널(아티스트명 없음)도 공식 업로드로 인정', () => {
    const s = scoreCandidate(
      { titles: ['Hype Boy'], artists: ['뉴진스', 'NewJeans'], durationSec: 179 },
      { videoId: 'nnnnnnnnnnn', title: "NewJeans (뉴진스) 'Hype Boy' Official Audio", artists: ['HYBE LABELS'], channel: 'HYBE LABELS', durationSec: 179 },
    )
    expect(s.score).toBeGreaterThanOrEqual(ACCEPT_SCORE)
    expect(s.reasons).toContain('label channel +4')
  })

  test('같은 가수의 다른 곡은 길이가 우연히 맞아도 탈락', () => {
    const s = scoreCandidate(
      { titles: ['Whiplash'], artists: ['aespa'], durationSec: 184 },
      { videoId: 'ooooooooooo', title: 'Flights, Not Feelings', artists: ['aespa'], channel: 'aespa', durationSec: 184 },
    )
    expect(s.score).toBeLessThan(ACCEPT_SCORE)
  })

  test('한글 제목 ↔ 로마자 제목(안 겹쳐도 같은 곡)은 깎지 않는다', () => {
    const s = scoreCandidate(
      { titles: ['밤양갱'], artists: ['비비', 'BIBI'], durationSec: 147 },
      { videoId: 'rrrrrrrrrrr', title: 'Bam Yang Gang', artists: ['BIBI'], channel: 'BIBI', durationSec: 147 },
    )
    expect(s.score).toBeGreaterThanOrEqual(ACCEPT_SCORE)
    const withArtist = scoreCandidate(
      { titles: ['좋은 날'], artists: ['아이유', 'IU'], durationSec: 230 },
      { videoId: 'sssssssssss', title: '아이유 - Good Day', artists: ['이지금 [IU Official]'], channel: '이지금 [IU Official]', durationSec: 230 },
    )
    expect(withArtist.score).toBeGreaterThanOrEqual(ACCEPT_SCORE)
  })

  test('공식 채널 라이브 클립보다 다른 채널의 원곡 오디오가 낫다', () => {
    const t = { titles: ['Welcome to the Show'], artists: ['DAY6'], durationSec: 214 }
    const live = { videoId: 'ppppppppppp', title: 'DAY6(데이식스) "Welcome to the Show" LIVE CLIP', artists: ['DAY6'], channel: 'DAY6', durationSec: 214 }
    const audio = { videoId: 'qqqqqqqqqqq', title: "DAY6 (데이식스) 'Welcome to the Show' Official Audio", artists: ['JXS_BP Official'], channel: 'JXS_BP Official', durationSec: 214 }
    expect(pickBest(t, [live, audio])?.candidate.videoId).toBe('qqqqqqqqqqq')
  })
})

describe('Pi에서 나온 오답 사례 (2026-12, 매칭 방식 v2)', () => {
  test('괄호 둘이 붙은 반주 버전 "(Inst.) (Prod. …)"을 원곡으로 고르지 않는다', () => {
    expect(normalize('Without You (Inst.) (Prod. GRAY)')).toBe('without you inst')
    const t = { titles: ['네가 없는 밤 (feat. ASH ISLAND)', 'Without You (feat. ASH ISLAND)'], artists: ['비오', "BE'O"], durationSec: 196 }
    const inst = { videoId: 'aaaaaaaaaa1', title: 'Without You (Inst.) (Prod. GRAY)', artists: ["BE'O_"], channel: "BE'O_", durationSec: 196 }
    const song = { videoId: 'aaaaaaaaaa2', title: 'Without You (Feat. ASH ISLAND) (Prod. GRAY)', artists: ["BE'O_"], channel: "BE'O_", durationSec: 196 }
    expect(scoreCandidate(t, inst).score).toBeLessThan(ACCEPT_SCORE)
    expect(pickBest(t, [inst, song])?.candidate.videoId).toBe('aaaaaaaaaa2')
  })

  test('음악 방송 무대는 길이가 맞아도 탈락', () => {
    const t = { titles: ['FOCUS'], artists: ['Hearts2Hearts'], durationSec: 190 }
    const stage = {
      videoId: 'bbbbbbbbbb1',
      title: '[미방분/4K] Hearts2Hearts - FOCUS | 엠카운트다운 X 메가콘서트 | #엠카운트다운 EP.931 | Mnet 260604 방송',
      artists: ['Mnet K-POP'],
      channel: 'Mnet K-POP',
      durationSec: 190,
    }
    expect(scoreCandidate(t, stage).score).toBeLessThan(ACCEPT_SCORE)
  })

  test("'@ 행사' 제목은 아티스트 채널이 올려도 무대 영상", () => {
    const t = { titles: ['NOT CUTE ANYMORE'], artists: ['아일릿', 'ILLIT'], durationSec: 130 }
    const s = scoreCandidate(t, { videoId: 'ccccccccc01', title: 'ILLIT (아일릿) ‘NOT CUTE ANYMORE ’ @ PRESS START♥', artists: ['ILLIT'], channel: 'ILLIT', durationSec: 133 })
    expect(s.score).toBeLessThan(ACCEPT_SCORE)
  })

  test('리듬 게임 플레이 영상은 탈락', () => {
    const t = { titles: ['UmbRal'], artists: ['카멜리아', 'Camellia'], durationSec: 150 }
    const s = scoreCandidate(t, { videoId: 'dddddddddd1', title: 'Camellia - umbRal (expert) l 451.32pp', artists: ['WaspBs'], channel: 'WaspBs', durationSec: 152 })
    expect(s.score).toBeLessThan(ACCEPT_SCORE)
  })

  test('멤버 솔로·다른 언어 버전(후보에만 있는 ○○ Ver.)은 원곡보다 뒤', () => {
    const t = { titles: ['Angel Bite'], artists: ['투모로우바이투게더', 'TOMORROW X TOGETHER'], durationSec: 180 }
    const solo = { videoId: 'eeeeeeeeee1', title: 'Angel Bite (HUENINGKAI Ver.)', artists: ['TOMORROW X TOGETHER'], channel: 'TOMORROW X TOGETHER - Topic', durationSec: 182 }
    const orig = { videoId: 'eeeeeeeeee2', title: 'Angel Bite', artists: ['TOMORROW X TOGETHER'], channel: 'TOMORROW X TOGETHER - Topic', durationSec: 180 }
    expect(scoreCandidate(t, solo).score).toBeLessThan(ACCEPT_SCORE)
    expect(pickBest(t, [solo, orig])?.candidate.videoId).toBe('eeeeeeeeee2')
  })

  test('영어 버전을 찾으면 같은 버전 표기가 있는 쪽, 원곡과 같은 뜻의 표기는 감점 없음', () => {
    const t = { titles: ['Bestie (English Version)'], artists: ['Jay Park'], durationSec: 170 }
    const kor = { videoId: 'fffffffff01', title: 'Bestie', artists: ['JAY PARK'], channel: 'JAY PARK - Topic', durationSec: 171 }
    const eng = { videoId: 'fffffffff02', title: 'Bestie (English Version)', artists: ['JAY PARK'], channel: 'JAY PARK - Topic', durationSec: 170 }
    expect(pickBest(t, [kor, eng])?.candidate.videoId).toBe('fffffffff02')
    const mv = scoreCandidate({ titles: ['REDRED'], artists: ['CORTIS'], durationSec: 160 }, { videoId: 'fffffffff03', title: "CORTIS (코르티스) 'REDRED' MV (Original Ver.)", artists: ['CORTIS'], channel: 'CORTIS', durationSec: 162 })
    expect(mv.reasons.some((r) => r.includes('ver'))).toBe(false)
  })

  test("꾸밈 글자 제목 'UmbЯal'도 같은 제목 (공식 채널 음원을 고른다)", () => {
    expect(normalize('UmbЯal')).toBe('umbral')
    expect(normalize('ПРИВЕТ')).toBe('привет') // 키릴 문자만 쓴 제목은 그대로
    const t = { titles: ['UmbRal'], artists: ['카멜리아', 'Camellia'], durationSec: 290 }
    const official = { videoId: 'ggggggggg01', title: 'UmbЯal', artists: ['Camellia'], channel: 'Camellia Official', durationSec: 290 }
    expect(scoreCandidate(t, official).score).toBeGreaterThanOrEqual(90)
  })

  test('괄호 없는 feat 뒤의 표식도 남긴다 (페스티벌 무대)', () => {
    expect(normalize("네가 없는 밤 : Be'O feat. ASH ISLAND (MEGA SUMMER FESTIVAL)")).toBe('네가 없는 밤 be o mega summer festival')
    expect(normalize('Save Yourself - litmus ft miori celesta')).toBe('save yourself litmus')
    expect(normalize('네가 없는 밤 (Without You)')).toBe('네가 없는 밤 without you') // 'Without' 속 with는 feat 표기가 아니다
  })

  test("'Originally Performed By' 커버 음원은 Topic 채널이어도 탈락", () => {
    const t = { titles: ['Enemy (From Arcane: League of Legends)'], artists: ['Imagine Dragons & JID'], durationSec: 173 }
    const s = scoreCandidate(t, {
      videoId: 'hhhhhhhhh01',
      title: 'Enemy (From "the series Arcane League of Legends") (Originally Perfomed By Imagine Dragons,...', // 실제 제목 (오타·잘림 그대로)
      artists: ['Release'],
      channel: 'Release - Topic',
      durationSec: 172,
    })
    expect(s.score).toBeLessThan(ACCEPT_SCORE)
  })
})

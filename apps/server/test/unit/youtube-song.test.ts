/** YouTube 검색 결과 → 곡: 제목 다듬기 · 아티스트 고르기 · 길이로 거르기 · 썸네일 (실제 검색 결과 제목들, 2026-12) */
import { describe, expect, test } from 'bun:test'
import { cleanTitle, songOf, thumbnailOf, type VideoResult } from '../../src/sources/youtube-song.ts'

const video = (title: string, channel: string, durationSec: number | null = 215, videoId = 'v7bnOxV4jAc'): VideoResult => ({
  videoId,
  title,
  channel,
  artists: [channel.replace(/ - Topic$/, '')],
  durationSec,
})

describe('cleanTitle', () => {
  test('[태그]·꾸밈 괄호·방송 정보를 걷어낸다', () => {
    expect(cleanTitle('[MV] IU(아이유)_LILAC(라일락)')).toBe('IU(아이유)_LILAC(라일락)')
    expect(cleanTitle('IU(아이유) - LILAC (라일락) (Audio)')).toBe('IU(아이유) - LILAC (라일락)')
    expect(cleanTitle('아이유(IU) - 라일락 [가사/Lyrics]')).toBe('아이유(IU) - 라일락')
    expect(cleanTitle('라일락 (LILAC) - 아이유 (IU) [뮤직뱅크/Music Bank] | KBS 210326 방송')).toBe('라일락 (LILAC) - 아이유 (IU)')
    expect(cleanTitle('IU(아이유) - LILAC(라일락) @인기가요 inkigayo 20210328')).toBe('IU(아이유) - LILAC(라일락)')
    expect(cleanTitle('Someone - Song (Official Music Video)')).toBe('Someone - Song')
    expect(cleanTitle('NewJeans (뉴진스) - Ditto (Color Coded Lyrics)')).toBe('NewJeans (뉴진스) - Ditto')
    // 한글 모음 'ᅵ'를 세로줄 대신, 끝에 붙은 '가사'·'/ 가사'
    expect(cleanTitle('검정치마 - EVERYTHING ᅵ가사/Lyrics')).toBe('검정치마 - EVERYTHING')
    expect(cleanTitle('검정치마 - EVERYTHING [TEAM BABY]ㅣ가사/Lyrics')).toBe('검정치마 - EVERYTHING')
    expect(cleanTitle('검정치마 - EVERYTHING 가사')).toBe('검정치마 - EVERYTHING')
    expect(cleanTitle('검정치마 - Wait More (OST) / 가사')).toBe('검정치마 - Wait More (OST)')
    expect(cleanTitle('Song / Remix')).toBe('Song / Remix')
  })

  test('곡 정보인 괄호는 남긴다: 버전·리믹스·라이브', () => {
    expect(cleanTitle('아이유 - 라일락 (Acoustic Ver.)')).toBe('아이유 - 라일락 (Acoustic Ver.)')
    expect(cleanTitle('아이유 - 라일락 (시티팝 리믹스) IU - LILAC (Citypop remix)')).toBe('아이유 - 라일락 (시티팝 리믹스) IU - LILAC (Citypop remix)')
    expect(cleanTitle('Song (Live Video)')).toBe('Song (Live Video)')
  })

  test('전부 꾸밈이면 원래 제목', () => {
    expect(cleanTitle('[MV]')).toBe('[MV]')
  })
})

describe('songOf', () => {
  test("'아티스트 - 제목'은 나눠 쓴다", () => {
    expect(songOf(video('[MV] Moonlit Band - Paper Boat (Official Video)', 'Indie Label Records'))).toMatchObject({
      artist: 'Moonlit Band',
      title: 'Paper Boat',
      durationMs: 215_000,
    })
  })

  test('Topic 채널은 채널이 아티스트, 제목이 곧 곡 이름 (줄표가 있어도 자르지 않는다)', () => {
    expect(songOf(video('Lilac', 'IU - Topic'))).toMatchObject({ artist: 'IU', title: 'Lilac' })
    expect(songOf(video('Love - Shot', 'EXO - Topic'))).toMatchObject({ artist: 'EXO', title: 'Love - Shot' })
  })

  test("'제목 - 아티스트'로 거꾸로 쓴 제목은 채널 이름을 보고 바로잡는다", () => {
    expect(songOf(video('라일락 (LILAC) - 이지금 (IU) | 1theK', '이지금 [IU Official]'))).toMatchObject({ artist: '이지금 (IU)', title: '라일락 (LILAC)' })
  })

  test('제목 안에 채널 이름이 있어도(커버) 괄호 밖이 곡 이름이면 그대로', () => {
    expect(songOf(video('NewJeans - Hype Boy (Cover by Jay)', 'Jay Covers'))).toMatchObject({ artist: 'NewJeans', title: 'Hype Boy (Cover by Jay)' })
  })

  test('나눌 수 없으면 채널 이름이 아티스트 (VEVO·Official은 뗀다)', () => {
    expect(songOf(video("[IU] '라일락(LILAC)' DANCE PRACTICE", '이지금 [IU Official]'))).toMatchObject({
      artist: '이지금 [IU Official]',
      title: "'라일락(LILAC)' DANCE PRACTICE",
    })
    expect(songOf(video('Shape of You', 'EdSheeranVEVO'))).toMatchObject({ artist: 'EdSheeran', title: 'Shape of You' })
  })

  test('곡 길이가 아니면 뺀다: 쇼츠, 풀 앨범, 길이 없는 라이브', () => {
    expect(songOf(video('Short', 'A', 20))).toBeNull()
    expect(songOf(video('[Full Album] 아이유 (IU) - LILAC', 'A', 2194))).toBeNull()
    expect(songOf(video('LIVE', 'A', null))).toBeNull()
    expect(songOf(video('Ok', 'A', 30))).not.toBeNull()
  })

  test('잘못된 영상 id는 받지 않는다', () => {
    expect(songOf(video('Song', 'A', 200, 'bad id'))).toBeNull()
  })
})

describe('썸네일', () => {
  test('서명 붙은 축소 주소 → 원본 주소. 다른 영상·다른 호스트면 버린다', () => {
    const id = 'v7bnOxV4jAc'
    expect(thumbnailOf(id, `https://i.ytimg.com/vi/${id}/hq720.jpg?sqp=-oaymwEc&rs=AOn4CLA`)).toBe(`https://i.ytimg.com/vi/${id}/hq720.jpg`)
    expect(thumbnailOf(id, `https://i9.ytimg.com/vi_webp/${id}/mqdefault.webp`)).toBe(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`)
    // 4:3(검은 띠)는 띠 없는 16:9로
    expect(thumbnailOf(id, `https://i.ytimg.com/vi/${id}/hqdefault.jpg?sqp=x`)).toBe(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`)
    expect(thumbnailOf(id, 'https://i.ytimg.com/vi/AAAAAAAAAAA/hq720.jpg')).toBeNull()
    expect(thumbnailOf(id, `https://evil.example/vi/${id}/hq720.jpg`)).toBeNull()
    expect(thumbnailOf(id, undefined)).toBeNull()
  })

  test('검색 결과에 썸네일이 없으면 영상 id로 만든 기본 썸네일', () => {
    expect(songOf(video('Song', 'A'))!.artworkUrl).toBe('https://i.ytimg.com/vi/v7bnOxV4jAc/mqdefault.jpg')
  })
})

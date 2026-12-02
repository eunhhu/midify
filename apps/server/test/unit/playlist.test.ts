import { describe, expect, test } from 'bun:test'
import { buildQueuePlaylist, locate, parseTrackPlaylist, PlaylistParseError } from '../../src/hls/playlist.ts'

const FFMPEG_VOD = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-MAP:URI="init.mp4"
#EXTINF:6.013968,
seg_00000.m4s
#EXTINF:5.990748,
seg_00001.m4s
#EXTINF:2.159819,
seg_00002.m4s
#EXT-X-ENDLIST
`

const track = parseTrackPlaylist(FFMPEG_VOD)
const resolveUri = (id: number, uri: string) => `/hls/tracks/${id}/${uri}`

describe('parseTrackPlaylist', () => {
  test('ffmpeg fMP4 VOD 출력 파싱', () => {
    expect(track.init).toBe('init.mp4')
    expect(track.segments.map((s) => s.uri)).toEqual(['seg_00000.m4s', 'seg_00001.m4s', 'seg_00002.m4s'])
    expect(track.segments[2]!.duration).toBeCloseTo(2.159819, 6)
  })

  test('ENDLIST 없는 플레이리스트 거부', () => {
    expect(() => parseTrackPlaylist(FFMPEG_VOD.replace('#EXT-X-ENDLIST', ''))).toThrow(PlaylistParseError)
  })

  test('init 없는(TS) 플레이리스트 거부', () => {
    expect(() => parseTrackPlaylist(FFMPEG_VOD.replace(/#EXT-X-MAP.*\n/, ''))).toThrow(PlaylistParseError)
  })
})

describe('buildQueuePlaylist', () => {
  const trackLen = 6.013968 + 5.990748 + 2.159819

  test('곡 사이 DISCONTINUITY + 곡별 MAP, timeline은 EXTINF 합과 일치', () => {
    const q = buildQueuePlaylist(
      [
        { trackId: 1, playlist: track },
        { trackId: 2, playlist: track },
      ],
      { resolveUri },
    )
    expect(q.playableCount).toBe(2)
    expect(q.m3u8.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(1)
    expect(q.m3u8.match(/#EXT-X-MAP/g)).toHaveLength(2)
    expect(q.m3u8).toContain('#EXT-X-MAP:URI="/hls/tracks/2/init.mp4"')
    expect(q.m3u8).toContain('#EXT-X-TARGETDURATION:7')
    expect(q.m3u8.trimEnd().endsWith('#EXT-X-ENDLIST')).toBe(true)
    expect(q.timeline[0]).toEqual({ index: 0, trackId: 1, start: 0, duration: trackLen })
    expect(q.timeline[1]!.start).toBeCloseTo(trackLen, 9)
    expect(q.totalDuration).toBeCloseTo(trackLen * 2, 9)
  })

  test('준비 안 된 곡에서 멈춘다 (뒤 곡이 준비돼 있어도)', () => {
    const q = buildQueuePlaylist(
      [
        { trackId: 1, playlist: track },
        { trackId: 2, playlist: null },
        { trackId: 3, playlist: track },
      ],
      { resolveUri },
    )
    expect(q.playableCount).toBe(1)
    expect(q.m3u8).not.toContain('/hls/tracks/3/')
  })

  test('limit으로 클라이언트가 받은 timeline 길이에 맞춘다', () => {
    const entries = [1, 2, 3].map((trackId) => ({ trackId, playlist: track }))
    const q = buildQueuePlaylist(entries, { resolveUri, limit: 2 })
    expect(q.playableCount).toBe(2)
    expect(q.m3u8).not.toContain('/hls/tracks/3/')
  })
})

describe('locate', () => {
  const tl = [
    { index: 0, trackId: 1, start: 0, duration: 10 },
    { index: 1, trackId: 2, start: 10, duration: 5 },
    { index: 2, trackId: 3, start: 15, duration: 20 },
  ]
  test.each([
    [0, 0],
    [9.99, 0],
    [10, 1],
    [14.9, 1],
    [15, 2],
    [100, 2],
  ])('t=%p → %p', (t, idx) => expect(locate(tl, t)).toBe(idx))
  test('빈 timeline', () => expect(locate([], 3)).toBe(-1))
})

describe('스트림 시작 위치 (커서 기준)', () => {
  test('baseIndex: timeline.index는 큐 인덱스', () => {
    const q = buildQueuePlaylist(
      [
        { trackId: 7, playlist: track },
        { trackId: 8, playlist: track },
      ],
      { resolveUri, baseIndex: 5 },
    )
    expect(q.timeline.map((t) => t.index)).toEqual([5, 6])
    expect(q.m3u8.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(1)
  })
})

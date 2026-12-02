/**
 * 큐 전체를 하나의 HLS(VOD) 스트림으로 이어 붙인다.
 *
 * 왜: iOS PWA는 백그라운드에서 `ended → src 교체 → play()`가 막히는 경우가 있다.
 * 큐가 하나의 스트림이면 미디어 엘리먼트가 곡 경계에서 끝나지 않으므로 그 순간 자체가 없다.
 *
 * playlist와 timeline은 반드시 같은 함수에서 같은 EXTINF 값으로 만든다.
 * (클라이언트는 timeline으로 currentTime → 현재 곡을 판정하므로, 둘이 어긋나면 메타데이터가 틀어진다.)
 */

export interface Segment {
  uri: string
  duration: number
}

export interface TrackPlaylist {
  /** fMP4 init 세그먼트 (EXT-X-MAP URI), 트랙 디렉터리 기준 상대 경로 */
  init: string
  segments: Segment[]
}

export interface QueueEntry {
  trackId: number
  /** null = 아직 인제스트 안 됨 */
  playlist: TrackPlaylist | null
}

export interface TimelineEntry {
  index: number
  trackId: number
  /** 큐 스트림 기준 시작 시각(초) */
  start: number
  duration: number
}

export interface QueuePlaylist {
  m3u8: string
  timeline: TimelineEntry[]
  /** 스트림에 들어간 곡 수 (시작 곡부터 연속으로 준비된 곡들) */
  playableCount: number
  totalDuration: number
}

export class PlaylistParseError extends Error {}

/** ffmpeg가 만든 트랙 단위 VOD 플레이리스트(fMP4) 파싱 */
export function parseTrackPlaylist(text: string): TrackPlaylist {
  const lines = text.split(/\r?\n/).map((l) => l.trim())
  if (lines[0] !== '#EXTM3U') throw new PlaylistParseError('missing #EXTM3U')

  let init: string | null = null
  const segments: Segment[] = []
  let pending: number | null = null
  let ended = false

  for (const line of lines.slice(1)) {
    if (!line) continue
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = /URI="([^"]+)"/.exec(line)
      if (!m?.[1]) throw new PlaylistParseError(`bad EXT-X-MAP: ${line}`)
      if (init !== null && init !== m[1]) throw new PlaylistParseError('multiple init segments not supported')
      init = m[1]
    } else if (line.startsWith('#EXTINF:')) {
      const d = Number.parseFloat(line.slice('#EXTINF:'.length))
      if (!Number.isFinite(d) || d <= 0) throw new PlaylistParseError(`bad EXTINF: ${line}`)
      pending = d
    } else if (line === '#EXT-X-ENDLIST') {
      ended = true
    } else if (!line.startsWith('#')) {
      if (pending === null) throw new PlaylistParseError(`segment without EXTINF: ${line}`)
      segments.push({ uri: line, duration: pending })
      pending = null
    }
  }

  if (!init) throw new PlaylistParseError('missing EXT-X-MAP (expected fMP4 segments)')
  if (!ended) throw new PlaylistParseError('missing #EXT-X-ENDLIST (expected VOD playlist)')
  if (segments.length === 0) throw new PlaylistParseError('no segments')
  return { init, segments }
}

export interface BuildOptions {
  /** 세그먼트/init의 최종 URL. 예) (id, uri) => `/hls/tracks/${id}/${uri}` */
  resolveUri: (trackId: number, uri: string) => string
  /** 앞에서부터 최대 몇 곡까지 넣을지 (클라이언트가 받은 timeline과 정확히 맞추기 위함) */
  limit?: number
  /** entries[0]이 큐의 몇 번째 곡인지. timeline.index는 큐 인덱스다 */
  baseIndex?: number
}

const fmt = (n: number) => n.toFixed(6)

export function buildQueuePlaylist(entries: QueueEntry[], opts: BuildOptions): QueuePlaylist {
  const timeline: TimelineEntry[] = []
  const body: string[] = []
  let cursor = 0
  let maxSeg = 1
  const limit = opts.limit ?? Number.POSITIVE_INFINITY

  for (const [i, entry] of entries.entries()) {
    // 아직 준비 안 된 곡에서 멈춘다: 스트림은 시작 곡부터 연속이어야 한다.
    if (!entry.playlist || i >= limit) break
    const { init, segments } = entry.playlist

    if (i > 0) body.push('#EXT-X-DISCONTINUITY')
    body.push(`#EXT-X-MAP:URI="${opts.resolveUri(entry.trackId, init)}"`)

    let duration = 0
    for (const seg of segments) {
      body.push(`#EXTINF:${fmt(seg.duration)},`, opts.resolveUri(entry.trackId, seg.uri))
      duration += seg.duration
      maxSeg = Math.max(maxSeg, seg.duration)
    }

    timeline.push({ index: (opts.baseIndex ?? 0) + i, trackId: entry.trackId, start: cursor, duration })
    cursor += duration
  }

  const m3u8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${Math.ceil(maxSeg)}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    ...body,
    '#EXT-X-ENDLIST',
    '',
  ].join('\n')

  return { m3u8, timeline, playableCount: timeline.length, totalDuration: cursor }
}

/** currentTime(큐 스트림 기준) → timeline 인덱스. 이진 탐색. */
export function locate(timeline: TimelineEntry[], t: number): number {
  let lo = 0
  let hi = timeline.length - 1
  if (hi < 0) return -1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (timeline[mid]!.start <= t) lo = mid
    else hi = mid - 1
  }
  return lo
}

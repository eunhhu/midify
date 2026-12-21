import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { env } from '../env.ts'
import { parseTrackPlaylist, type TrackPlaylist } from './playlist.ts'

export const tracksDir = () => join(env.mediaDir, 'tracks')
export const trackDir = (trackId: number) => join(tracksDir(), String(trackId))

/** 정적 파일 라우트가 허용하는 파일명. 이 밖은 전부 404. */
export const TRACK_FILE = /^(index\.m3u8|init\.mp4|seg_\d{5}\.m4s|cover\.jpg)$/

export const contentType = (file: string) =>
  file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : file.endsWith('.jpg') ? 'image/jpeg' : 'audio/mp4'

/** 큐 플레이리스트에 들어가는 세그먼트 URL. rev가 바뀌면 URL이 바뀌므로 영구 캐시해도 안전 */
export const segmentUrl = (trackId: number, uri: string, rev: number) => `/hls/tracks/${trackId}/${uri}?r=${rev}`

const cache = new Map<number, TrackPlaylist>()

/** 트랙 플레이리스트는 인제스트 후 바뀌지 않으므로 메모리에 캐시. 재인제스트·정리 시 invalidate. */
export async function readTrackPlaylist(trackId: number): Promise<TrackPlaylist | null> {
  const hit = cache.get(trackId)
  if (hit) return hit
  try {
    const pl = parseTrackPlaylist(await readFile(join(trackDir(trackId), 'index.m3u8'), 'utf8'))
    cache.set(trackId, pl)
    return pl
  } catch {
    return null
  }
}

export const invalidateTrack = (trackId: number) => cache.delete(trackId)

export async function dirSize(dir: string): Promise<number> {
  let total = 0
  for (const f of await readdir(dir)) total += (await stat(join(dir, f))).size
  return total
}

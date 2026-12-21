/**
 * 오프라인 저장: 기기(웹·맥 앱)가 곡을 m4a 파일 하나로 통째로 받아 두고 인터넷 없이 튼다.
 * 서버는 지금 큐 근처의 곡만 받아 두므로, 저장하려는 곡이 아직 없으면(또는 캐시 정리로 지워졌으면) 여기서 낮은 우선순위로 받기 시작한다.
 * 기기는 준비됐는지 물어보다가(status) ready가 되면 파일을 받는다. rev가 바뀌면(다시 맞춘 곡) 다시 받는다.
 */
import { join } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets } from '../db/schema.ts'
import { toM4a } from '../hls/m4a.ts'
import { readTrackPlaylist, trackDir } from '../hls/store.ts'
import { enqueueIngest, PRIORITY } from '../ingest/jobs.ts'
import { type ItemStatus, resolveTracks, summariesByTrackIds, type TrackSummary } from './tracks.ts'

export interface OfflineTrack extends TrackSummary {
  trackId: number
  status: ItemStatus
  /** 음원 버전 (다시 받으면 +1). 기기에 받아 둔 것과 다르면 다시 받는다 */
  rev: number
  error: string | null
  /** 음량 평준화용 (QueueItem.loudnessDb와 같음): 기기에 저장해 두고 오프라인 재생에서도 쓴다 */
  loudnessDb: number | null
}

/**
 * 곡 키들의 준비 상태 (입력 순서, 중복·못 찾은 곡은 빠짐).
 * ingest면 아직 준비 안 된 곡을 받기 시작한다 (실패한 곡은 그대로: 수동 재시도만). 받아 둔 곡의 rev만 확인할 땐 false
 */
export async function offlineTracks(user: { id: number }, keys: number[], ingest: boolean): Promise<OfflineTrack[]> {
  const ids = [...new Set((await resolveTracks(keys, user)).filter((id): id is number => id !== undefined))]
  if (ids.length === 0) return []
  if (ingest) await enqueueIngest(ids, PRIORITY.offline)
  const meta = await db
    .select({ trackId: assets.trackId, rev: assets.rev, error: assets.error, loudnessDb: assets.loudnessDb })
    .from(assets)
    .where(inArray(assets.trackId, ids))
  const byId = new Map(meta.map((m) => [m.trackId, m]))
  return (await summariesByTrackIds(ids)).map((s) => {
    const m = byId.get(s.trackId!)
    return { ...s, trackId: s.trackId!, status: s.status ?? 'pending', rev: m?.rev ?? 0, error: m?.error ?? null, loudnessDb: m?.loudnessDb ?? null }
  })
}

type OfflineFile = { bytes: Uint8Array<ArrayBuffer>; rev: number }

/**
 * 최근에 만든 파일 몇 개를 들고 있는다 (곡당 3~5MB). 맥 앱은 곡을 이 파일로 스트리밍해서
 * 한 곡에 바이트 범위 요청이 여러 번 온다: 요청마다 조각을 다시 읽어 붙이지 않게
 */
const BUILT_MAX = 8
const built = new Map<number, OfflineFile>()

/** 받아 둔 HLS 조각을 이어 m4a 하나로. 아직 없으면(준비 전·캐시 정리로 지워짐) null */
export async function offlineFile(trackId: number): Promise<OfflineFile | null> {
  const [asset] = await db.select({ status: assets.status, rev: assets.rev }).from(assets).where(eq(assets.trackId, trackId))
  if (asset?.status !== 'ready') return null
  const hit = built.get(trackId)
  if (hit?.rev === asset.rev) {
    built.delete(trackId) // 가장 최근 것으로
    built.set(trackId, hit)
    return hit
  }
  const pl = await readTrackPlaylist(trackId)
  if (!pl) return null
  const dir = trackDir(trackId)
  try {
    const init = await Bun.file(join(dir, pl.init)).bytes()
    const segments = await Promise.all(pl.segments.map((s) => Bun.file(join(dir, s.uri)).bytes()))
    const f = { bytes: toM4a(init, segments), rev: asset.rev }
    built.delete(trackId)
    built.set(trackId, f)
    for (const old of built.keys()) {
      if (built.size <= BUILT_MAX) break
      built.delete(old)
    }
    return f
  } catch (e) {
    // 읽는 사이 캐시 정리로 지워짐 → 다시 준비부터
    if ((e as { code?: string }).code === 'ENOENT') return null
    throw e
  }
}

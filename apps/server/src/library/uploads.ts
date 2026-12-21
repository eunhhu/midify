/**
 * 회원이 직접 올린 음원 (tracks.source = 'upload').
 *
 * 누가 듣나: 공개면 회원 누구나(검색·홈에도 나온다). 나만이면 올린 사람, 그리고 올린 사람이 지금 공유 중인 플레이리스트에
 * 들어 있는 동안은 회원 누구나 (링크를 받은 사람이 듣도록). 공유를 끊거나 그 플레이리스트에서 빼면 바로 막힌다 —
 * 복사해 간 플레이리스트·큐에서도. 곡 번호가 작은 정수라, 공유 중인 '나만' 곡은 '비공개'라기보다 '목록에 안 나옴'에 가깝다.
 *
 * 막는 자리: 곡 키 풀기(tracks.ts resolveTracks), 큐에 넣기(queue/service.ts), 큐 상태(못 듣는 곡은 failed),
 * 음원 파일(routes/hls.ts). 올린 곡은 다시 받을 곳이 없으니 캐시 정리·재인제스트·매칭에서 빠진다.
 */
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { and, arrayOverlaps, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, likes, playlists, tracks } from '../db/schema.ts'
import { env } from '../env.ts'
import { writeHls } from '../hls/fmp4.ts'
import { dirSize, invalidateTrack, trackDir, tracksDir } from '../hls/store.ts'
import { BadMediaError, extractCover, ffmpegBins, measureLoudness, probe, transcode } from '../uploads/ffmpeg.ts'
import type { User } from '../users.ts'
import { summaryOf, type TrackSummary } from './tracks.ts'

/** Cloudflare 터널이 받는 요청 본문은 100MB까지 → 여유를 두고 */
export const UPLOAD_MAX_BYTES = 90 * 1024 * 1024
export const UPLOAD_MAX_SEC = 30 * 60
/** 올린 곡은 지우지 않으므로(캐시가 아니다) 사람마다 총량을 둔다 */
export const uploadQuotaBytes = () => Number(Bun.env.UPLOAD_QUOTA_GB ?? 5) * 1e9

export const uploadsEnabled = () => ffmpegBins() !== null

// ---------------------------------------------------------------- 접근

/** 주어진 trackId 중 이 사람이 못 듣는 올린 곡 (올린 곡이 아니면 늘 들을 수 있다) */
export async function blockedUploads(userId: number, trackIds: number[]): Promise<Set<number>> {
  const ids = [...new Set(trackIds)]
  const blocked = new Set<number>()
  if (!ids.length) return blocked
  const rows = await db
    .select({ id: tracks.id, uploaderId: tracks.uploaderId, isPublic: tracks.isPublic, deletedAt: tracks.deletedAt })
    .from(tracks)
    .where(and(inArray(tracks.id, ids), eq(tracks.source, 'upload')))
  const maybe = rows.filter((r) => {
    if (r.deletedAt) blocked.add(r.id)
    return !r.deletedAt && !r.isPublic && r.uploaderId !== userId
  })
  if (!maybe.length) return blocked
  // 올린 사람이 지금 공유 중인 플레이리스트에 들어 있나
  const lists = await db
    .select({ userId: playlists.userId, trackIds: playlists.trackIds })
    .from(playlists)
    .where(
      and(
        isNotNull(playlists.shareToken),
        inArray(playlists.userId, [...new Set(maybe.map((r) => r.uploaderId!))]),
        arrayOverlaps(playlists.trackIds, maybe.map((r) => r.id)),
      ),
    )
  for (const r of maybe) if (!lists.some((l) => l.userId === r.uploaderId && l.trackIds.includes(r.id))) blocked.add(r.id)
  return blocked
}

/** 음원 파일 요청마다 DB를 보지 않게: (사람, 곡) → 들을 수 있나, 30초 */
const fileCache = new Map<string, { at: number; ok: boolean }>()
let uploadIds: { at: number; ids: Set<number> } | null = null

/** routes/hls.ts: 이 곡 파일을 줘도 되나. 올린 곡이 아니면 바로 true */
export async function canReadTrackFile(userId: number, trackId: number): Promise<boolean> {
  if (!uploadIds || Date.now() - uploadIds.at > 30_000) {
    const rows = await db.select({ id: tracks.id }).from(tracks).where(eq(tracks.source, 'upload'))
    uploadIds = { at: Date.now(), ids: new Set(rows.map((r) => r.id)) }
  }
  if (!uploadIds.ids.has(trackId)) return true
  const key = `${userId}:${trackId}`
  const hit = fileCache.get(key)
  if (hit && Date.now() - hit.at < 30_000) return hit.ok
  const ok = !(await blockedUploads(userId, [trackId])).has(trackId)
  if (fileCache.size > 5000) fileCache.clear()
  fileCache.set(key, { at: Date.now(), ok })
  return ok
}

/** 공개 범위·지우기·공유를 바꾸면 바로 반영되게 */
export function forgetUploadAccess() {
  fileCache.clear()
  uploadIds = null
}

// ---------------------------------------------------------------- 목록

export interface UploadInfo extends TrackSummary {
  isPublic: boolean
  error: string | null
  sizeBytes: number | null
  createdAt: string
}

async function infos(rows: (typeof tracks.$inferSelect)[]): Promise<UploadInfo[]> {
  if (!rows.length) return []
  const meta = await db
    .select({ trackId: assets.trackId, status: assets.status, error: assets.error, sizeBytes: assets.sizeBytes })
    .from(assets)
    .where(inArray(assets.trackId, rows.map((r) => r.id)))
  const byId = new Map(meta.map((m) => [m.trackId, m]))
  return rows.map((r) => {
    const m = byId.get(r.id)
    return { ...summaryOf(r, m?.status ?? null), isPublic: !!r.isPublic, error: m?.error ?? null, sizeBytes: m?.sizeBytes ?? null, createdAt: r.createdAt.toISOString() }
  })
}

export async function myUploads(user: User): Promise<UploadInfo[]> {
  const rows = await db
    .select()
    .from(tracks)
    .where(and(eq(tracks.source, 'upload'), eq(tracks.uploaderId, user.id), isNull(tracks.deletedAt)))
    .orderBy(desc(tracks.createdAt))
  return infos(rows)
}

export async function usedBytes(user: User): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`coalesce(sum(${assets.sizeBytes}), 0)::bigint` })
    .from(assets)
    .innerJoin(tracks, eq(tracks.id, assets.trackId))
    .where(and(eq(tracks.source, 'upload'), eq(tracks.uploaderId, user.id), isNull(tracks.deletedAt)))
  return Number(r?.n ?? 0)
}

/** 홈 '새로 올라온 곡': 다 받은 공개 곡 (내 곡은 '나만'이어도) */
export async function recentUploads(user: User, limit = 12): Promise<TrackSummary[]> {
  const rows = await db
    .select({ t: tracks })
    .from(tracks)
    .innerJoin(assets, eq(assets.trackId, tracks.id))
    .where(and(eq(tracks.source, 'upload'), isNull(tracks.deletedAt), eq(assets.status, 'ready'), or(eq(tracks.isPublic, true), eq(tracks.uploaderId, user.id))))
    .orderBy(desc(tracks.createdAt))
    .limit(limit)
  return rows.map((r) => summaryOf(r.t, 'ready'))
}

/** 검색: 제목·아티스트·앨범에 들어 있으면 (공개 곡 + 내 곡) */
export async function searchUploads(user: User, q: string, limit = 10): Promise<TrackSummary[]> {
  const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 5)
  if (!words.length) return []
  const like = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const rows = await db
    .select({ t: tracks })
    .from(tracks)
    .innerJoin(assets, eq(assets.trackId, tracks.id))
    .where(
      and(
        eq(tracks.source, 'upload'),
        isNull(tracks.deletedAt),
        eq(assets.status, 'ready'),
        or(eq(tracks.isPublic, true), eq(tracks.uploaderId, user.id)),
        ...words.map((w) => or(ilike(tracks.title, like(w)), ilike(tracks.artist, like(w)), ilike(tracks.album, like(w)))),
      ),
    )
    .orderBy(desc(tracks.createdAt))
    .limit(limit)
  return rows.map((r) => summaryOf(r.t, 'ready'))
}

// ---------------------------------------------------------------- 올리기

export class UploadError extends Error {
  constructor(
    readonly code: 'too_big' | 'quota' | 'bad_media' | 'too_long' | 'busy' | 'disabled',
    message: string,
  ) {
    super(message)
  }
}

/** 변환은 CPU를 많이 쓴다: 서버 전체 동시 2개, 사람마다 1개 */
let running = 0
const waiting: (() => void)[] = []
const busyUsers = new Set<number>()
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => waiting.push(r))
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

/** 파일 이름 → 제목 (태그가 없을 때): 확장자·앞 번호('01 - ') 떼고 */
export const titleFromName = (name: string) =>
  name
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/^\d{1,3}[\s._-]+/, '')
    .replace(/_/g, ' ')
    .trim()
    .slice(0, 200) || 'Untitled'

/**
 * 받은 파일 → 곡. 형식·길이는 바로 확인해서 틀리면 던지고, 곡 행을 만든 뒤 변환은 뒤에서 한다 (status 'processing' → 'ready'/'failed').
 * 큰 파일 변환을 요청 안에서 기다리면 연결이 끊길 수 있다
 */
export async function createUpload(user: User, file: Blob, name: string, isPublic: boolean): Promise<UploadInfo> {
  if (!uploadsEnabled()) throw new UploadError('disabled', '이 서버에선 음원을 올릴 수 없어요')
  if (file.size > UPLOAD_MAX_BYTES) throw new UploadError('too_big', `파일이 너무 커요 (${Math.round(UPLOAD_MAX_BYTES / 1024 / 1024)}MB까지)`)
  if ((await usedBytes(user)) + file.size > uploadQuotaBytes()) throw new UploadError('quota', '올릴 수 있는 용량을 다 썼어요. 안 듣는 곡을 지워 주세요')
  if (busyUsers.has(user.id)) throw new UploadError('busy', '앞에 올린 곡을 바꾸는 중이에요. 잠시 후 다시 올려 주세요')
  busyUsers.add(user.id)

  let tmp: string | null = null
  let handedOff = false
  try {
    await mkdir(join(env.mediaDir, 'tmp'), { recursive: true })
    tmp = await mkdtemp(join(env.mediaDir, 'tmp', 'upload-'))
    const src = join(tmp, 'source') // 확장자 없이: ffmpeg가 내용으로 형식을 고른다 (형식은 probe가 목록으로 거른다)
    await Bun.write(src, file)
    let p
    try {
      p = await probe(src)
    } catch (e) {
      if (e instanceof BadMediaError) throw new UploadError('bad_media', e.message)
      throw e
    }
    if (p.durationSec > UPLOAD_MAX_SEC) throw new UploadError('too_long', `${UPLOAD_MAX_SEC / 60}분이 넘는 파일은 올릴 수 없어요`)

    const [row] = await db
      .insert(tracks)
      .values({
        source: 'upload',
        uploaderId: user.id,
        isPublic,
        title: p.title ?? titleFromName(name),
        artist: p.artist ?? user.name,
        album: p.album,
        genre: p.genre,
        durationMs: Math.round(p.durationSec * 1000),
      })
      .returning()
    await db.insert(assets).values({ trackId: row!.id, status: 'processing', sourceCodec: p.codec })
    forgetUploadAccess()
    handedOff = true
    const dir = tmp
    void slot(() => finish(row!.id, src, dir, p.coverStream)).finally(() => busyUsers.delete(user.id))
    return (await infos([row!]))[0]!
  } finally {
    if (!handedOff) {
      busyUsers.delete(user.id)
      if (tmp) await rm(tmp, { recursive: true, force: true })
    }
  }
}

const isDeleted = async (trackId: number) => !!(await db.select({ d: tracks.deletedAt }).from(tracks).where(eq(tracks.id, trackId)))[0]?.d

/** 뒤에서: 변환 → HLS → 곡 폴더로, 음량·커버. 실패하면 failed + 이유 (목록에서 지울 수 있다) */
async function finish(trackId: number, src: string, tmp: string, coverStream: number | null) {
  try {
    const m4a = join(tmp, 'audio.m4a')
    const [loudnessDb] = await Promise.all([measureLoudness(src), transcode(src, m4a)])
    const out = join(tmp, 'hls')
    const hls = await writeHls(new Uint8Array(await Bun.file(m4a).arrayBuffer()), out)
    const hasCover = coverStream !== null && (await extractCover(src, coverStream, join(out, 'cover.jpg')))
    // 바꾸는 동안 지웠으면 여기서 끝 (지운 곡을 되살리면 총량에도 안 잡히고 아무도 못 지운다)
    if (await isDeleted(trackId)) return
    await mkdir(tracksDir(), { recursive: true })
    await rm(trackDir(trackId), { recursive: true, force: true })
    await rename(out, trackDir(trackId))
    invalidateTrack(trackId)
    const sizeBytes = await dirSize(trackDir(trackId))
    const done = await db.transaction(async (tx) => {
      // 아직 바꾸는 중이고 지우지 않은 곡일 때만 (위 확인과 여기 사이에 지웠을 수도)
      const [t] = await tx.select({ deletedAt: tracks.deletedAt }).from(tracks).where(eq(tracks.id, trackId)).for('update')
      if (!t || t.deletedAt) return false
      if (hasCover) await tx.update(tracks).set({ artworkUrl: `/hls/tracks/${trackId}/cover.jpg` }).where(eq(tracks.id, trackId))
      const r = await tx
        .update(assets)
        .set({ status: 'ready', durationSec: hls.duration, sizeBytes, loudnessDb, error: null, rev: sql`${assets.rev} + 1`, updatedAt: new Date() })
        .where(and(eq(assets.trackId, trackId), eq(assets.status, 'processing')))
        .returning({ id: assets.trackId })
      return r.length > 0
    })
    if (!done) {
      await rm(trackDir(trackId), { recursive: true, force: true })
      invalidateTrack(trackId)
    }
  } catch (e) {
    console.error(`[upload] ${trackId} failed:`, e)
    const message = e instanceof BadMediaError ? e.message : '변환하지 못했어요'
    await db.update(assets).set({ status: 'failed', error: message, updatedAt: new Date() }).where(and(eq(assets.trackId, trackId), eq(assets.status, 'processing')))
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

/**
 * 서버를 켤 때: 앞 프로세스가 바꾸다 만 곡은 실패로 (변환은 메모리에서 돌아 이어 할 수 없다. 원본도 임시 폴더째 지운다)
 */
export async function recoverUploads() {
  const stuck = await db
    .select({ id: assets.trackId })
    .from(assets)
    .innerJoin(tracks, eq(tracks.id, assets.trackId))
    .where(and(eq(tracks.source, 'upload'), eq(assets.status, 'processing')))
  if (stuck.length)
    await db
      .update(assets)
      .set({ status: 'failed', error: '서버가 다시 켜지는 동안 변환이 멈췄어요. 지우고 다시 올려 주세요', updatedAt: new Date() })
      .where(inArray(assets.trackId, stuck.map((r) => r.id)))
  const tmp = join(env.mediaDir, 'tmp')
  for (const name of await readdir(tmp).catch(() => [] as string[])) if (name.startsWith('upload-')) await rm(join(tmp, name), { recursive: true, force: true })
}

// ---------------------------------------------------------------- 고치기 · 지우기

async function mine(user: User, id: number) {
  const [row] = await db
    .select()
    .from(tracks)
    .where(and(eq(tracks.id, id), eq(tracks.source, 'upload'), eq(tracks.uploaderId, user.id), isNull(tracks.deletedAt)))
  return row ?? null
}

export async function updateUpload(user: User, id: number, patch: { title?: string; artist?: string; album?: string | null; isPublic?: boolean }) {
  if (!(await mine(user, id))) return null
  const clean = (s: string) => s.trim().slice(0, 200)
  await db
    .update(tracks)
    .set({
      ...(patch.title?.trim() ? { title: clean(patch.title) } : {}),
      ...(patch.artist?.trim() ? { artist: clean(patch.artist) } : {}),
      ...(patch.album !== undefined ? { album: patch.album?.trim() ? clean(patch.album) : null } : {}),
      ...(patch.isPublic !== undefined ? { isPublic: patch.isPublic } : {}),
    })
    .where(eq(tracks.id, id))
  forgetUploadAccess()
  return (await infos([(await db.select().from(tracks).where(eq(tracks.id, id)))[0]!]))[0]!
}

/**
 * 지우기: 곡 행은 남기고(큐·재생 기록이 trackId 배열로 가리킨다) 지운 표시 + 음원 삭제 + 플레이리스트·좋아요에서 뺀다.
 * 다른 사람 큐에 남은 자리는 '못 듣는 곡'(failed)으로 보인다
 */
export async function deleteUpload(user: User | null, id: number): Promise<boolean> {
  const row = user ? await mine(user, id) : (await db.select().from(tracks).where(and(eq(tracks.id, id), eq(tracks.source, 'upload'))))[0]
  if (!row || row.deletedAt) return false
  await db.transaction(async (tx) => {
    await tx.select({ id: tracks.id }).from(tracks).where(eq(tracks.id, id)).for('update')
    await tx.update(tracks).set({ deletedAt: new Date(), artworkUrl: null }).where(eq(tracks.id, id))
    await tx.update(assets).set({ status: 'failed', error: '올린 사람이 지운 곡이에요', sizeBytes: null, updatedAt: new Date() }).where(eq(assets.trackId, id))
    await tx.delete(likes).where(eq(likes.trackId, id))
    await tx.execute(sql`update ${playlists} set track_ids = array_remove(track_ids, ${id}) where ${id} = any(track_ids)`)
  })
  await rm(trackDir(id), { recursive: true, force: true })
  invalidateTrack(id)
  forgetUploadAccess()
  return true
}

/** 계정을 지울 때 (routes/admin.ts): 그 사람이 올린 곡을 모두 지운 곡으로 */
export async function deleteUploadsOf(userId: number) {
  const rows = await db
    .select({ id: tracks.id })
    .from(tracks)
    .where(and(eq(tracks.source, 'upload'), eq(tracks.uploaderId, userId), isNull(tracks.deletedAt)))
  for (const r of rows) await deleteUpload(null, r.id)
}

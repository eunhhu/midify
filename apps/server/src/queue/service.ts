import { randomBytes } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, queues } from '../db/schema.ts'
import { buildQueuePlaylist, type QueueEntry, type TimelineEntry } from '../hls/playlist.ts'
import { readTrackPlaylist, segmentUrl } from '../hls/store.ts'
import { recordQuickSkip } from '../discover/autoplay-memory.ts'
import { warmSeed } from '../discover/warm.ts'
import { ensureWindow } from '../ingest/jobs.ts'
import { resolveTracks, summariesByTrackIds, type ItemStatus, type TrackSummary } from '../library/tracks.ts'
import { blockedUploads } from '../library/uploads.ts'
import type { User } from '../users.ts'

export type { ItemStatus }

export interface QueueItem extends TrackSummary {
  index: number
  trackId: number
  status: ItemStatus
  error: string | null
  /** 세그먼트 캐시 버전 (재인제스트마다 +1) */
  rev: number
  /**
   * 음량 평준화: YouTube가 매긴 이 음원의 라우드니스 (dB, -14 LUFS 기준 상대값. +7이면 기준보다 7dB 큼).
   * null = 아직 모름 (예전에 받은 곡은 서버가 천천히 채운다). 클라이언트 게인 = clamp(-loudnessDb, -12, 0) dB
   */
  loudnessDb: number | null
}

export interface QueueState {
  id: string
  version: number
  items: QueueItem[]
  /**
   * 스트림에 들어간 곡들 (timeline.index = 큐 인덱스). playlistUrl의 스트림과 정확히 같은 EXTINF로 계산됨.
   * 스트림 = 커서(지금 곡)를 포함하는, 연속으로 준비된 곡들. 커서 곡이 아직이면 비어 있다.
   */
  timeline: TimelineEntry[]
  /** 스트림이 큐의 몇 번째 곡부터인지 */
  streamStart: number
  playableCount: number
  totalDuration: number
  /** playableCount가 0이면 null */
  playlistUrl: string | null
  /** 이어 듣기: 마지막으로 듣던 곡/위치 (기기 간 공유) */
  cursorIndex: number
  cursorSec: number
  /** 셔플 중 (끄면 원래 순서로 돌아간다) */
  shuffle: boolean
}

/** 큐 하나를 그리는 데 필요한 것: DB 큐든 개발 픽스처든 같은 모양으로 만든다. */
export interface QueueSnapshot {
  id: string
  version: number
  items: Omit<QueueItem, 'index'>[]
  cursorIndex: number
  cursorSec: number
  shuffle?: boolean
}

export const QUEUE_ID = /^[A-Za-z0-9_-]{1,32}$/

export const playlistPath = (id: string, version: number, from: number, count: number) =>
  `/hls/queue/${id}/${version}/${from}/${count}/index.m3u8`

/**
 * 스트림 시작 위치: 커서 곡을 포함하는 "준비된 곡들의 연속 구간"의 맨 앞.
 * 앞에서부터가 아니라 커서 기준이라, 목록 중간(예: 차트 50위)부터 들어도 앞 49곡을 받을 필요가 없다.
 */
export function streamStartOf(items: Pick<QueueItem, 'status'>[], cursor: number): number {
  if (items.length === 0) return 0
  const c = Math.max(0, Math.min(cursor, items.length - 1))
  if (items[c]!.status !== 'ready') return c
  let s = c
  while (s > 0 && items[s - 1]!.status === 'ready') s--
  return s
}

async function entriesOf(snap: QueueSnapshot, from: number): Promise<QueueEntry[]> {
  const out: QueueEntry[] = []
  for (const it of snap.items.slice(from)) {
    // 준비 안 된 첫 곡에서 어차피 멈추므로 그 뒤는 읽지 않는다
    const playlist = it.status === 'ready' ? await readTrackPlaylist(it.trackId) : null
    out.push({ trackId: it.trackId, playlist })
    if (!playlist) break
  }
  return out
}

const resolverFor = (snap: QueueSnapshot) => {
  const revs = new Map(snap.items.map((i) => [i.trackId, i.rev]))
  return (trackId: number, uri: string) => segmentUrl(trackId, uri, revs.get(trackId) ?? 0)
}

export async function renderState(snap: QueueSnapshot): Promise<QueueState> {
  const from = streamStartOf(snap.items, snap.cursorIndex)
  const built = buildQueuePlaylist(await entriesOf(snap, from), { resolveUri: resolverFor(snap), baseIndex: from })
  return {
    id: snap.id,
    version: snap.version,
    items: snap.items.map((it, index) => ({ ...it, index })),
    timeline: built.timeline,
    streamStart: from,
    playableCount: built.playableCount,
    totalDuration: built.totalDuration,
    playlistUrl: built.playableCount > 0 ? playlistPath(snap.id, snap.version, from, built.playableCount) : null,
    cursorIndex: snap.cursorIndex,
    cursorSec: snap.cursorSec,
    shuffle: snap.shuffle ?? false,
  }
}

/**
 * 클라이언트가 QueueState로 받은 (version, count)와 정확히 같은 스트림을 만든다.
 * 그 사이 큐가 바뀌었으면 null → 409. 곡이 더 준비된 건 상관없다(count로 자름).
 */
export async function renderPlaylist(snap: QueueSnapshot, version: number, from: number, count: number): Promise<string | null> {
  if (snap.version !== version || from < 0 || from >= snap.items.length) return null
  const built = buildQueuePlaylist(await entriesOf(snap, from), { resolveUri: resolverFor(snap), limit: count, baseIndex: from })
  return built.playableCount === count ? built.m3u8 : null
}

// ---------------------------------------------------------------- DB 큐

type QueueRow = typeof queues.$inferSelect

async function snapshotOf(q: QueueRow): Promise<QueueSnapshot> {
  const summaries = await summariesByTrackIds(q.trackIds)
  // 큐에 넣은 뒤 막힌 올린 곡 (공유를 끊었거나 지움): 자리는 두고 못 듣는 곡으로
  const blocked = await blockedUploads(q.userId, q.trackIds)
  const meta = q.trackIds.length
    ? await db
        .select({ trackId: assets.trackId, rev: assets.rev, error: assets.error, loudnessDb: assets.loudnessDb })
        .from(assets)
        .where(inArray(assets.trackId, [...new Set(q.trackIds)]))
    : []
  const byId = new Map(meta.map((m) => [m.trackId, m]))
  return {
    id: q.id,
    version: q.version,
    cursorIndex: q.cursorIndex,
    cursorSec: q.cursorSec,
    shuffle: q.baseTrackIds !== null,
    items: summaries.map((s) => ({
      ...s,
      trackId: s.trackId!,
      status: blocked.has(s.trackId!) ? 'failed' : (s.status ?? 'pending'),
      error: blocked.has(s.trackId!) ? (byId.get(s.trackId!)?.error ?? '들을 수 없는 곡이에요 (올린 사람이 공유를 끊었어요)') : (byId.get(s.trackId!)?.error ?? null),
      rev: byId.get(s.trackId!)?.rev ?? 0,
      loudnessDb: byId.get(s.trackId!)?.loudnessDb ?? null,
    })),
  }
}

export async function queueFor(user: User): Promise<QueueRow> {
  const [existing] = await db.select().from(queues).where(eq(queues.userId, user.id))
  if (existing) return existing
  const [created] = await db
    .insert(queues)
    .values({ id: randomBytes(9).toString('base64url'), userId: user.id })
    .onConflictDoNothing()
    .returning()
  return created ?? (await db.select().from(queues).where(eq(queues.userId, user.id)))[0]!
}

/** HLS 요청용: 그 사람의 큐일 때만 (남의 큐 id를 알아도 못 듣게) */
export async function snapshotById(id: string, userId: number): Promise<QueueSnapshot | null> {
  const [q] = await db.select().from(queues).where(eq(queues.id, id))
  return q && q.userId === userId ? snapshotOf(q) : null
}

export const stateFor = async (user: User) => renderState(await snapshotOf(await queueFor(user)))

/**
 * 큐를 바꾼다 (버전 +1). base: 셔플 중 원래 순서 (null = 셔플 끔, 생략 = 그대로).
 * 커서가 가리키는 곡이 그대로면(앞 곡이 빠지거나 셔플로 자리만 바뀜) 이어 듣기 위치도 그대로.
 */
async function save(q: QueueRow, trackIds: number[], cursorIndex: number, base: number[] | null = q.baseTrackIds) {
  const cursor = Math.max(0, Math.min(cursorIndex, Math.max(trackIds.length - 1, 0)))
  const sameTrack = trackIds[cursor] !== undefined && trackIds[cursor] === q.trackIds[q.cursorIndex]
  await db
    .update(queues)
    .set({
      trackIds,
      baseTrackIds: base,
      cursorIndex: cursor,
      cursorSec: sameTrack ? q.cursorSec : 0,
      version: sql`${queues.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(queues.id, q.id))
  await ensureWindow(trackIds, cursor)
}

export type AddMode = 'replace' | 'append' | 'next'

export function shuffled<T>(a: T[]): T[] {
  const b = [...a]
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[b[i], b[j]] = [b[j]!, b[i]!]
  }
  return b
}

/** 원래 순서(base)에서 그 곡 바로 뒤에 끼운다 (없으면 맨 뒤) */
function insertAfterTrack(base: number[], trackId: number | undefined, ids: number[]) {
  const i = trackId === undefined ? -1 : base.indexOf(trackId)
  return i < 0 ? [...base, ...ids] : [...base.slice(0, i + 1), ...ids, ...base.slice(i + 1)]
}

function removeOne(base: number[], trackId: number | undefined) {
  const i = trackId === undefined ? -1 : base.indexOf(trackId)
  return i < 0 ? base : base.filter((_, j) => j !== i)
}

type SetOpts = { after?: number; startAt?: number; shuffle?: boolean }

/**
 * replace: 큐를 통째로 바꾸고 startAt부터 재생 (앨범·플레이리스트·차트에서 특정 곡 눌렀을 때)
 * next: 지금 곡 바로 뒤에, append: 맨 뒤에
 */
export async function addToQueue(user: User, itunesIds: number[], mode: AddMode, opts: SetOpts = {}) {
  const resolved = await resolveTracks(itunesIds, user)
  const found = resolved.filter((id): id is number => id !== undefined)
  // startAt은 "보낸 목록에서 몇 번째"다. 못 찾은 곡이 빠지면 큐 위치가 밀리므로 다시 센다
  const startAt = opts.startAt === undefined ? undefined : resolved.slice(0, opts.startAt).filter((id) => id !== undefined).length
  return setTracks(user, found, mode, { ...opts, startAt })
}

/**
 * replace는 셔플 상태를 따른다 (shuffle을 주면 그걸로 켜고 끈다): 셔플 중이면 고른 곡(startAt)부터, 안 골랐으면 아무 곡부터,
 * 나머지는 섞어서. 원래 순서는 base로 남겨 셔플을 끄면 돌아간다. 붙이기·끼우기·빼기는 base에도 똑같이 한다.
 */
async function setTracksNow(user: User, given: number[], mode: AddMode, opts: SetOpts = {}) {
  // 못 듣는 올린 곡은 큐에 넣지 않는다 (플레이리스트·공유 재생은 trackId로 바로 온다). 빠진 만큼 startAt을 다시 센다
  const blocked = await blockedUploads(user.id, given)
  const trackIds = blocked.size ? given.filter((id) => !blocked.has(id)) : given
  // 들을 수 있는 곡이 하나도 없으면 큐를 그대로 둔다 (공유가 끊긴 복사본을 눌러 큐가 통째로 비지 않게)
  if (given.length && !trackIds.length) return stateFor(user)
  if (blocked.size && opts.startAt !== undefined) opts = { ...opts, startAt: given.slice(0, opts.startAt).filter((id) => !blocked.has(id)).length }
  const q = await queueFor(user)
  const cur = q.trackIds
  const base = q.baseTrackIds
  if (mode === 'replace') {
    const on = opts.shuffle ?? base !== null
    if (!on) {
      await save(q, trackIds, opts.startAt ?? 0, null)
    } else {
      const pick = opts.startAt !== undefined && opts.startAt < trackIds.length ? opts.startAt : -1
      const rest = shuffled(trackIds.filter((_, i) => i !== pick))
      await save(q, pick >= 0 ? [trackIds[pick]!, ...rest] : rest, 0, trackIds)
    }
  } else if (mode === 'append') {
    await save(q, [...cur, ...trackIds], q.cursorIndex, base && [...base, ...trackIds])
  } else {
    const at = Math.min(Math.max((opts.after ?? q.cursorIndex) + 1, 0), cur.length)
    // 지금 곡 앞에 끼우면(빼기 되돌리기 등) 지금 곡이 뒤로 밀린 만큼 커서도 따라간다
    const cursor = cur.length > 0 && at <= q.cursorIndex ? q.cursorIndex + trackIds.length : q.cursorIndex
    await save(q, [...cur.slice(0, at), ...trackIds, ...cur.slice(at)], cursor, base && insertAfterTrack(base, cur[at - 1], trackIds))
  }
  return stateFor(user)
}

/**
 * 셔플 켜기: 지금 곡은 그대로 두고(끊기지 않게) 나머지 곡을 전부 섞어 그 뒤에. 끄기: 원래 순서로, 지금 곡 자리부터.
 */
async function setShuffleNow(user: User, on: boolean) {
  const q = await queueFor(user)
  if (on === (q.baseTrackIds !== null)) return stateFor(user)
  const curId = q.trackIds[q.cursorIndex]
  if (on) {
    const others = q.trackIds.filter((_, i) => i !== q.cursorIndex)
    await save(q, curId === undefined ? shuffled(others) : [curId, ...shuffled(others)], 0, [...q.trackIds])
  } else {
    const base = q.baseTrackIds!
    const i = curId === undefined ? -1 : base.indexOf(curId)
    await save(q, base, Math.max(i, 0), null)
  }
  return stateFor(user)
}

async function removeFromQueueNow(user: User, index: number, version: number) {
  const q = await queueFor(user)
  if (q.version !== version) return null
  const next = q.trackIds.filter((_, i) => i !== index)
  await save(q, next, index < q.cursorIndex ? q.cursorIndex - 1 : q.cursorIndex, q.baseTrackIds && removeOne(q.baseTrackIds, q.trackIds[index]))
  return stateFor(user)
}

/**
 * 순서 바꾸기: from 자리의 곡을 to 자리로. 지금 곡은 끊기지 않고 커서가 그 곡을 따라간다.
 * 셔플 중엔 섞인 순서만 바꾼다 (셔플을 끄면 원래 순서로).
 */
async function moveInQueueNow(user: User, from: number, to: number, version: number) {
  const q = await queueFor(user)
  const n = q.trackIds.length
  if (q.version !== version || from >= n || to >= n) return null
  if (from === to) return stateFor(user)
  const next = [...q.trackIds]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved!)
  const c = q.cursorIndex
  const cursor = c === from ? to : from < c && to >= c ? c - 1 : from > c && to <= c ? c + 1 : c
  await save(q, next, cursor)
  return stateFor(user)
}

async function clearQueueNow(user: User) {
  const q = await queueFor(user)
  const keep = q.trackIds[q.cursorIndex]
  const only = keep !== undefined ? [keep] : []
  await save(q, only, 0, q.baseTrackIds && only)
  return stateFor(user)
}

/**
 * 커서가 지금 곡에 온 때 (메모리). 30초도 안 돼 다른 곡으로 가면 빨리 넘긴 곡: 클라이언트는 30초 안 된 재생을 기록으로 보내지 않아
 * 추천엔 안 들은 곡으로 보이고, 자동 재생이 방금 넘긴 곡을 다시 붙였다 (2026-12)
 */
const cursorSince = new Map<number, { trackId: number; at: number }>()
/** 30초 머물면(넘기지 않으면) 그 곡의 추천 재료를 한가할 때 모은다 (discover/warm.ts: 요청이 넘기기가 아니라 듣기를 따라간다) */
const dwellTimers = new Map<number, ReturnType<typeof setTimeout>>()
let QUICK_SKIP_MS = 30_000
/** 테스트: 넘김 판단 시간을 줄인다 (30초를 기다릴 수 없다). 앞 테스트들이 걸어 둔 머묾 타이머는 지운다 */
export function _setQuickSkipMs(ms: number) {
  QUICK_SKIP_MS = ms
  for (const t of dwellTimers.values()) clearTimeout(t)
  dwellTimers.clear()
}

/** 클라이언트가 지금 어디 듣는지 알려준다 → 이어 듣기 + 다음 곡들 미리 받기 */
async function setCursorNow(user: User, v: { version: number; index: number; positionSec: number }) {
  const q = await queueFor(user)
  if (q.version !== v.version || v.index < 0 || v.index >= q.trackIds.length) return false
  const moved = v.index !== q.cursorIndex
  const done = await db
    .update(queues)
    .set({ cursorIndex: v.index, cursorSec: Math.max(0, v.positionSec), updatedAt: new Date() }) // updatedAt = 마지막으로 움직인 때 (match/refresh.ts)
    .where(and(eq(queues.id, q.id), eq(queues.version, v.version)))
    .returning({ id: queues.id })
  if (done.length === 0) return false
  if (moved) {
    const now = Date.now()
    const leaving = q.trackIds[q.cursorIndex]
    const arriving = q.trackIds[v.index]!
    const since = cursorSince.get(user.id)
    if (since && leaving !== undefined && since.trackId === leaving && leaving !== arriving && now - since.at < QUICK_SKIP_MS) {
      await recordQuickSkip(user.id, leaving)
    }
    cursorSince.set(user.id, { trackId: arriving, at: now })
    clearTimeout(dwellTimers.get(user.id))
    dwellTimers.set(
      user.id,
      setTimeout(() => {
        dwellTimers.delete(user.id)
        if (cursorSince.get(user.id)?.trackId === arriving) warmSeed(user, arriving)
      }, QUICK_SKIP_MS),
    )
    await ensureWindow(q.trackIds, v.index)
  }
  return true
}

// ---------------------------------------------------------------- 한 사람의 큐 변경은 하나씩

/**
 * 큐를 읽고-고쳐-쓰는 사이에 같은 사람의 다른 요청이 끼면 앞의 변경을 덮어쓴다.
 * 예: 일시정지하며 보낸 이어 듣기 커서(옛 버전)가 셔플이 옮겨 둔 커서를 되돌려, 다시 켤 때 엉뚱한 곡이 맨 앞으로 왔다.
 * 서버는 프로세스 하나라 사람마다 차례로 처리하면 충분하다.
 */
const queueLocks = new Map<number, Promise<unknown>>()
function serial<T>(user: User, fn: () => Promise<T>): Promise<T> {
  const run = (queueLocks.get(user.id) ?? Promise.resolve()).then(fn)
  const tail = run.catch(() => {})
  queueLocks.set(user.id, tail)
  void tail.then(() => queueLocks.get(user.id) === tail && queueLocks.delete(user.id))
  return run
}

export const setTracks = (...a: Parameters<typeof setTracksNow>) => serial(a[0], () => setTracksNow(...a))
export const setShuffle = (...a: Parameters<typeof setShuffleNow>) => serial(a[0], () => setShuffleNow(...a))
export const removeFromQueue = (...a: Parameters<typeof removeFromQueueNow>) => serial(a[0], () => removeFromQueueNow(...a))
export const moveInQueue = (...a: Parameters<typeof moveInQueueNow>) => serial(a[0], () => moveInQueueNow(...a))
export const clearQueue = (...a: Parameters<typeof clearQueueNow>) => serial(a[0], () => clearQueueNow(...a))
export const setCursor = (...a: Parameters<typeof setCursorNow>) => serial(a[0], () => setCursorNow(...a))

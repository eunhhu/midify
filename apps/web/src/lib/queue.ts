/**
 * 내 큐: 서버가 진실. 주기적으로 받아 엔진에 넣고, 바꾸는 동작은 서버 응답(QueueState)으로 바로 반영한다.
 * 엔진 훅(재생 기록·이어 듣기 커서·자동 재생)도 여기서 서버로 보낸다.
 *
 * 커서가 정확해야 하는 이유: 서버는 커서 주변(지금 곡 + 다음 4곡)만 미리 받고, 자동 재생은 "남은 곡 수"를,
 * "다음에 재생"은 끼워 넣을 위치를, "큐 비우기"는 남길 곡을 커서로 판단한다.
 *
 * 오프라인(lib/net.ts): 엔진이 저장한 곡만으로 '기기 큐'를 돌린다 (player.local). 그동안 큐 화면·동작은 기기 큐를 고치고,
 * 다시 연결된 뒤 큐를 고치면 기기 큐를 서버 큐로 넘긴 다음(handoff) 고친다. 재생 기록은 lib/offline/plays.ts가 모았다 보낸다.
 * 마지막 큐·기기 큐는 이 기기에 적어 둬서 오프라인으로 앱을 다시 켜도 그 곡이 보이고 이어서 들을 수 있다.
 */
import type { QueueItem, QueueState } from '@midify/server'
import { createMemo, createRoot, createSignal } from 'solid-js'
import type { CurrentTrack, PlayReport } from '../player/engine.ts'
import { engine, player, setEngineHooks } from '../player/store.ts'
import { api, ApiError, unwrap } from './api.ts'
import { me } from './library.ts'
import { checkNow, offline, onNetChange } from './net.ts'
import { flushPlays, recordPlay, recordPlayOnUnload, setOnPlaysSent } from './offline/plays.ts'
import { audioUrl, keepAudioUrls, offlineData, peekAudioUrl, savedByTrackId, type SavedTrack, uid, useOfflineUser } from './offline/store.ts'
import { kick } from './offline/sync.ts'
import { observeGlobal, queryClient } from './query.ts'
import { toast, toastError, undoable } from './ui.ts'
import { tr } from './i18n.ts'

// 저장소는 마지막 사용자 것부터 바로 (오프라인으로 켜도 저장한 곡이 보이게), 서버가 내 정보를 주면 그 사람 것으로
useOfflineUser(null)
createRoot(() => {
  createMemo(() => {
    const id = me()?.id
    if (id === undefined) return
    useOfflineUser(id)
    kick({ lists: true })
    void flushPlays()
  })
})

engine().setOfflineSource({
  has: (trackId) => savedByTrackId(trackId) !== null,
  url: audioUrl,
  peek: peekAudioUrl,
  keep: keepAudioUrls,
})
engine().setOffline(offline())
onNetChange((off) => {
  engine().setOffline(off)
  if (off) return restoreLocal()
  // 다시 붙음: 끊긴 동안 멈췄거나 실패한 쿼리(내 정보·좋아요·큐 …)를 다시 받는다.
  // QueryClient를 mount하지 않는 앱이라(lib/query.ts) TanStack이 알아서 다시 받지 않는다
  queryClient.getQueryCache().onOnline()
  void queryClient.invalidateQueries()
})
// 끊긴 동안 화면 위 '오프라인' 표시 (화면 조각이라 나중에)
void import('../components/Offline.tsx').then((m) => m.mountOfflinePill())

const QK = ['queue'] as const
const busy = (q: QueueState | undefined) => !!q?.items.some((i) => i.status !== 'ready' && i.status !== 'failed')

export const queueQuery = observeGlobal<QueueState>(
  {
    queryKey: QK,
    queryFn: () => unwrap(api.queue.get()),
    // 받는 중인 곡이 있으면 자주, 아니면 가끔 (다른 기기에서 바꾼 큐 반영)
    refetchInterval: (q) => (busy(q.state.data) ? 2000 : 15_000),
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    staleTime: 1000,
  },
  (data) => {
    engine().setQueue(data)
    saveSession()
  },
)

/** 기기 큐(오프라인)를 서버 큐 모양으로: 큐 화면이 그대로 그린다 */
const localQueue = createRoot(() =>
  createMemo((): QueueState | null => {
    const l = player.local
    if (!l) return null
    return {
      id: 'local',
      version: -1,
      items: l.items,
      timeline: [],
      streamStart: 0,
      playableCount: l.items.length,
      totalDuration: 0,
      playlistUrl: null,
      cursorIndex: l.index,
      cursorSec: 0,
      shuffle: false,
    }
  }),
)

/** 지금 큐 (반응형, UI용). 오프라인으로 기기 큐를 도는 중이면 그것 */
export const queue = () => localQueue() ?? queueQuery.data
/** 기기 큐(저장한 곡만)로 재생 중 */
export const playingLocal = () => !!player.local

/**
 * 서버가 돌려준 새 큐를 반영: 캐시 먼저(엔진 훅이 커서·자동 재생을 계산할 때 최신 큐를 봐야 함), 그다음 엔진.
 * 캐시 구독자(observeGlobal)의 알림은 비동기로 묶여 오므로, 재생 지시가 담긴 이 호출이 먼저 엔진에 닿는다.
 */
function apply(state: QueueState, opts?: { play?: boolean; startIndex?: number }) {
  queryClient.setQueryData(QK, state)
  engine().setQueue(state, opts)
}

const latest = () => queryClient.getQueryData<QueueState>(QK)

/** 엔진이 알고 있는 지금 곡의, 최신 큐에서의 위치 */
function indexInLatest(c: Pick<CurrentTrack, 'trackId' | 'index'> | null, q = latest()): number {
  if (!c || !q) return -1
  return q.items[c.index]?.trackId === c.trackId ? c.index : q.items.findIndex((i) => i.trackId === c.trackId)
}

// ---------------------------------------------------------------- 엔진 → 서버

async function putCursor(c: CurrentTrack, position: number, retry = true): Promise<void> {
  const q = latest()
  const index = indexInLatest(c, q)
  if (!q || index < 0) return
  const res = await unwrap(api.queue.cursor.put({ version: q.version, index, positionSec: Math.max(0, position) })).catch(() => null)
  // 그사이 큐가 바뀜(다른 기기·자동 재생) → 새 버전을 받아서 한 번만 다시
  if (res && !res.ok && retry) {
    await queryClient.refetchQueries({ queryKey: QK, exact: true })
    return putCursor(c, position, false)
  }
}

let autofilledAt = ''
async function maybeAutofill(c: CurrentTrack) {
  const q = latest()
  const index = indexInLatest(c, q)
  if (!q || index < 0 || q.items.length - 1 - index >= 3) return
  const key = `${q.id}:${q.version}:${index}`
  if (autofilledAt === key) return
  autofilledAt = key
  const r = await unwrap(api.queue.autofill.post()).catch(() => null)
  // 실패하면(느린 망·서버 재시작) 잊어서 다음 확인 때 다시
  if (!r) return void (autofilledAt === key && (autofilledAt = ''))
  if (r.added > 0) apply(r.state)
}

/** 플레이 기록의 "이 곡 전에 들은 곡" (건너뛴 곡은 흐름에서 뺀다) */
let lastRecorded: number | null = null
const recordable = (p: PlayReport) => p.completed || p.listenedSec >= 30

setOnPlaysSent(() => {
  void queryClient.invalidateQueries({ queryKey: ['home'] })
  void queryClient.invalidateQueries({ queryKey: ['history'] }) // 검색·보관함의 최근 재생, 재생 기록 화면
})

setEngineHooks({
  trackChanged: ({ prev, next, position }) => {
    if (prev && recordable(prev)) {
      const prevTrackId = lastRecorded !== prev.trackId ? lastRecorded : null
      lastRecorded = prev.trackId
      void recordPlay({ ...prev, prevTrackId })
    }
    // 기기 큐(version -1)는 서버 큐·커서와 상관없다: 이어 듣기는 이 기기에만 적어 둔다
    if (next && next.version < 0) return saveSession()
    if (next) {
      // 커서 먼저 (서버가 다음 곡들을 받기 시작), 그다음 자동 재생 판단
      void putCursor(next, position).then(() => maybeAutofill(next))
    }
  },
  // 재생 중 주기적으로: 곡이 바뀔 때의 자동 재생 요청이 실패했거나 설정을 바꾼 뒤에도 붙게 다시 판단
  progress: (e) => (e.version < 0 ? saveSession() : void putCursor(e, e.position).then(() => maybeAutofill(e))),
  stalled: () => void checkNow(),
  // 큐 끝에 닿음: 추천곡을 붙여 받아 온다 (엔진이 그 곡부터 잇는다)
  queueEnd: async () => {
    const r = await unwrap(api.queue.autofill.post()).catch(() => null)
    if (!r) return null
    // 붙은 게 없어도 큐는 돌려준다: 앞서 붙인 응답을 놓쳤으면 서버 큐엔 이미 다음 곡이 있다
    if (r.added > 0) queryClient.setQueryData(QK, r.state)
    return r.state
  },
  unload: (prev) => {
    saveSessionNow()
    if (!prev || !recordable(prev)) return
    recordPlayOnUnload({ ...prev, prevTrackId: lastRecorded !== prev.trackId ? lastRecorded : null })
  },
})

// ---------------------------------------------------------------- 이 기기에 적어 두는 마지막 큐 (오프라인으로 다시 켤 때)

interface Session {
  /** 서버 큐 (스트림 주소는 빼고) */
  queue: QueueState | null
  /** 기기 큐로 듣던 중이었으면 */
  local: { items: QueueItem[]; index: number; position: number } | null
}
const sessionKey = () => (uid() === null ? null : `midify.queue.u${uid()}`)
let sessionTimer: ReturnType<typeof setTimeout> | undefined
function saveSession() {
  clearTimeout(sessionTimer)
  sessionTimer = setTimeout(saveSessionNow, 1500)
}
function saveSessionNow() {
  const k = sessionKey()
  const q = latest()
  if (!k) return
  const s: Session = {
    queue: q && q.id !== 'local' ? { ...q, playlistUrl: null, timeline: [] } : null,
    local: engine().localState(),
  }
  try {
    localStorage.setItem(k, JSON.stringify(s))
  } catch {}
}
function readSession(): Session | null {
  const k = sessionKey()
  if (!k) return null
  try {
    return JSON.parse(localStorage.getItem(k) ?? 'null') as Session | null
  } catch {
    return null
  }
}

// 켜자마자 마지막 큐를 보여 준다 (서버 응답이 오면 바로 바뀐다. 오프라인이면 이걸로 저장한 곡을 이어 듣는다)
{
  const s = readSession()
  if (s?.queue && !queryClient.getQueryData(QK)) queryClient.setQueryData(QK, s.queue, { updatedAt: 0 })
  if (offline()) queueMicrotask(restoreLocal)
}

/** 오프라인: 마지막에 기기 큐로 듣던 곡을 멈춘 채로 되살린다 (아무것도 안 틀고 있을 때만) */
function restoreLocal() {
  if (engine().isLocal || !player.paused || player.loaded) return
  const s = readSession()?.local
  if (!s) return
  const items = s.items.filter((it) => savedByTrackId(it.trackId))
  const cur = s.items[s.index]
  const at = cur ? items.findIndex((it) => it.trackId === cur.trackId) : -1
  if (!items.length) return
  engine().playLocal(items, Math.max(at, 0), at >= 0 ? s.position : 0, false)
}

// ---------------------------------------------------------------- 오프라인: 저장한 곡만으로

/** 저장한 곡 → 큐 항목 모양 */
const asItem = (t: SavedTrack, index: number): QueueItem => ({
  index,
  trackId: t.trackId,
  itunesId: t.itunesId,
  source: t.source ?? (t.itunesId < 0 ? 'youtube' : 'itunes'),
  title: t.title,
  artist: t.artist,
  album: t.album,
  durationMs: t.durationMs,
  artworkUrl: t.artworkUrl,
  status: 'ready',
  error: null,
  rev: t.rev,
  loudnessDb: t.loudnessDb ?? null,
})

function shuffledList<T>(a: T[]): T[] {
  const b = [...a]
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[b[i], b[j]] = [b[j]!, b[i]!]
  }
  return b
}

/**
 * 곡 키 목록을 기기 큐로 (저장한 곡만). startAt = 목록 안 위치 (그 곡이 저장 안 됐으면 그 뒤 첫 저장한 곡).
 * 클릭 핸들러 안에서 동기로 부른다 (iOS 오디오 잠금 해제)
 */
function playOffline(itunesIds: number[], startAt?: number, shuffle?: boolean) {
  const list = itunesIds.flatMap((k, pos) => {
    const t = offlineData.tracks[k]
    return t ? [{ t, pos }] : []
  })
  if (!list.length) return void toast(tr('queue.offlineNoSaved'), { tone: 'error' })
  let start = startAt === undefined ? 0 : list.findIndex((x) => x.pos >= startAt)
  if (start < 0) start = 0
  let tracks = list.map((x) => x.t)
  if (shuffle) {
    const first = startAt !== undefined ? tracks[start]! : tracks[Math.floor(Math.random() * tracks.length)]!
    tracks = [first, ...shuffledList(tracks.filter((t) => t !== first))]
    start = 0
  }
  engine().unlock()
  engine().playLocal(tracks.map(asItem), start, 0, true)
}

/** 플레이리스트 곡 키 (받아 둔 화면 데이터 → 저장한 목록 사본) */
function playlistKeys(id: number): number[] {
  const q = queryClient.getQueryData<{ tracks: { itunesId: number }[] }>(['playlist', id])
  return q?.tracks.map((t) => t.itunesId) ?? offlineData.lists[`p${id}`]?.items.map((t) => t.itunesId) ?? []
}

/**
 * 다시 연결된 뒤 기기 큐로 듣던 중에 큐를 고치려 할 때: 기기 큐를 서버 큐로 바꾸고(같은 곡들, 지금 곡부터) 서버 스트림으로 이어 간다.
 * 그다음 고치는 동작은 평소처럼 서버에. 실패하면 false
 */
async function handoff(): Promise<boolean> {
  const st = engine().localState()
  if (!st) return true
  try {
    const state = await unwrap(api.queue.items.post({ itunesIds: st.items.map((i) => i.itunesId), mode: 'replace', startAt: st.index }))
    queryClient.setQueryData(QK, state)
    engine().adopt(state, { play: !player.paused, offset: st.position })
    return true
  } catch (e) {
    toastError(e)
    return false
  }
}

/** 기기 큐를 고친다 (오프라인). 서버 큐와 같은 모양의 결과(items, 지금 곡 위치) */
const editLocal = (f: (items: QueueItem[], index: number) => { items: QueueItem[]; index: number }) => engine().editLocal(f)

// ---------------------------------------------------------------- 사용자 동작

/**
 * 목록에서 곡을 눌렀을 때: 큐를 그 목록으로 바꾸고 누른 곡부터.
 * 클릭 핸들러에서 await 전에 불러야 한다 (iOS: 제스처 안에서 오디오 잠금 해제)
 */
/**
 * 누른 곡을 서버에 보내는 중 (그 곡의 itunesId, 어느 곡부터인지 모르면 0). 응답을 기다리지 않고 그 줄과 재생 버튼이
 * 바로 '준비 중'으로 바뀌고 지금 곡은 멈춘다: 서버가 느려도 누른 게 먹었는지 바로 안다
 */
const [starting, setStarting] = createSignal<number | null>(null)
export { starting }
let startSeq = 0
/** 연달아 누르면 마지막 것만: 앞선 응답이 늦게 와도 덮지 않는다 */
function beginStart(itunesId: number | undefined) {
  engine().unlock()
  setStarting(itunesId ?? 0)
  if (!player.paused) engine().pause()
  return ++startSeq
}
const endStart = (seq: number) => seq === startSeq && setStarting(null)

export async function playTracks(itunesIds: number[], startAt?: number, opts: { shuffle?: boolean } = {}) {
  if (offline()) return playOffline(itunesIds, startAt, opts.shuffle)
  const seq = beginStart(startAt !== undefined ? itunesIds[startAt] : opts.shuffle ? undefined : itunesIds[0])
  try {
    // startAt 없이(재생 버튼) 셔플 중이면 아무 곡부터, 있으면(곡을 누름) 그 곡부터
    const state = await unwrap(
      api.queue.items.post({ itunesIds, mode: 'replace', ...(startAt !== undefined ? { startAt } : {}), ...(opts.shuffle !== undefined ? { shuffle: opts.shuffle } : {}) }),
    )
    if (seq === startSeq) apply(state, { play: true, startIndex: state.cursorIndex })
  } catch (e) {
    if (seq === startSeq) toastError(e, tr('play.failed'))
  } finally {
    endStart(seq)
  }
}

export async function playPlaylist(id: number, opts: { startAt?: number; shuffle?: boolean } = {}) {
  if (offline()) return playOffline(playlistKeys(id), opts.startAt, opts.shuffle)
  const seq = beginStart(undefined)
  try {
    const state = await unwrap(api.playlists({ id }).play.post(opts))
    if (seq === startSeq) apply(state, { play: true, startIndex: state.cursorIndex })
  } catch (e) {
    if (seq === startSeq) toastError(e, tr('play.failed'))
  } finally {
    endStart(seq)
  }
}

/** 공유받은 플레이리스트 재생 (링크 열쇠로: 내 플레이리스트가 아니라 id로는 못 부른다). 오프라인이면 못 튼다 */
export async function playShared(token: string, opts: { startAt?: number; shuffle?: boolean } = {}) {
  if (offline()) return void toast(tr('share.offline'), { tone: 'error' })
  const seq = beginStart(undefined)
  try {
    const state = await unwrap(api.shared({ token }).play.post(opts))
    if (seq === startSeq) apply(state, { play: true, startIndex: state.cursorIndex })
  } catch (e) {
    if (seq === startSeq) toastError(e, tr('play.failed'))
  } finally {
    endStart(seq)
  }
}

/** 큐에 넣었으면 true (못 넣은 건 여기서 알린다) */
export async function enqueue(itunesIds: number[], mode: 'next' | 'append'): Promise<boolean> {
  if (engine().isLocal && offline()) {
    const add = itunesIds.flatMap((k) => (offlineData.tracks[k] ? [asItem(offlineData.tracks[k]!, 0)] : []))
    if (!add.length) {
      toast(tr('queue.offlineOnlySaved'), { tone: 'error' })
      return false
    }
    editLocal((items, index) => {
      items.splice(mode === 'next' ? index + 1 : items.length, 0, ...add)
      return { items, index }
    })
    toast(tr(mode === 'next' ? 'queue.addedNext' : 'queue.added', add.length))
    return true
  }
  if (offline()) {
    toast(tr('queue.offlineNoEdit'), { tone: 'error' })
    return false
  }
  if (engine().isLocal && !(await handoff())) return false
  try {
    const after = mode === 'next' ? indexInLatest(engine().current) : undefined
    const state = await unwrap(api.queue.items.post({ itunesIds, mode, ...(after !== undefined && after >= 0 ? { after } : {}) }))
    apply(state)
    toast(tr(mode === 'next' ? 'queue.addedNext' : 'queue.added', Math.max(1, itunesIds.length)))
    return true
  } catch (e) {
    toastError(e, tr('queue.addFailed'))
    return false
  }
}

/** 큐의 index 자리에 곡들을 끼운다 (빼기·비우기 되돌리기) */
async function insertAt(index: number, itunesIds: number[]) {
  if (!itunesIds.length) return
  apply(await unwrap(api.queue.items.post({ itunesIds, mode: 'next', after: index - 1 })))
}

/** 큐를 고치지 못했다고 알리고 최신 큐로 맞춘다. 그사이 큐가 바뀐 거면(409: 자동 재생·다른 기기) 그렇게 알린다 */
async function queueFailed(e: unknown, what: string) {
  toastError(e instanceof ApiError && e.status === 409 ? tr('queue.changed') : e, what)
  await queryClient.refetchQueries({ queryKey: QK, exact: true })
}

export async function removeAt(index: number) {
  if (engine().isLocal && offline()) {
    const l = player.local
    if (!l || !l.items[index]) return
    if (index === l.index) {
      if (l.items.length === 1) return
      // 지금 곡을 빼면 다음 곡으로 (마지막 곡이면 앞 곡으로)
      engine().jumpTo(index + 1 < l.items.length ? index + 1 : index - 1)
    }
    return editLocal((items, cur) => {
      items.splice(index, 1)
      return { items, index: index < cur ? cur - 1 : cur }
    })
  }
  if (engine().isLocal && !(await handoff())) return
  const q = latest()
  const it = q?.items[index]
  if (!q || !it) return
  const gone = { itunesId: it.itunesId, title: it.title } // 빼고 나면 그 자리엔 다음 곡이 온다
  try {
    apply(await unwrap(api.queue.items({ index }).delete(undefined, { query: { version: q.version } })))
    undoable(tr('queue.removed', gone.title), () => insertAt(index, [gone.itunesId]))
  } catch (e) {
    await queueFailed(e, tr('queue.removeFailed'))
  }
}

/** 끌어서 순서 바꾸기 (큐 안 위치) */
export async function moveInQueue(from: number, to: number) {
  if (from === to) return
  if (engine().isLocal && offline()) {
    return editLocal((items, cur) => {
      const curId = items[cur]
      const [x] = items.splice(from, 1)
      items.splice(to, 0, x!)
      return { items, index: curId ? items.indexOf(curId) : cur }
    })
  }
  if (engine().isLocal && !(await handoff())) return
  const q = latest()
  if (!q) return
  try {
    apply(await unwrap(api.queue.move.post({ version: q.version, from, to })))
  } catch (e) {
    await queueFailed(e, tr('common.moveFailed'))
  }
}

/** 셔플 켜기/끄기: 지금 곡은 끊지 않고 나머지 순서만 (끄면 원래 순서로) */
export async function setShuffle(on: boolean) {
  if (engine().isLocal && offline()) {
    if (!on) return void toast(tr('queue.offlineNoUnshuffle'))
    editLocal((items, cur) => ({ items: [...items.slice(0, cur + 1), ...shuffledList(items.slice(cur + 1))], index: cur }))
    return void toast(tr('queue.shuffled'))
  }
  if (engine().isLocal && !(await handoff())) return
  try {
    apply(await unwrap(api.queue.shuffle.post({ on })))
    toast(on ? tr('queue.shuffleOn') : tr('queue.shuffleOff'))
  } catch (e) {
    toastError(e, tr(on ? 'queue.shuffleOnFailed' : 'queue.shuffleOffFailed'))
  }
}

export const shuffleOn = () => !!queue()?.shuffle

export async function clearUpcoming() {
  if (engine().isLocal && offline()) return editLocal((items, cur) => ({ items: items.slice(cur, cur + 1), index: 0 }))
  if (engine().isLocal && !(await handoff())) return
  const q = latest()
  // 서버는 커서 자리의 곡을 남긴다 (엔진이 아는 지금 곡과 같다. 아직 아무것도 안 틀었으면 커서)
  const playing = indexInLatest(engine().current, q)
  const cur = playing >= 0 ? playing : (q?.cursorIndex ?? 0)
  const before = q?.items.slice(0, cur).map((i) => i.itunesId) ?? []
  const after = q?.items.slice(cur + 1).map((i) => i.itunesId) ?? []
  try {
    apply(await unwrap(api.queue.clear.post()))
    if (before.length || after.length) {
      undoable(tr('queue.cleared', before.length + after.length), async () => {
        // 남은 건 지금 곡 하나: 뒤에 다음 곡들, 앞에 들은 곡들을 제자리로
        await insertAt(1, after)
        await insertAt(0, before)
      })
    }
  } catch (e) {
    toastError(e, tr('queue.clearFailed'))
  }
}

export function jumpTo(index: number) {
  engine().unlock()
  engine().jumpTo(index)
}

/** 오프라인이고 저장 안 된 곡: 목록에서 흐리게, 눌러도 재생하지 않는다 */
export const unavailable = (t: { itunesId: number }) => offline() && !offlineData.tracks[t.itunesId]

export async function retryTrack(trackId: number) {
  try {
    await unwrap(api.tracks({ trackId }).retry.post())
    toast(tr('queue.refetching'))
  } catch (e) {
    toastError(e, tr('queue.refetchFailed'))
  }
  await queryClient.refetchQueries({ queryKey: QK, exact: true })
}

/** 지금 재생 중인(또는 이어 들을) 곡의 큐 인덱스 (반응형, UI 하이라이트용) */
export function currentIndex(): number {
  const q = queue()
  const id = player.item?.trackId
  if (!q || id === undefined) return -1
  const hint = player.index >= 0 ? player.index : q.cursorIndex
  return q.items[hint]?.trackId === id ? hint : q.items.findIndex((i) => i.trackId === id)
}

/** 큐에서 지금 곡 다음 곡 (반응형). 곡이 바뀔 때 그림이 바로 뜨게 아트를 미리 받아 두는 데 */
export function nextItem() {
  const q = queue()
  const i = currentIndex()
  return q && i >= 0 ? (q.items[i + 1] ?? null) : null
}

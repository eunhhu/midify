/**
 * 재생 기록 보내기. 들은 때(playedAt)를 같이 보내고, 못 보내면(오프라인·서버 꺼짐) 이 기기에 모아 뒀다가 다시 연결되면 순서대로 보낸다.
 * 서버는 같은 곡·같은 때의 기록을 한 번만 남기므로(응답만 놓친 재전송) 두 번 세지 않는다.
 * 모아 둔 기록은 사용자마다 localStorage에 (탭을 닫거나 폰이 앱을 내려도 남게)
 */
import { api } from '../api.ts'
import { offline, onNetChange, reportFailure, reportOk } from '../net.ts'
import { uid } from './store.ts'

export interface PlayRecord {
  trackId: number
  prevTrackId: number | null
  listenedSec: number
  completed: boolean
  /** ISO */
  playedAt: string
}

const key = () => {
  const u = uid()
  return u === null ? null : `midify.plays.outbox.u${u}`
}

function read(): PlayRecord[] {
  const k = key()
  if (!k) return []
  try {
    const v = JSON.parse(localStorage.getItem(k) ?? '[]') as PlayRecord[]
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

function write(list: PlayRecord[]) {
  const k = key()
  if (!k) return
  try {
    if (list.length) localStorage.setItem(k, JSON.stringify(list.slice(-2000)))
    else localStorage.removeItem(k)
  } catch {}
}

/** 아직 못 보낸 기록 수 */
export const pendingPlays = () => read().length

let onSent: (() => void) | null = null
/** 기록이 서버에 남았을 때 (홈·재생 기록 화면 새로 고침) */
export const setOnPlaysSent = (f: () => void) => {
  onSent = f
}

type Sent = 'ok' | 'drop' | 'retry'

async function send(r: PlayRecord): Promise<Sent> {
  try {
    const { error } = await api.plays.post(r)
    if (!error) {
      reportOk()
      return 'ok'
    }
    const status = (error as { status?: number }).status ?? 0
    if (status === 401 || status === 429 || status >= 500) {
      if (status >= 502) reportFailure()
      return 'retry'
    }
    reportOk()
    return 'drop' // 400대: 다시 보내도 같다 (없는 곡 등)
  } catch {
    reportFailure()
    return 'retry'
  }
}

/** 들은 기록 하나: 바로 보내 보고, 안 되면 모아 둔다 */
export async function recordPlay(r: Omit<PlayRecord, 'playedAt'> & { playedAt?: string }) {
  const rec: PlayRecord = { ...r, playedAt: r.playedAt ?? new Date().toISOString() }
  // 앞에 못 보낸 게 있으면 순서를 지키려고 뒤에 줄 세운다
  if (offline() || read().length) {
    write([...read(), rec])
    if (!offline()) void flushPlays()
    return
  }
  const s = await send(rec)
  if (s === 'retry') write([...read(), rec])
  else if (s === 'ok') onSent?.()
}

/** 탭이 닫히는 순간: 비동기로 못 보내니 모아 두고(다음에 열 때 보냄), 연결돼 있으면 sendBeacon도 */
export function recordPlayOnUnload(r: Omit<PlayRecord, 'playedAt'>) {
  const rec: PlayRecord = { ...r, playedAt: new Date().toISOString() }
  if (!offline() && !read().length) {
    const ok = navigator.sendBeacon('/api/plays', new Blob([JSON.stringify(rec)], { type: 'application/json' }))
    if (ok) return
  }
  write([...read(), rec])
}

let flushing = false
/** 모아 둔 기록을 순서대로 보낸다 */
export async function flushPlays() {
  if (flushing || offline()) return
  flushing = true
  let sent = 0
  try {
    for (;;) {
      const [first] = read()
      if (!first) break
      const s = await send(first)
      if (s === 'retry') break
      // 보내는 사이 새 기록이 뒤에 붙었을 수 있다 → 맨 앞 하나만 뺀다
      const rest = read()
      if (rest[0]?.playedAt === first.playedAt && rest[0]?.trackId === first.trackId) write(rest.slice(1))
      if (s === 'ok') sent++
    }
  } finally {
    flushing = false
  }
  if (sent) onSent?.()
}

onNetChange((off) => {
  if (!off) void flushPlays()
})

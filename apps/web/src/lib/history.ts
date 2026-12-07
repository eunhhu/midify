/**
 * 재생 기록 (서버 /api/history: 곡마다 한 줄, 마지막으로 들은 순).
 * 검색 탭의 '최근 재생'과 보관함의 '최근 재생'은 앞부분만 같이 쓰고, 재생 기록 화면(routes/History.tsx)은 쪽을 이어 붙인다.
 * 곡을 들어 기록이 남으면 lib/queue.ts가 ['history']를 무효화한다
 */
import { api, unwrap } from './api.ts'

export type HistoryPage = Awaited<ReturnType<typeof fetchHistory>>
export type HistoryItem = HistoryPage['items'][number]

export const fetchHistory = (opts: { limit: number; before?: string }) =>
  unwrap(api.history.get({ query: { limit: String(opts.limit), ...(opts.before ? { before: opts.before } : {}) } }))

/** 최근 재생 미리 보기 (검색·보관함): 같은 키라 한 번 받으면 둘 다 바로 뜬다 */
export const RECENT_PREVIEW = 10
export const recentPlaysQuery = () => ({
  queryKey: ['history', 'preview'] as const,
  queryFn: () => fetchHistory({ limit: RECENT_PREVIEW }),
  staleTime: 30_000,
})

/**
 * TanStack Query를 Solid에서 "절대 서스펜드하지 않게" 쓰는 얇은 래퍼.
 *
 * @tanstack/solid-query의 useQuery는 data가 Solid resource라서, 라우터의 Suspense 안에서 data를 읽기만 해도
 * 라우트 전체가 서스펜드된다 → 검색어를 칠 때마다 입력창이 언마운트되어 포커스가 날아가던 버그의 원인.
 * 여기서는 QueryObserver를 직접 구독해 결과를 Solid store에 넣는다. 로딩 상태는 isPending으로 직접 그린다.
 */
import { QueryClient, QueryObserver, type QueryKey, type QueryObserverOptions } from '@tanstack/solid-query'
import { createComputed, getOwner, on, onCleanup } from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import { ApiError } from './api.ts'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // 4xx는 다시 해도 같다. 429만 서버가 말한 만큼 기다렸다가 다시
      retry: (n, e) => (e instanceof ApiError && e.status >= 400 && e.status < 500 ? e.status === 429 && n < 3 : n < 2),
      retryDelay: (n, e) => (e instanceof ApiError && e.retryAfterSec ? e.retryAfterSec * 1000 : Math.min(1000 * 2 ** n, 8000)),
    },
  },
})

export interface Q<T> {
  data: T | undefined
  error: Error | null
  /** 아직 한 번도 데이터가 없음 (첫 로딩) */
  isPending: boolean
  isFetching: boolean
  isError: boolean
  /** keepPreviousData로 이전 결과를 보여주는 중 */
  isPlaceholderData: boolean
}

type Opts<T> = QueryObserverOptions<T, Error, T, T, QueryKey>

/**
 * store는 넣은 객체를 그대로 감싸고 이후 setState가 그 객체를 직접 고친다 → 쿼리 캐시 원본이 오염되지 않게 복사해서 넣는다.
 * (응답은 많아야 곡 100개 정도라 복사 비용은 무시할 만함)
 */
const copy = <T>(v: T): T => (v === undefined || v === null ? v : structuredClone(v))

function pick<T>(r: ReturnType<QueryObserver<T, Error, T, T, QueryKey>['getCurrentResult']>): Q<T> {
  return {
    data: copy(r.data),
    error: r.error,
    isPending: r.isPending,
    isFetching: r.isFetching,
    isError: r.isError,
    isPlaceholderData: r.isPlaceholderData,
  }
}

/** 컴포넌트 안에서: 옵션(쿼리 키 등)이 바뀌면 따라간다. 언마운트되면 구독 해제. */
export function createQ<T>(options: () => Opts<T>): Q<T> {
  const observer = new QueryObserver<T, Error, T, T, QueryKey>(queryClient, options())
  const [state, setState] = createStore<Q<T>>(pick(observer.getOptimisticResult(queryClient.defaultQueryOptions(options()))))
  const apply = (r: ReturnType<typeof observer.getCurrentResult>) => {
    const { data, ...rest } = pick(r)
    setState(rest)
    // 같은 데이터면 기존 객체를 유지 → 목록 DOM이 다시 만들어지지 않는다
    setState('data', reconcile(data as T, { merge: true }) as never)
  }
  apply(observer.getOptimisticResult(queryClient.defaultQueryOptions(options())))
  const unsub = observer.subscribe(apply)
  createComputed(on(options, (o) => observer.setOptions(o), { defer: true }))
  if (getOwner()) onCleanup(unsub)
  return state
}

/** 앱 전역에서 계속 쓰는 데이터 (큐·좋아요·내 정보): 한 번 만들어 두고 계속 구독 */
export function observeGlobal<T>(options: Opts<T>, onData?: (data: T) => void): Q<T> {
  const observer = new QueryObserver<T, Error, T, T, QueryKey>(queryClient, options)
  const [state, setState] = createStore<Q<T>>(pick(observer.getCurrentResult()))
  observer.subscribe((r) => {
    const { data, ...rest } = pick(r)
    setState(rest)
    setState('data', reconcile(data as T, { merge: true }) as never)
    if (r.data !== undefined) onData?.(r.data)
  })
  return state
}

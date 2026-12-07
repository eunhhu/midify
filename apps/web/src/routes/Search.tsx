/**
 * 검색. 포커스가 날아가던 버그 대책:
 * - 결과는 createQ(서스펜드 안 함)로 읽는다 → 라우트가 다시 그려지지 않는다.
 * - 입력창 value는 처음 한 번만 넣고, 이후 코드에서 다시 쓰지 않는다 (한글 IME 조합 중에 value를 건드리면 조합이 깨짐).
 * - URL ?q= 는 디바운스된 값으로 replace만 한다 (입력창으로 되돌려 쓰지 않음).
 * - 검색어가 바뀌면 이전 요청은 취소된다 (서버의 iTunes 대기열에서도 빠짐).
 * - 다른 탭에 갔다 와도 마지막 검색어(지운 상태 포함)로 다시 연다: 주소에 ?q=가 없으면 기억해 둔 값 (탭 바·스와이프·단축키 모두).
 */
import { useNavigate, useSearch } from '@tanstack/solid-router'
import { keepPreviousData } from '@tanstack/solid-query'
import LoaderCircle from 'lucide-solid/icons/loader-circle'
import SearchIcon from 'lucide-solid/icons/search'
import X from 'lucide-solid/icons/x'
import { createEffect, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js'
import { RecentPlays } from '../components/RecentPlays.tsx'
import { ErrorNote } from '../components/Shelf.tsx'
import { TrackList, TrackListSkeleton } from '../components/TrackRow.tsx'
import { api, ApiError, unwrap } from '../lib/api.ts'
import { warmArt } from '../components/Artwork.tsx'
import { recentPlaysQuery } from '../lib/history.ts'
import { me } from '../lib/library.ts'
import { createQ, queryClient } from '../lib/query.ts'
import { playTracks } from '../lib/queue.ts'
import { onPrefetch } from '../lib/tabs.ts'

const RECENT_KEY = 'midify.recentSearches'
const LAST_KEY = 'midify.lastSearch'
/** 마지막으로 입력창에 있던 글 (이 탭이 살아 있는 동안) */
let lastText: string = (() => {
  try {
    return sessionStorage.getItem(LAST_KEY) ?? ''
  } catch {
    return ''
  }
})()
/** 설정 '유튜브 소스 사용'에 따라 결과가 달라지므로 키에 넣는다 (켜고 끄면 바로 다시 검색) */
const searchQuery = (q: string) => ({
  queryKey: ['search', q, !!me()?.settings.youtube] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => unwrap(api.search.get({ query: { q }, fetch: { signal } })),
  staleTime: 10 * 60_000,
})

// 옆 탭(홈·트렌딩)에서 밀어 넘어오기 전에 마지막 검색 결과를 미리
onPrefetch('/search', () => {
  const q = searchQuery(lastText.trim())
  if (!q.queryKey[1]) return
  void queryClient.prefetchQuery(q).then(() =>
    warmArt((queryClient.getQueryData<Awaited<ReturnType<typeof q.queryFn>>>(q.queryKey) ?? []).slice(0, 12).map((t) => t.artworkUrl), 120),
  )
})

const keepText = (t: string) => {
  lastText = t
  try {
    sessionStorage.setItem(LAST_KEY, t)
  } catch {
    /* 저장 못 해도 이 탭에선 기억한다 */
  }
}
const loadRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
  } catch {
    return []
  }
}

export function SearchPage() {
  const search = useSearch({ from: '/search' })
  const navigate = useNavigate({ from: '/search' })
  const fromUrl = untrack(() => search().q)
  const initial = fromUrl ?? lastText

  const [text, setText] = createSignal(initial)
  const [term, setTerm] = createSignal(initial.trim())
  const [recent, setRecent] = createSignal(loadRecent())
  let input: HTMLInputElement | undefined

  // 타이핑이 멈추면 검색 (한글은 조합 중 값도 들어오지만 디바운스가 흡수)
  createEffect(
    on(text, (t) => {
      keepText(t)
      const h = setTimeout(() => setTerm(t.trim()), 380)
      onCleanup(() => clearTimeout(h))
    }, { defer: true }),
  )
  createEffect(
    on(term, (q) => void navigate({ search: { q: q || undefined }, replace: true }), { defer: true }),
  )

  const results = createQ(() => ({ ...searchQuery(term()), enabled: term().length > 0, placeholderData: keepPreviousData }))
  // 검색어가 없을 때: 최근 검색어 아래에 최근 들은 곡
  const recentPlays = createQ(recentPlaysQuery)
  const plays = () => recentPlays.data?.items ?? []

  const remember = (q: string) => {
    const next = [q, ...recent().filter((r) => r !== q)].slice(0, 8)
    setRecent(next)
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next))
    } catch {
      /* 저장 못 해도 그만 */
    }
  }

  const setQuery = (q: string) => {
    if (input) input.value = q
    setText(q)
    setTerm(q.trim())
  }

  onMount(() => {
    if (fromUrl === undefined && initial.trim()) void navigate({ search: { q: initial.trim() }, replace: true }) // 되살린 검색어도 주소에
    if (fromUrl !== undefined) keepText(fromUrl)
    if (!initial && window.matchMedia('(hover: hover)').matches) input?.focus()
  })
  // 목록을 만지면 키보드를 내린다 (결과를 보려고 스크롤할 때)
  const dropKeyboard = () => {
    if (document.activeElement === input) input?.blur()
  }

  const busy = () => results.isFetching && term().length > 0
  const tracks = () => (term() ? (results.data ?? []) : [])

  return (
    <div class="pb-8" data-tab="/search">
      {/* 떠 있는 반투명 검색창: 결과가 뒤로 흐리게 지나간다. 위쪽은 살짝 어둡게 번져 글자가 겹쳐 보이지 않게 */}
      <div class="pointer-events-none sticky top-0 z-10 bg-gradient-to-b from-bg/90 via-bg/60 to-transparent px-3 pt-3 pb-5 md:px-8 md:pt-6">
        <label class="calm-when-sheet pointer-events-auto flex items-center gap-3 rounded-full border border-white/[0.08] bg-raise/70 px-4 shadow-lg shadow-black/40 ring-accent/60 backdrop-blur-xl backdrop-saturate-150 transition focus-within:bg-raise/85 focus-within:ring-2 android:bg-raise/95 android:focus-within:bg-raise/95">
          <Show when={busy()} fallback={<SearchIcon class="size-5 shrink-0 text-dim" />}>
            <LoaderCircle class="size-5 shrink-0 animate-spin text-accent" />
          </Show>
          <input
            ref={input}
            type="search"
            aria-label="검색"
            enterkeyhint="search"
            autocomplete="off"
            autocorrect="off"
            spellcheck={false}
            class="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-faint [&::-webkit-search-cancel-button]:hidden"
            placeholder="노래, 아티스트, 앨범"
            value={initial}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.isComposing) {
                setTerm(e.currentTarget.value.trim())
                if (e.currentTarget.value.trim()) remember(e.currentTarget.value.trim())
                e.currentTarget.blur()
              }
            }}
            data-testid="search-input"
          />
          <Show when={text()}>
            <button
              class="grid size-7 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg"
              onClick={(e) => {
                e.preventDefault()
                setQuery('')
                input?.focus()
              }}
              aria-label="지우기"
            >
              <X class="size-4" />
            </button>
          </Show>
        </label>
      </div>

      <div class="-mt-2 px-2 md:px-6" data-testid="search-results" onTouchStart={dropKeyboard}>
        <Show
          when={term()}
          fallback={
            <Show
              when={recent().length || plays().length}
              fallback={
                <Show when={!recentPlays.isPending}>
                  <div class="flex flex-col items-center px-6 pt-16 text-center">
                    <SearchIcon class="size-10 text-faint" stroke-width={1.5} />
                    <p class="mt-4 font-medium">듣고 싶은 곡을 찾아보세요</p>
                    <p class="mt-1 text-sm text-dim">노래 제목, 아티스트, 앨범 이름으로 찾을 수 있어요</p>
                  </div>
                </Show>
              }
            >
              <div class="flex flex-col gap-7 pt-2">
                <Show when={recent().length}>
                  <div class="px-2">
                    <div class="mb-3 flex items-center justify-between">
                      <h2 class="text-sm font-semibold text-dim">최근 검색</h2>
                      <button class="text-xs text-faint hover:text-fg" onClick={() => (setRecent([]), localStorage.removeItem(RECENT_KEY))}>
                        모두 지우기
                      </button>
                    </div>
                    <div class="flex flex-wrap gap-2">
                      <For each={recent()}>
                        {(r) => (
                          <button class="rounded-full bg-white/[0.07] px-3.5 py-1.5 text-sm hover:bg-white/[0.12]" onClick={() => setQuery(r)}>
                            {r}
                          </button>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
                {/* 검색어만이 아니라 들었던 곡도: 검색 결과처럼 그 곡만 큐에 넣고, 이어지는 곡은 자동 재생(추천)이 채운다 */}
                <RecentPlays items={plays()} small onPlay={(list, i) => void playTracks([list[i]!.itunesId])} />
              </div>
            </Show>
          }
        >
          <Show when={results.isError && !results.data}>
            <div class="pt-2">
              <ErrorNote
                error={
                  results.error instanceof ApiError && results.error.status === 429
                    ? new Error('지금 검색이 몰려 있어요. 잠시 후 자동으로 다시 시도해요')
                    : results.error
                }
              />
            </div>
          </Show>
          <Show when={!results.isPending || results.data} fallback={<TrackListSkeleton />}>
            <Show
              when={tracks().length > 0}
              fallback={<Show when={!busy()}><p class="px-4 pt-10 text-center text-dim">'{term()}'에 맞는 곡이 없어요</p></Show>}
            >
              <div class={`transition-opacity ${results.isPlaceholderData ? 'opacity-60' : ''}`}>
                <TrackList
                  tracks={tracks()}
                  onPlay={(i) => {
                    const t = tracks()[i]!
                    remember(term())
                    // 검색에서 고른 곡은 그 곡만 큐에 넣고, 이어지는 곡은 자동 재생(추천)이 채운다
                    void playTracks([t.itunesId])
                  }}
                />
              </div>
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  )
}

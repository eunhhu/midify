/**
 * 재생 기록 (보관함 › 최근 재생 › 모두 보기): 곡마다 한 줄, 마지막으로 들은 순, 날짜별로 묶어서.
 * 50곡씩 받아 이어 붙인다: 끝에 다다르면 다음 쪽을 저절로 (더 없으면 멈춤).
 * 곡을 누르면 그 곡부터 기록 순서대로 큐에 넣는다 (예전에 듣던 흐름 그대로 다시 듣기)
 */
import Clock from 'lucide-solid/icons/clock'
import { createEffect, createMemo, createSignal, Index, on, onCleanup, Show } from 'solid-js'
import { ErrorNote, PageTitle } from '../components/Shelf.tsx'
import { TrackList, TrackListSkeleton } from '../components/TrackRow.tsx'
import { dayLabel, fmtClock } from '../lib/format.ts'
import { fetchHistory, type HistoryItem } from '../lib/history.ts'
import { createQ } from '../lib/query.ts'
import { playTracks } from '../lib/queue.ts'

const PAGE = 50
/** 큐 한 번에 넣을 수 있는 곡 수 (서버 ItunesIds maxItems) 안쪽으로 */
const QUEUE_MAX = 300

export function HistoryPage() {
  // 첫 쪽은 쿼리로(새로 들은 곡이 생기면 무효화돼 다시 받는다), 그 뒤 쪽은 여기서 이어 붙인다
  const first = createQ(() => ({ queryKey: ['history', 'page'], queryFn: () => fetchHistory({ limit: PAGE }), staleTime: 30_000 }))
  const [more, setMore] = createSignal<HistoryItem[]>([])
  const [next, setNext] = createSignal<string | null>(null)
  const [loading, setLoading] = createSignal(false)
  const [moreError, setMoreError] = createSignal<Error | null>(null)
  // 첫 쪽이 바뀌면(방금 들은 곡이 맨 위로) 이어 붙인 쪽은 버리고 그 뒤부터 다시
  createEffect(
    on(
      () => first.data,
      (d) => {
        setMore([])
        setNext(d?.next ?? null)
        setMoreError(null)
      },
    ),
  )

  const items = createMemo(() => {
    // 쪽 사이에 다시 들은 곡이 끼면 겹칠 수 있다 → 앞에 나온 것만
    const seen = new Set<number>()
    return [...(first.data?.items ?? []), ...more()].filter((t) => !seen.has(t.itunesId) && !!seen.add(t.itunesId))
  })
  const groups = createMemo(() => {
    const out: { label: string; start: number; items: HistoryItem[] }[] = []
    items().forEach((t, i) => {
      const label = dayLabel(t.playedAt)
      const last = out[out.length - 1]
      if (last?.label === label) last.items.push(t)
      else out.push({ label, start: i, items: [t] })
    })
    return out
  })

  let sentinel: HTMLDivElement | undefined
  let io: IntersectionObserver | undefined
  const loadMore = async () => {
    const before = next()
    if (!before || loading() || moreError()) return
    setLoading(true)
    try {
      const page = await fetchHistory({ limit: PAGE, before })
      setMore((m) => [...m, ...page.items])
      setNext(page.next)
    } catch (e) {
      setMoreError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
      // 받은 뒤에도 끝이 화면 안이면(목록이 짧음) 관찰을 다시 걸어 한 번 더
      if (sentinel && io) {
        io.unobserve(sentinel)
        io.observe(sentinel)
      }
    }
  }
  const watchEnd = (el: HTMLDivElement) => {
    sentinel = el
    io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void loadMore(), { rootMargin: '0px 0px 800px 0px' })
    io.observe(el)
    onCleanup(() => io?.disconnect())
  }

  const play = (i: number) => {
    const list = items().slice(i, i + QUEUE_MAX)
    void playTracks(
      list.map((t) => t.itunesId),
      0,
    )
  }

  return (
    <div class="pb-10">
      <PageTitle sub="30초 넘게 들은 곡이 마지막으로 들은 순서대로 남아요">재생 기록</PageTitle>
      <Show when={!first.isError} fallback={<ErrorNote error={first.error} />}>
        <Show when={!first.isPending} fallback={<div class="px-2 md:px-6"><TrackListSkeleton /></div>}>
          <Show
            when={items().length}
            fallback={
              <div class="flex flex-col items-center px-6 pt-12 text-center">
                <Clock class="size-10 text-faint" stroke-width={1.5} />
                <p class="mt-4 font-medium">아직 기록이 없어요</p>
                <p class="mt-1 text-sm text-dim">곡을 30초 넘게 들으면 여기 쌓여요</p>
              </div>
            }
          >
            <div class="px-2 md:px-6">
              <Index each={groups()}>
                {(g) => (
                  <section>
                    <h2 class="px-2 pt-5 pb-1 text-sm font-semibold text-dim">{g().label}</h2>
                    <TrackList
                      tracks={g().items}
                      meta={(t) => {
                        const h = t as HistoryItem
                        return `${fmtClock(h.playedAt)}${h.plays > 1 ? ` · ${h.plays}번` : ''}`
                      }}
                      onPlay={(i) => play(g().start + i)}
                    />
                  </section>
                )}
              </Index>
              <div ref={watchEnd} class="h-px" />
              <Show when={loading()}>
                <TrackListSkeleton rows={3} />
              </Show>
              <Show when={moreError()}>
                <div class="pt-3">
                  <ErrorNote error={moreError()} retry={() => (setMoreError(null), void loadMore())} />
                </div>
              </Show>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  )
}

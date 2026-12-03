import { createEffect, createMemo, For, on, onCleanup, onMount, Show } from 'solid-js'
import { api, unwrap } from '../lib/api.ts'
import { DUR, scrollGlide } from '../lib/motion.ts'
import { createQ } from '../lib/query.ts'
import { activeLine, parseLrc } from '../player/lyrics.ts'
import { addLyricSource, scrubTarget } from '../player/scrub.ts'
import { engine, player } from '../player/store.ts'

/**
 * 싱크 가사면 지금 줄을 따라가고, 줄을 누르면 그 위치로. 일반 가사면 그냥 보여준다.
 * 재생 위치 막대를 끄는 동안엔 놓을 자리의 줄을 따라가고(강조색), 막대는 보이는 가사의 줄 시작에 붙는다 (player/scrub.ts).
 */
export function Lyrics(p: { class?: string; big?: boolean }) {
  const trackId = () => player.item?.trackId
  const q = createQ(() => ({
    queryKey: ['lyrics', trackId()],
    queryFn: () => unwrap(api.tracks({ trackId: trackId()! }).lyrics.get()),
    enabled: trackId() !== undefined,
    staleTime: 60 * 60_000,
    retry: 1,
  }))
  const lines = createMemo(() => (q.data?.synced ? parseLrc(q.data.synced) : []))
  const current = createMemo(() => activeLine(lines(), scrubTarget() ?? player.position))
  const scrubbing = () => scrubTarget() !== null

  /*
   * 스크롤은 '지금 줄'에서 매번 계산한다. 이전 곡·이전 화면의 스크롤 위치를 들고 있지 않는다.
   * - 처음 보일 때(가사 열기, 화면 크기 변경으로 다시 보임), 가사가 새로 그려질 때 → 애니메이션 없이 바로 지금 줄
   * - 줄이 바뀔 때 → 부드럽게 따라감
   * - 사용자가 스크롤하면 그동안은 안 따라가고, 손을 뗀 지 4초 뒤 지금 줄로 돌아감
   * - 곡이 바뀌면 사용자 스크롤 상태도 버린다
   */
  let box: HTMLDivElement | undefined
  let userScrolling = false
  let resumeTimer: ReturnType<typeof setTimeout> | undefined

  const scrollToCurrent = (smooth: boolean) => {
    // 일반(싱크 없는) 가사는 따라갈 줄이 없다 → 사용자가 둔 위치 그대로 (곡이 바뀔 때만 맨 위로)
    if (!box || userScrolling || box.clientHeight === 0 || lines().length === 0) return
    const i = current()
    const el = i >= 0 ? box.querySelector<HTMLElement>(`[data-line="${i}"]`) : null
    const top = el ? el.offsetTop - box.clientHeight * 0.38 : 0
    void scrollGlide(box, { top }, smooth ? DUR.scroll : 0)
  }

  const onUserScroll = () => {
    userScrolling = true
    clearTimeout(resumeTimer)
    resumeTimer = setTimeout(() => {
      userScrolling = false
      scrollToCurrent(true)
    }, 4000)
  }

  // 곡이 바뀜: 이전 곡에서 한 스크롤은 의미 없음. 가사가 오기 전엔 맨 위
  createEffect(
    on(
      trackId,
      () => {
        userScrolling = false
        clearTimeout(resumeTimer)
        if (box) void scrollGlide(box, { top: 0 }, 0)
      },
      { defer: true },
    ),
  )
  // 가사가 (새로) 그려짐 → 바로 지금 줄
  createEffect(on(lines, () => scrollToCurrent(false)))
  // 줄이 바뀜 → 부드럽게. 막대를 끄는 중엔 손을 바로 따라가게 즉시
  createEffect(on(current, () => scrollToCurrent(!scrubbing()), { defer: true }))
  // 막대를 잡으면 가사를 손으로 스크롤해 둔 상태는 버린다 (끄는 위치를 따라가야 하니까)
  createEffect(
    on(scrubbing, (active) => {
      if (!active) return
      userScrolling = false
      clearTimeout(resumeTimer)
      scrollToCurrent(false)
    }),
  )

  onMount(() => {
    onCleanup(addLyricSource({ el: () => box, times: () => lines().map((l) => l.time) }))
    // 숨어 있다가 보이게 됐거나(display:none → 보임) 크기가 바뀌면 다시 맞춘다
    const ro = new ResizeObserver(() => scrollToCurrent(false))
    ro.observe(box!)
    onCleanup(() => ro.disconnect())
  })
  onCleanup(() => clearTimeout(resumeTimer))

  return (
    <div
      ref={box}
      class={`thin-scrollbar relative overflow-y-auto ${p.class ?? ''}`}
      onWheel={onUserScroll}
      onTouchMove={onUserScroll}
      onKeyDown={(e) => ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key) && onUserScroll()}
      data-testid="lyrics"
    >
      <Show when={trackId() !== undefined} fallback={<Empty text="재생 중인 곡이 없어요" />}>
        <Show when={!q.isPending} fallback={<Empty text="가사 불러오는 중…" />}>
          <Show
            when={lines().length > 0}
            fallback={
              <Show when={q.data?.plain} fallback={<Empty text={q.data?.instrumental ? '연주곡이에요' : '가사를 찾지 못했어요'} />}>
                <p class={`whitespace-pre-line py-6 leading-relaxed text-dim ${p.big ? 'text-xl font-semibold' : 'text-[15px]'}`}>{q.data!.plain}</p>
              </Show>
            }
          >
            <div class={`flex flex-col py-[30vh] ${p.big ? 'gap-5' : 'gap-3'}`}>
              <For each={lines()}>
                {(l, i) => (
                  <button
                    data-line={i()}
                    aria-current={i() === current() ? 'true' : undefined}
                    class={`lyric-line text-left font-semibold ${p.big ? 'text-2xl leading-snug md:text-3xl' : 'text-lg leading-snug'} ${
                      i() === current() ? (scrubbing() ? 'text-accent' : 'text-fg') : i() < current() ? 'text-fg/35' : 'text-fg/45 hover:text-fg/70'
                    }`}
                    onClick={() => engine().seekTrack(l.time)}
                  >
                    {l.text || '♪'}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  )
}

const Empty = (p: { text: string }) => <div class="grid h-full min-h-40 place-items-center text-sm text-faint">{p.text}</div>

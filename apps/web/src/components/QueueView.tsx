import ListMusic from 'lucide-solid/icons/list-music'
import RefreshCw from 'lucide-solid/icons/refresh-cw'
import Repeat from 'lucide-solid/icons/repeat'
import Repeat1 from 'lucide-solid/icons/repeat-1'
import Shuffle from 'lucide-solid/icons/shuffle'
import Sparkles from 'lucide-solid/icons/sparkles'
import X from 'lucide-solid/icons/x'
import { createMemo, For, Show } from 'solid-js'
import { fmtTotal } from '../lib/format.ts'
import { createPlaylist, me, setAutoplay, setRepeat } from '../lib/library.ts'
import { clearUpcoming, currentIndex, jumpTo, queue, removeAt, retryTrack, setShuffle, shuffleOn } from '../lib/queue.ts'
import { TrackRow } from './TrackRow.tsx'

/** 지금 곡 + 다음 곡들. 오른쪽 패널(데스크톱)과 큐 화면(모바일)에서 같이 쓴다 */
export function QueueView(p: { compact?: boolean }) {
  const cur = () => currentIndex()
  const items = () => queue()?.items ?? []
  const upcoming = createMemo(() => items().map((it, i) => ({ it, i })).filter((x) => x.i > cur()))
  const played = createMemo(() => items().map((it, i) => ({ it, i })).filter((x) => x.i < cur()))
  const remainingSec = () => upcoming().reduce((s, x) => s + (x.it.durationMs ?? 0) / 1000, 0)

  const repeat = () => me()?.settings.repeat ?? 'off'
  const autoplay = () => me()?.settings.autoplay ?? true
  const chip = (on: boolean) =>
    `flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-40 ${on ? 'bg-accent/15 text-accent' : 'bg-white/[0.06] text-dim hover:text-fg'}`

  const row = (x: { it: ReturnType<typeof items>[number]; i: number }, dim = false) => (
    <TrackRow
      track={x.it}
      active={x.i === cur()}
      dim={dim}
      quick={false}
      showStatus
      onPlay={() => (x.it.status === 'failed' ? void retryTrack(x.it.trackId) : jumpTo(x.i))}
      menu={[
        { label: '큐에서 빼기', icon: X, run: () => void removeAt(x.i) },
        ...(x.it.status === 'failed' ? [{ label: '다시 가져오기', icon: RefreshCw, run: () => void retryTrack(x.it.trackId) }] : []),
      ]}
      trailing={
        <button
          class="hidden size-8 shrink-0 place-items-center rounded-full text-faint hover:bg-white/10 hover:text-fg group-hover:grid group-focus-within:grid pointer-coarse:grid"
          onClick={(e) => (e.stopPropagation(), void removeAt(x.i))}
          aria-label="큐에서 빼기"
        >
          <X class="size-4" />
        </button>
      }
    />
  )

  return (
    <div class="flex flex-col gap-5" data-testid="queue-view">
      <Show
        when={items().length > 0}
        fallback={
          <div class="flex flex-col items-center gap-3 py-16 text-center text-dim">
            <ListMusic class="size-10 text-faint" stroke-width={1.5} />
            <div>큐가 비어 있어요</div>
            <div class="text-sm text-faint">곡을 누르면 여기서부터 이어서 재생돼요</div>
          </div>
        }
      >
        <Show when={cur() >= 0}>
          <section>
            <h3 class="mb-1 px-2 text-xs font-semibold tracking-wide text-faint">지금 재생 중</h3>
            {row({ it: items()[cur()]!, i: cur() })}
          </section>
        </Show>

        {/* 재생 방식: 셔플 · 반복 · 자동 재생(끄면 큐·플레이리스트만). 큐가 끝나면 어떻게 되는지 한 줄로 */}
        <section class="px-2">
          <div class="flex flex-wrap gap-2" role="group" aria-label="재생 방식">
            <button class={chip(shuffleOn())} aria-pressed={shuffleOn()} onClick={() => void setShuffle(!shuffleOn())}>
              <Shuffle class="size-3.5" /> 셔플
            </button>
            <button class={chip(repeat() !== 'off')} aria-pressed={repeat() !== 'off'} onClick={() => void setRepeat(({ off: 'all', all: 'one', one: 'off' } as const)[repeat()])}>
              <Show when={repeat() === 'one'} fallback={<Repeat class="size-3.5" />}>
                <Repeat1 class="size-3.5" />
              </Show>
              {repeat() === 'one' ? '한 곡 반복' : repeat() === 'all' ? '전체 반복' : '반복'}
            </button>
            <button
              class={chip(autoplay() && repeat() === 'off')}
              aria-pressed={autoplay()}
              disabled={repeat() !== 'off'}
              onClick={() => void setAutoplay(!autoplay())}
              data-testid="autoplay-toggle"
            >
              <Sparkles class="size-3.5" /> 자동 재생
            </button>
          </div>
          <p class="mt-2 text-xs text-faint" aria-live="polite">
            {repeat() === 'one'
              ? '지금 곡을 계속 반복해요'
              : repeat() === 'all'
                ? '큐가 끝나면 처음부터 다시 재생해요'
                : autoplay()
                  ? '큐가 끝나가면 어울리는 곡을 이어 붙여요'
                  : '큐(플레이리스트)만 재생하고 끝나면 멈춰요'}
          </p>
        </section>

        <section>
          <div class="mb-1 flex items-center justify-between px-2">
            <h3 class="text-xs font-semibold tracking-wide text-faint">
              다음 곡 <Show when={upcoming().length}>· {upcoming().length}곡 · {fmtTotal(remainingSec())}</Show>
            </h3>
            <Show when={upcoming().length}>
              <button class="text-xs text-dim hover:text-fg" onClick={() => void clearUpcoming()}>
                비우기
              </button>
            </Show>
          </div>
          <For each={upcoming()}>{(x) => row(x)}</For>
        </section>

        <Show when={!p.compact && played().length}>
          <section>
            <h3 class="mb-1 px-2 text-xs font-semibold tracking-wide text-faint">들은 곡</h3>
            <For each={played()}>{(x) => row(x, true)}</For>
          </section>
        </Show>

        <button
          class="self-start rounded-full border border-line px-4 py-2 text-sm text-dim hover:border-fg/30 hover:text-fg"
          onClick={() => void createPlaylist({ fromQueue: true })}
        >
          지금 큐를 플레이리스트로 저장
        </button>
      </Show>
    </div>
  )
}

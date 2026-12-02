import { Link, useNavigate } from '@tanstack/solid-router'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import ListMusic from 'lucide-solid/icons/list-music'
import LoaderCircle from 'lucide-solid/icons/loader-circle'
import MicVocal from 'lucide-solid/icons/mic-vocal'
import Pause from 'lucide-solid/icons/pause'
import Play from 'lucide-solid/icons/play'
import Repeat from 'lucide-solid/icons/repeat'
import Repeat1 from 'lucide-solid/icons/repeat-1'
import Shuffle from 'lucide-solid/icons/shuffle'
import SkipBack from 'lucide-solid/icons/skip-back'
import SkipForward from 'lucide-solid/icons/skip-forward'
import { createSignal, type JSX, Show } from 'solid-js'
import { fmtTime } from '../lib/format.ts'
import { swipe } from '../lib/gestures.ts'
import { me, setRepeat } from '../lib/library.ts'
import { queue, setShuffle, shuffleOn } from '../lib/queue.ts'
import { panel, togglePanel } from '../lib/ui.ts'
import { engine, player } from '../player/store.ts'
import { Artwork } from './Artwork.tsx'
import { LikeButton } from './TrackRow.tsx'

export function Scrubber(p: { class?: string; big?: boolean }) {
  const [drag, setDrag] = createSignal<number | null>(null)
  const pos = () => drag() ?? player.position
  const pct = () => (player.duration ? Math.min(100, (pos() / player.duration) * 100) : 0)
  return (
    <div class={`tabular flex items-center gap-2 text-[11px] text-faint ${p.class ?? ''}`}>
      <span class={`text-right ${p.big ? 'order-2 w-auto' : 'w-9'}`}>{fmtTime(pos())}</span>
      <input
        type="range"
        class={`scrubber ${p.big ? 'order-1 basis-full' : ''}`}
        min="0"
        max={player.duration || 0}
        step="0.1"
        value={pos()}
        style={{ '--pct': `${pct()}%` }}
        disabled={!player.loaded}
        aria-label="재생 위치"
        aria-valuetext={`${fmtTime(pos())} / ${fmtTime(player.duration)}`}
        onInput={(e) => setDrag(Number(e.currentTarget.value))}
        onChange={(e) => {
          engine().seekTrack(Number(e.currentTarget.value))
          setDrag(null)
        }}
      />
      <span class={p.big ? 'order-3 ml-auto' : 'w-9'}>{fmtTime(player.duration)}</span>
    </div>
  )
}

export function PlayButton(p: { class?: string; icon?: string }) {
  const loading = () => player.waiting || (player.buffering && !player.paused)
  return (
    <button
      class={`grid place-items-center rounded-full bg-fg text-bg transition-transform hover:scale-105 active:scale-95 disabled:opacity-40 ${p.class ?? 'size-9'}`}
      onClick={(e) => {
        e.stopPropagation()
        engine().unlock()
        engine().toggle()
      }}
      disabled={!player.item}
      aria-label={player.paused ? '재생' : '일시정지'}
      title={`${player.paused ? '재생' : '일시정지'} (Space)`}
      data-testid="play-toggle"
    >
      <Show
        when={!loading()}
        fallback={<LoaderCircle class={`${p.icon ?? 'size-[18px]'} animate-spin`} />}
      >
        <Show when={player.paused} fallback={<Pause class={p.icon ?? 'size-[18px]'} fill="currentColor" />}>
          <Play class={`${p.icon ?? 'size-[18px]'} translate-x-px`} fill="currentColor" />
        </Show>
      </Show>
    </button>
  )
}

const REPEAT_NEXT = { off: 'all', all: 'one', one: 'off' } as const
const REPEAT_LABEL = { off: '반복', all: '전체 반복', one: '한 곡 반복' } as const
export const repeatMode = () => me()?.settings.repeat ?? 'off'

/** 켜져 있으면 강조색 + 아래 점 (끄고 켜는 버튼이라는 걸 보이게) */
function ModeButton(p: { on: boolean; big?: boolean; label: string; title: string; onClick: () => void; disabled?: boolean; children: JSX.Element }) {
  return (
    <button
      class={`relative grid place-items-center rounded-full transition-colors active:scale-90 disabled:opacity-30 ${p.big ? 'size-11' : 'size-8'} ${p.on ? 'text-accent' : 'text-dim hover:text-fg'}`}
      onClick={() => p.onClick()}
      disabled={p.disabled}
      aria-label={p.label}
      aria-pressed={p.on}
      title={p.title}
    >
      {p.children}
      <Show when={p.on}>
        <span class={`absolute left-1/2 size-1 -translate-x-1/2 rounded-full bg-accent ${p.big ? 'bottom-0.5' : '-bottom-0.5'}`} />
      </Show>
    </button>
  )
}

export function ShuffleButton(p: { big?: boolean }) {
  return (
    <ModeButton
      big={p.big}
      on={shuffleOn()}
      label="셔플"
      title={shuffleOn() ? '셔플 끄기 (원래 순서로)' : '셔플'}
      disabled={!queue()?.items.length}
      onClick={() => void setShuffle(!shuffleOn())}
    >
      <Shuffle class={p.big ? 'size-[22px]' : 'size-4'} />
    </ModeButton>
  )
}

export function RepeatButton(p: { big?: boolean }) {
  return (
    <ModeButton
      big={p.big}
      on={repeatMode() !== 'off'}
      label={REPEAT_LABEL[repeatMode()]}
      title={`${REPEAT_LABEL[repeatMode()]}${repeatMode() === 'off' ? '' : ' 중'} (누르면 ${REPEAT_LABEL[REPEAT_NEXT[repeatMode()]]})`}
      onClick={() => void setRepeat(REPEAT_NEXT[repeatMode()])}
    >
      <Show when={repeatMode() === 'one'} fallback={<Repeat class={p.big ? 'size-[22px]' : 'size-4'} />}>
        <Repeat1 class={p.big ? 'size-[22px]' : 'size-4'} />
      </Show>
    </ModeButton>
  )
}

export function Transport(p: { big?: boolean }) {
  const btn = 'grid place-items-center rounded-full text-dim transition-colors hover:text-fg active:scale-90 disabled:opacity-30'
  return (
    <div class={`flex items-center ${p.big ? 'mx-auto w-full max-w-[360px] justify-between' : 'justify-center gap-4'}`}>
      <ShuffleButton big={p.big} />
      <button class={`${btn} ${p.big ? 'size-12' : 'size-8'}`} onClick={() => engine().prev()} disabled={!player.loaded} aria-label="이전 곡" title="이전 곡 (Shift+P)">
        <SkipBack class={p.big ? 'size-7' : 'size-[18px]'} fill="currentColor" />
      </button>
      <PlayButton class={p.big ? 'size-16' : 'size-9'} icon={p.big ? 'size-7' : 'size-[18px]'} />
      <button class={`${btn} ${p.big ? 'size-12' : 'size-8'}`} onClick={() => engine().next()} disabled={!player.item} aria-label="다음 곡" title="다음 곡 (Shift+N)">
        <SkipForward class={p.big ? 'size-7' : 'size-[18px]'} fill="currentColor" />
      </button>
      <RepeatButton big={p.big} />
    </div>
  )
}

/** 곡 정보 아래 줄: 준비 중이면 그걸 알려준다 */
export function Subline(p: { class?: string }) {
  return (
    <div class={`truncate text-dim ${p.class ?? 'text-[13px]'}`}>
      <Show when={player.waiting} fallback={player.item?.artist}>
        <span class="inline-flex items-center gap-1 text-accent">
          <LoaderCircle class="size-3 animate-spin" /> 곡을 준비하는 중
        </span>
      </Show>
    </div>
  )
}

/** 데스크톱: 하단 전체 플레이어 바 */
export function PlayerBar() {
  const navigate = useNavigate()
  const iconBtn = (on: boolean) =>
    `grid size-8 place-items-center rounded-full transition-colors hover:bg-white/10 ${on ? 'text-accent' : 'text-dim hover:text-fg'}`
  return (
    <div class="hidden h-[84px] grid-cols-[minmax(0,1fr)_minmax(0,600px)_minmax(0,1fr)] items-center gap-6 border-t border-line bg-panel/95 px-4 backdrop-blur md:grid">
      <div class="flex min-w-0 items-center gap-3">
        <Show
          when={player.item}
          fallback={<div class="text-sm text-faint">듣고 싶은 곡을 골라보세요</div>}
        >
          {(item) => (
            <>
              <button class="shrink-0" onClick={() => navigate({ to: '/now' })} aria-label="재생 화면 열기">
                <Artwork url={item().artworkUrl} class="size-14" size={200} />
              </button>
              <div class="min-w-0">
                <Link to="/now" class="block truncate text-sm font-medium hover:underline" data-testid="bar-title">
                  {item().title}
                </Link>
                <Subline />
              </div>
              <LikeButton itunesId={item().itunesId} />
            </>
          )}
        </Show>
      </div>
      <div class="flex flex-col gap-1">
        <Transport />
        <Scrubber />
      </div>
      <div class="flex items-center justify-end gap-1">
        <button class={iconBtn(panel() === 'lyrics')} onClick={() => togglePanel('lyrics')} aria-label="가사" aria-pressed={panel() === 'lyrics'} title="가사 (Y)">
          <MicVocal class="size-[18px]" />
        </button>
        <button class={iconBtn(panel() === 'queue')} onClick={() => togglePanel('queue')} aria-label="재생 목록" aria-pressed={panel() === 'queue'} title="재생 목록 (Q)">
          <ListMusic class="size-[18px]" />
        </button>
        <button class={iconBtn(false)} onClick={() => navigate({ to: '/now' })} aria-label="크게 보기" title="크게 보기 (F)">
          <ChevronDown class="size-[18px] rotate-180" />
        </button>
      </div>
    </div>
  )
}

/** 모바일: 탭 바 위에 떠 있는 미니 플레이어. 누르거나 위로 밀면 크게 보기, 옆으로 밀면 다음/이전 곡 */
export function MiniPlayer() {
  const navigate = useNavigate()
  const pct = () => (player.duration ? Math.min(100, (player.position / player.duration) * 100) : 0)
  return (
    <Show when={player.item}>
      {(item) => (
        <div class="px-2 pb-1.5 md:hidden">
          <div
            class="relative flex animate-rise items-center gap-3 overflow-hidden rounded-xl border border-white/5 bg-raise/95 p-2 pr-3 shadow-lg shadow-black/40 backdrop-blur-xl"
            onClick={() => navigate({ to: '/now' })}
            ref={(el) =>
              swipe(el, { up: () => navigate({ to: '/now' }), left: () => engine().next(), right: () => engine().prev() }, el)
            }
            data-testid="mini-player"
          >
            <Artwork url={item().artworkUrl} class="size-10" size={120} />
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-medium">{item().title}</div>
              <Subline class="text-xs" />
            </div>
            <LikeButton itunesId={item().itunesId} />
            <PlayButton class="size-9" />
            <button
              class="grid size-8 place-items-center text-dim active:scale-90"
              onClick={(e) => (e.stopPropagation(), engine().next())}
              aria-label="다음 곡"
            >
              <SkipForward class="size-[18px]" fill="currentColor" />
            </button>
            <div class="absolute inset-x-2 bottom-0 h-0.5 overflow-hidden rounded-full bg-white/10">
              <div class="h-full bg-fg/80" style={{ width: `${pct()}%` }} />
            </div>
          </div>
        </div>
      )}
    </Show>
  )
}

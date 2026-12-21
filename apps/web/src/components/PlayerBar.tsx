import { Link } from '@tanstack/solid-router'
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
import Volume1 from 'lucide-solid/icons/volume-1'
import Volume2 from 'lucide-solid/icons/volume-2'
import VolumeX from 'lucide-solid/icons/volume-x'
import { batch, createEffect, createSignal, type JSX, onCleanup, Show } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import { Motion } from 'solid-motionone'
import { openArtist } from '../lib/catalog.ts'
import { fmtTime } from '../lib/format.ts'
import { swipe } from '../lib/gestures.ts'
import { me, setRepeat } from '../lib/library.ts'
import { createGlide, fx } from '../lib/motion.ts'
import { grabMini, openNow } from '../lib/nowSheet.ts'
import { nextItem, queue, setShuffle, shuffleOn, starting } from '../lib/queue.ts'
import { panel, togglePanel } from '../lib/ui.ts'
import { canSetVolume, muted, setVolume, toggleMute, volume } from '../lib/volume.ts'
import { setScrubTarget, snapToLines, visibleLyricTimes } from '../player/scrub.ts'
import { engine, player } from '../player/store.ts'
import { Artwork, warmArt } from './Artwork.tsx'
import { Crossfade } from './Crossfade.tsx'
import { noCatalog, SourceBadge } from './SourceBadge.tsx'
import { LikeButton } from './TrackRow.tsx'
import { tr } from '../lib/i18n.ts'

/**
 * 재생 위치 막대. 마우스·터치 모두 막대 어디를 눌러도 그 자리로 가고, 끌면 따라온다
 * (네이티브 range는 iOS에서 손잡이를 잡아야만 움직여 탭이 안 먹었다).
 * - 마우스: 얇은 막대. 올리면 손잡이·강조색, 커서 자리의 시각
 * - 터치: 손가락 크기의 누를 자리, 손잡이가 늘 보이고 잡고 있으면 커진다. 시각은 손가락에 가리지 않게 위에
 * - 가사가 보이면 놓을 자리가 가사 줄 시작에 붙고, 가사는 그 줄로 따라간다 (player/scrub.ts)
 * - 키보드·스크린 리더는 안에 숨긴 range로 (5초씩)
 * - 아직 스트림을 안 불렀어도(앱을 막 열어 이어 들을 곡만 보일 때) 시작 위치를 옮길 수 있다
 */
export function Scrubber(p: { class?: string; big?: boolean }) {
  /** 끄는 중 손·커서 아래 위치(초): 손잡이·채움은 여기 */
  const [drag, setDrag] = createSignal<number | null>(null)
  /** 놓으면 갈 위치(초, 가사 줄에 붙인 값): 시각·가사·이동은 여기 */
  const [aim, setAim] = createSignal<number | null>(null)
  const [touching, setTouching] = createSignal(false)
  const [hover, setHover] = createSignal<number | null>(null)
  const dur = () => player.duration || 0
  const enabled = () => !!player.item && !player.waiting && dur() > 0
  const shown = () => aim() ?? player.position
  const pct = (sec: number) => (dur() ? Math.min(100, Math.max(0, (sec / dur()) * 100)) : 0)
  /**
   * 손잡이·채움 자리 (초). 끄는 중엔 손가락을 따라가다 가사 줄 가까이선 그 줄에 붙는다(aim).
   * 미끄러지는 때: 눌러서 다른 곳으로 옮길 때, 줄에 붙고 떨어질 때, 끄지 않을 때 1초 넘게 건너뛸 때(키·가사 줄 누르기·곡 바뀜)
   */
  let jolt = false
  const thumb = createGlide(
    () => (drag() !== null ? (aim() ?? drag()!) : player.position),
    (from, to) => {
      if (drag() === null) return Math.abs(to - from) > 1
      const j = jolt
      jolt = false
      return j
    },
  )
  const bubble = () => {
    const d = drag()
    if (d !== null) return { at: thumb(), sec: aim() ?? d }
    const h = hover()
    return h !== null ? { at: h, sec: h } : null
  }

  let track!: HTMLDivElement
  let times: number[] = []
  let lastLine = -1
  let stop: (() => void) | null = null

  const secAt = (x: number) => {
    const r = track.getBoundingClientRect()
    return r.width ? Math.min(1, Math.max(0, (x - r.left) / r.width)) * dur() : 0
  }
  const follow = (x: number, touch: boolean) => {
    const raw = secAt(x)
    // 붙는 거리: 화면에서 손가락 14px / 커서 8px 안쪽, 그래도 3초까지 (폰 막대는 짧아 14px이 10초 가까이 된다)
    const radius = Math.min(3, ((touch ? 14 : 8) / Math.max(track.getBoundingClientRect().width, 1)) * dur())
    const s = snapToLines(raw, times, radius, dur())
    // 처음 누를 때와 줄에 붙거나 떨어질 때는 손잡이가 미끄러져 간다
    if (drag() === null || s.line !== lastLine) jolt = true
    batch(() => {
      setDrag(raw)
      setAim(s.sec)
    })
    setScrubTarget(s.sec)
    if (touch && s.line >= 0 && s.line !== lastLine) navigator.vibrate?.(5) // 줄에 붙을 때 톡 (안드로이드)
    lastLine = s.line
  }
  const finish = (commit: boolean) => {
    stop?.()
    stop = null
    const to = aim()
    // 먼저 옮기고 끄는 상태를 푼다: 반대로 하면 가사가 옛 줄로 한 번 깜빡인다
    if (commit && to !== null) engine().seekTrack(to)
    batch(() => {
      setDrag(null)
      setAim(null)
    })
    setScrubTarget(null)
    setTouching(false)
    lastLine = -1
  }
  onCleanup(() => stop && finish(false))

  const onPointerDown = (e: PointerEvent) => {
    if (!enabled() || stop || (e.pointerType === 'mouse' && e.button !== 0)) return
    e.preventDefault()
    const id = e.pointerId
    const touch = e.pointerType !== 'mouse'
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture(id)
    } catch {
      /* 합성 이벤트 등: 아래 window 리스너로 충분 */
    }
    times = visibleLyricTimes()
    setTouching(touch)
    setHover(null)
    follow(e.clientX, touch)
    const move = (ev: PointerEvent) => ev.pointerId === id && follow(ev.clientX, touch)
    const up = (ev: PointerEvent) => ev.pointerId === id && finish(ev.type === 'pointerup')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }

  return (
    <div class={`tabular flex items-center gap-2 text-[11px] text-faint ${p.class ?? ''}`}>
      <span class={`text-right transition-colors ${p.big ? 'order-2 w-auto' : 'w-9'} ${drag() !== null ? 'text-fg' : ''}`}>{fmtTime(shown())}</span>
      <div
        class={`scrub ${p.big ? 'scrub-big order-1 basis-full' : 'min-w-0 flex-1'}`}
        data-no-swipe
        data-drag={drag() !== null ? '' : undefined}
        data-touch={touching() ? '' : undefined}
        aria-disabled={!enabled()}
        style={{ '--pct': `${pct(thumb())}%` }}
        onPointerDown={onPointerDown}
        onPointerMove={(e) => e.pointerType === 'mouse' && !stop && enabled() && setHover(secAt(e.clientX))}
        onPointerLeave={() => setHover(null)}
      >
        <div ref={track} class="scrub-track">
          <div class="scrub-fill" />
        </div>
        <div class="scrub-thumb" />
        <Show when={bubble()}>
          {(b) => (
            <div class="scrub-bubble" style={{ left: `clamp(20px, ${pct(b().at)}%, calc(100% - 20px))` }}>
              {fmtTime(b().sec)}
            </div>
          )}
        </Show>
        <input
          type="range"
          class="sr-only"
          min="0"
          max={dur()}
          step="5"
          value={shown()}
          disabled={!enabled()}
          aria-label={tr('play.position')}
          aria-valuetext={`${fmtTime(shown())} / ${fmtTime(dur())}`}
          onChange={(e) => engine().seekTrack(Number(e.currentTarget.value))}
        />
      </div>
      <span class={p.big ? 'order-3 ml-auto' : 'w-9'}>{fmtTime(dur())}</span>
    </div>
  )
}

export function PlayButton(p: { class?: string; icon?: string }) {
  const loading = () => starting() !== null || player.waiting || (player.buffering && !player.paused)
  return (
    <button
      class={`grid place-items-center rounded-full bg-fg text-bg transition-transform hover:scale-105 active:scale-95 disabled:opacity-40 ${p.class ?? 'size-9'}`}
      onClick={(e) => {
        e.stopPropagation()
        engine().unlock()
        engine().toggle()
      }}
      disabled={!player.item}
      aria-label={player.paused ? tr('play.play') : tr('play.pause')}
      title={`${player.paused ? tr('play.play') : tr('play.pause')} (Space)`}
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
const repeatLabel = (m: keyof typeof REPEAT_NEXT) => tr(`play.repeat.${m}`)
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
      label={tr('play.shuffle')}
      title={shuffleOn() ? tr('play.shuffleOff') : tr('play.shuffle')}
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
      label={repeatLabel(repeatMode())}
      title={tr('play.repeatHint', repeatLabel(repeatMode()), repeatMode() !== 'off', repeatLabel(REPEAT_NEXT[repeatMode()]))}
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
      <button class={`${btn} ${p.big ? 'size-12' : 'size-8'}`} onClick={() => engine().prev()} disabled={!player.loaded && !player.local} aria-label={tr('play.prev')} title={`${tr('play.prev')} (Shift+P)`}>
        <SkipBack class={p.big ? 'size-7' : 'size-[18px]'} fill="currentColor" />
      </button>
      <PlayButton class={p.big ? 'size-16' : 'size-9'} icon={p.big ? 'size-7' : 'size-[18px]'} />
      <button class={`${btn} ${p.big ? 'size-12' : 'size-8'}`} onClick={() => engine().next()} disabled={!player.item} aria-label={tr('play.next')} title={`${tr('play.next')} (Shift+N)`}>
        <SkipForward class={p.big ? 'size-7' : 'size-[18px]'} fill="currentColor" />
      </button>
      <RepeatButton big={p.big} />
    </div>
  )
}

/** 곡 정보 아래 줄: 준비 중이면 그걸 알려준다. link면 아티스트 이름을 누르면 아티스트 화면으로 (YouTube 곡은 아티스트 화면이 없어 뱃지만) */
export function Subline(p: { class?: string; link?: boolean }) {
  // 아티스트 화면이 없는 곡 (YouTube 곡·올린 곡): 이름을 링크로 만들지 않고 출처 뱃지를 붙인다
  const youtube = () => !!player.item && noCatalog(player.item)
  const artist = () =>
    p.link && player.item && !youtube() ? (
      <button
        type="button"
        class="max-w-full truncate text-left hover:text-fg hover:underline"
        onClick={(e) => (e.stopPropagation(), void openArtist(player.item!.itunesId))}
        aria-label={tr('play.artistScreen', player.item.artist)}
      >
        {player.item.artist}
      </button>
    ) : (
      player.item?.artist
    )
  return (
    <div class={`truncate text-dim ${p.class ?? 'text-[13px]'}`}>
      <Show
        when={player.waiting}
        fallback={
          <>
            <Show when={youtube()}>
              <SourceBadge track={player.item!} class="mr-1.5 -mt-px" />
            </Show>
            {artist()}
          </>
        }
      >
        <span class="inline-flex items-center gap-1 text-accent">
          <LoaderCircle class="size-3 animate-spin" /> {tr('play.preparing')}
        </span>
      </Show>
    </div>
  )
}

/** 음량 (마우스 기기만): 아이콘 = 음소거, 막대 = 음량. 화살표로 5%씩 */
function VolumeControl() {
  const level = () => (muted() ? 0 : volume())
  // 음소거·M 키로 바뀔 땐 손잡이가 미끄러지고, 막대를 직접 움직일 땐 바로 따라간다
  let direct = false
  const shownLevel = createGlide(level, () => !direct)
  const icon = () => (level() === 0 ? VolumeX : level() < 0.5 ? Volume1 : Volume2)
  return (
    <div class="mr-1 flex items-center">
      <button
        class={`grid size-8 place-items-center rounded-full transition-colors hover:bg-white/10 ${muted() ? 'text-accent' : 'text-dim hover:text-fg'}`}
        onClick={() => toggleMute()}
        aria-label={tr('play.mute')}
        aria-pressed={muted()}
        title={`${muted() ? tr('play.unmute') : tr('play.mute')} (M)`}
      >
        <Dynamic component={icon()} class="size-[18px]" />
      </button>
      <input
        type="range"
        class="vol w-24"
        min="0"
        max="1"
        step="0.05"
        value={shownLevel()}
        style={{ '--pct': `${shownLevel() * 100}%` }}
        onInput={(e) => {
          direct = true
          setVolume(Number(e.currentTarget.value))
          direct = false
        }}
        aria-label={tr('play.volume')}
        aria-valuetext={`${Math.round(level() * 100)}%`}
      />
    </div>
  )
}

/** 데스크톱 배치(md 이상)인지: 미니 플레이어와 하단 바 중 보이는 쪽만 다음 곡 아트를 미리 받는다 */
const wide = typeof matchMedia === 'function' ? matchMedia('(min-width: 768px)') : { matches: true }

/** 데스크톱: 하단 전체 플레이어 바 */
export function PlayerBar(p: { inert?: boolean }) {
  // 다음 곡 아트를 미리: 곡이 바뀌는 순간 새 그림이 이미 받아져 있어 바로 겹쳐 바뀐다 (보이는 쪽 크기만)
  createEffect(() => wide.matches && warmArt([nextItem()?.artworkUrl], 200))
  const iconBtn = (on: boolean) =>
    `grid size-8 place-items-center rounded-full transition-colors hover:bg-white/10 ${on ? 'text-accent' : 'text-dim hover:text-fg'}`
  return (
    <div class="hidden h-[84px] grid-cols-[minmax(0,1fr)_minmax(0,600px)_minmax(0,1fr)] items-center gap-6 border-t border-line bg-panel/95 px-4 backdrop-blur md:grid" inert={p.inert || undefined}>
      <div class="flex min-w-0 items-center gap-3">
        <Show
          when={player.item}
          fallback={<div class="text-sm text-faint">{tr('play.pickSong')}</div>}
        >
          {(item) => (
            <>
              <button class="shrink-0" onClick={openNow} aria-label={tr('play.openNow')}>
                <Artwork url={item().artworkUrl} class="size-14" size={200} fade />
              </button>
              <Crossfade key={item().trackId} class="min-w-0">
                <Link
                  to="/now"
                  class="block truncate text-sm font-medium hover:underline"
                  data-testid="bar-title"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey) return
                    e.preventDefault()
                    openNow()
                  }}
                >
                  {item().title}
                </Link>
                <Subline link />
              </Crossfade>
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
        <Show when={canSetVolume()}>
          <VolumeControl />
        </Show>
        <button class={iconBtn(panel() === 'lyrics')} onClick={() => togglePanel('lyrics')} aria-label={tr('nav.lyrics')} aria-pressed={panel() === 'lyrics'} title={`${tr('nav.lyrics')} (Y)`}>
          <MicVocal class="size-[18px]" />
        </button>
        <button class={iconBtn(panel() === 'queue')} onClick={() => togglePanel('queue')} aria-label={tr('nav.queue')} aria-pressed={panel() === 'queue'} title={`${tr('nav.queue')} (Q)`}>
          <ListMusic class="size-[18px]" />
        </button>
        <button class={iconBtn(false)} onClick={openNow} aria-label={tr('play.big')} title={`${tr('play.big')} (F)`}>
          <ChevronDown class="size-[18px] rotate-180" />
        </button>
      </div>
    </div>
  )
}

/**
 * 모바일: 탭 바 위에 떠 있는 미니 플레이어. 누르면 크게 보기가 여기서 자라 오르고, 위로 밀면 손가락을 따라 자란다 (lib/nowSheet.ts).
 * 옆으로 밀면 다음/이전 곡. 크게 보기가 열려 있어도 그 밑에 그대로 둔다 (닫힐 때 아트가 돌아올 자리, 본문 높이가 그대로)
 */
export function MiniPlayer(p: { covered?: boolean }) {
  const pct = () => (player.duration ? Math.min(100, (player.position / player.duration) * 100) : 0)
  createEffect(() => !wide.matches && warmArt([nextItem()?.artworkUrl], 120))
  return (
    <Show when={player.item}>
      {(item) => (
        // 떠오르는 움직임은 감싸는 요소가, 옆으로 밀어 곡 넘기기(transform)는 안쪽 카드가 쥔다
        // 가려졌을 때의 inert는 안쪽 카드에 (Motion.div의 속성이 바뀌면 떠오르는 효과가 처음 모습으로 돌아가 버린다)
        <Motion.div {...fx.rise} class="px-2 pb-1.5 md:hidden">
          <div
            inert={p.covered || undefined}
            aria-hidden={p.covered || undefined}
            class="relative flex items-center gap-3 overflow-hidden rounded-xl border border-white/5 bg-raise p-2 shadow-lg shadow-black/40"
            onClick={openNow}
            ref={(el) => {
              swipe(el, { left: () => engine().next(), right: () => engine().prev() }, el)
              grabMini(el)
            }}
            data-mini-card
            data-testid="mini-player"
          >
            <Artwork url={item().artworkUrl} class="size-10" size={120} fade />
            <Crossfade key={item().trackId} class="min-w-0 flex-1">
              <div class="truncate text-sm font-medium">{item().title}</div>
              <Subline class="text-xs" />
            </Crossfade>
            {/* 보이는 원은 그대로, 손가락으로 누르는 자리만 44px (tap-y / after) → 카드 높이는 그대로 */}
            <div class="flex shrink-0 items-center gap-1">
              <LikeButton itunesId={item().itunesId} class="tap-y size-10" />
              <PlayButton class="relative size-9 after:absolute after:-inset-1" />
              <button
                class="tap-y grid size-10 place-items-center rounded-full text-dim active:scale-90"
                onClick={(e) => (e.stopPropagation(), engine().next())}
                aria-label={tr('play.next')}
              >
                <SkipForward class="size-[18px]" fill="currentColor" />
              </button>
            </div>
            <div class="absolute inset-x-2 bottom-0 h-0.5 overflow-hidden rounded-full bg-white/10">
              {/* 폭 대신 transform: 0.25초마다 바뀌어도 다시 배치하지 않는다 */}
              <div class="size-full origin-left bg-fg/80" style={{ transform: `scaleX(${pct() / 100})` }} />
            </div>
          </div>
        </Motion.div>
      )}
    </Show>
  )
}

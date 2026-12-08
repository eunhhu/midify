/** 크게 보기: 흐린 앨범 아트 배경 + 큰 아트 + 컨트롤 + 가사/다음 곡 */
import ChevronDown from 'lucide-solid/icons/chevron-down'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import { createEffect, createSignal, Match, on, onCleanup, Show, Switch } from 'solid-js'
import { Artwork, BlurredArt, warmArt, warmBlurredArt } from '../components/Artwork.tsx'
import { Crossfade } from '../components/Crossfade.tsx'
import { Lyrics } from '../components/Lyrics.tsx'
import { openMenu } from '../components/Menu.tsx'
import { Scrubber, Subline, Transport } from '../components/PlayerBar.tsx'
import { QueueView } from '../components/QueueView.tsx'
import { LikeButton, trackMenu } from '../components/TrackRow.tsx'
import { swipe } from '../lib/gestures.ts'
import { DUR, play } from '../lib/motion.ts'
import { closeNow, grabSheet, nowMounted, setNowLayer } from '../lib/nowSheet.ts'
import { nextItem } from '../lib/queue.ts'
import { engine, player } from '../player/store.ts'

/**
 * 크게 보기 시트. 경로(/now)가 아니라 여기서 #main 밖에 그린다: 미니 플레이어에서 손가락을 따라 자라 오르고, 끌어 내리면
 * 다시 미니 플레이어로 줄어든다 (lib/nowSheet.ts). 처음엔 투명하게 그리고, 움직임이 첫 모습을 정한다
 */
export function NowLayer() {
  createEffect(() => warmBlurredArt(player.item?.artworkUrl))
  return (
    <Show when={nowMounted()}>
      <Sheet />
    </Show>
  )
}

function Sheet() {
  onCleanup(() => setNowLayer(null))
  // 다음 곡 아트(큰 것·흐린 배경)를 미리: 곡이 바뀌는 순간 이미 풀려 있어 바로 겹쳐 바뀐다. 시트가 열려 있을 때만
  createEffect(() => {
    const next = nextItem()?.artworkUrl
    warmArt([next], 1000)
    warmBlurredArt(next)
  })
  return (
    <div
      ref={(el) => {
        setNowLayer(el)
        grabSheet(el)
      }}
      class="inset-app z-40"
      style={{ opacity: 0 }}
    >
      <NowPage />
    </div>
  )
}

/**
 * 휴대폰에서 고른 쪽(아트·가사·재생 목록): 시트를 내렸다 다시 올려도 그대로 (시트는 닫힐 때 통째로 내려서 밖에 둔다).
 * 가사·재생 목록이면 아트가 숨어 있어 여닫을 때 아트가 날지 않고 시트만 움직인다 (lib/nowSheet.ts boxOf)
 */
const [tab, setTab] = createSignal<'art' | 'lyrics' | 'queue'>('art')

function NowPage() {
  // 닫기 = 크게 보기를 열기 전 화면으로 (lib/nav.ts). 시트가 미니 플레이어로 줄어들며
  const close = closeNow
  // 휴대폰: 아트 ↔ 가사·다음 곡을 바꾸면 새로 보이는 쪽이 살짝 또렷해지게
  let art: HTMLDivElement | undefined
  let side: HTMLDivElement | undefined
  createEffect(on(tab, (t) => play(t === 'art' ? art : side, { opacity: [0, 1] }, { duration: DUR.fast }), { defer: true }))

  const tabBtn = (t: 'art' | 'lyrics' | 'queue', label: string) => (
    <button
      class={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${tab() === t ? 'bg-white/15 text-fg' : 'text-dim hover:text-fg'}`}
      onClick={() => setTab(tab() === t ? 'art' : t)}
      aria-pressed={tab() === t}
    >
      {label}
    </button>
  )

  return (
    // 여닫는 움직임·끌기(transform)는 감싸는 상자(Sheet)가 쥔다
    <div class="pt-safe absolute inset-0 flex flex-col overflow-hidden bg-bg" data-testid="now-page">
      {/* 배경: 흐린 아트 (작게 한 번 흐려 둔 그림을 늘린다. 움직이는 동안 다시 흐리지 않게) */}
      <BlurredArt url={player.item?.artworkUrl} class="absolute inset-0 size-full scale-125 object-cover opacity-45" />
      <div class="absolute inset-0 bg-gradient-to-b from-black/30 via-black/50 to-black/85" />

      <div class="relative flex items-center justify-between px-4 py-3 md:px-8">
        <button class="grid size-10 place-items-center rounded-full text-fg/80 hover:bg-white/10" onClick={close} aria-label="닫기">
          <ChevronDown class="size-6" />
        </button>
        <div class="text-center text-xs font-semibold tracking-wide text-fg/70">지금 재생 중</div>
        <button
          class="grid size-10 place-items-center rounded-full text-fg/80 hover:bg-white/10 disabled:opacity-30"
          disabled={!player.item}
          onClick={(e) => player.item && openMenu(e.currentTarget, trackMenu(player.item), player.item.title)}
          aria-label="더 보기"
        >
          <Ellipsis class="size-5" />
        </button>
      </div>

      <Show
        when={player.item}
        fallback={<div class="relative grid flex-1 place-items-center text-dim">재생 중인 곡이 없어요</div>}
      >
        {(item) => (
          <div class="relative mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-6 px-6 pb-[max(env(safe-area-inset-bottom),24px)] md:flex-row md:items-center md:gap-14 md:px-12">
            {/* 왼쪽(모바일: 위) — 아트 + 컨트롤 */}
            <div class="flex min-h-0 flex-1 flex-col justify-end gap-6 md:max-w-[460px] md:justify-center">
              {/* 아트를 옆으로 밀면 다음/이전 곡. 여닫을 때 아트가 미니 플레이어와 이 자리 사이를 난다 (data-now-art) */}
              <div
                data-now-art
                class={`min-h-0 flex-1 items-center justify-center md:flex md:flex-none ${tab() === 'art' ? 'flex' : 'hidden'}`}
                ref={(el) => {
                  art = el
                  swipe(el, { left: () => engine().next(), right: () => engine().prev() }, el)
                }}
              >
                <Artwork url={item().artworkUrl} size={1000} fade class="aspect-square max-h-full w-full max-w-[min(88vw,460px)] shadow-2xl shadow-black/60" rounded="rounded-2xl" />
              </div>
              <div ref={side} class={`min-h-0 flex-1 overflow-hidden md:hidden ${tab() === 'art' ? 'hidden' : 'block'}`}>
                <Switch>
                  <Match when={tab() === 'lyrics'}>
                    <Lyrics class="h-full" />
                  </Match>
                  <Match when={tab() === 'queue'}>
                    <div class="thin-scrollbar h-full overflow-y-auto">
                      <QueueView compact />
                    </div>
                  </Match>
                </Switch>
              </div>

              <div class="flex items-center gap-3">
                <Crossfade key={item().trackId} class="min-w-0 flex-1">
                  <div class="truncate text-2xl font-bold tracking-tight" data-testid="now-title">{item().title}</div>
                  <Subline class="text-base" link />
                </Crossfade>
                <LikeButton itunesId={item().itunesId} class="size-10" size="size-6" />
              </div>
              <Scrubber big class="flex-wrap" />
              <Transport big />
              <div class="flex justify-center gap-2 md:hidden">
                {tabBtn('lyrics', '가사')}
                {tabBtn('queue', '재생 목록')}
              </div>
              <Show when={player.error}>
                <p class="text-center text-sm text-danger" role="alert">
                  {player.error}
                </p>
              </Show>
            </div>

            {/* 오른쪽(데스크톱) — 가사 */}
            <div class="hidden min-h-0 flex-1 self-stretch md:block">
              <Lyrics big class="h-full [mask-image:linear-gradient(to_bottom,transparent,black_15%,black_85%,transparent)]" />
            </div>
          </div>
        )}
      </Show>
    </div>
  )
}

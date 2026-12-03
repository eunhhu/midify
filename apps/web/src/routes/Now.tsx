/** 크게 보기: 흐린 앨범 아트 배경 + 큰 아트 + 컨트롤 + 가사/다음 곡 */
import ChevronDown from 'lucide-solid/icons/chevron-down'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import { createSignal, Match, onMount, Show, Switch } from 'solid-js'
import { Artwork } from '../components/Artwork.tsx'
import { Lyrics } from '../components/Lyrics.tsx'
import { openMenu } from '../components/Menu.tsx'
import { Scrubber, Subline, Transport } from '../components/PlayerBar.tsx'
import { QueueView } from '../components/QueueView.tsx'
import { LikeButton, trackMenu } from '../components/TrackRow.tsx'
import { swipe, swipeDownToClose } from '../lib/gestures.ts'
import { goUp } from '../lib/nav.ts'
import { engine, player } from '../player/store.ts'

export function NowPage() {
  const [tab, setTab] = createSignal<'art' | 'lyrics' | 'queue'>('art')
  // 닫기 = 크게 보기를 열기 전 화면으로 (lib/nav.ts)
  const close = goUp
  const big = () => player.item?.artworkUrl?.replace(/\/\d+x\d+bb\.jpg$/, '/1000x1000bb.jpg')
  let sheet!: HTMLDivElement
  onMount(() => swipeDownToClose(sheet, close))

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
    <div ref={sheet} class="pt-safe inset-app z-40 flex animate-fade-in flex-col overflow-hidden bg-bg" data-testid="now-page">
      {/* 배경: 흐린 아트 */}
      <Show when={big()}>
        <img src={big()} alt="" class="absolute inset-0 size-full scale-125 object-cover opacity-45 blur-3xl saturate-150" />
      </Show>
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
              {/* 아트를 옆으로 밀면 다음/이전 곡 */}
              <div
                class={`min-h-0 flex-1 items-center justify-center md:flex md:flex-none ${tab() === 'art' ? 'flex' : 'hidden'}`}
                ref={(el) => swipe(el, { left: () => engine().next(), right: () => engine().prev() }, el)}
              >
                <Artwork url={item().artworkUrl} size={1000} class="aspect-square max-h-full w-full max-w-[min(88vw,460px)] shadow-2xl shadow-black/60" rounded="rounded-2xl" />
              </div>
              <div class={`min-h-0 flex-1 overflow-hidden md:hidden ${tab() === 'art' ? 'hidden' : 'block'}`}>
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
                <div class="min-w-0 flex-1">
                  <div class="truncate text-2xl font-bold tracking-tight" data-testid="now-title">{item().title}</div>
                  <Subline class="text-base" />
                </div>
                <LikeButton itunesId={item().itunesId} class="size-10" size="size-6" />
              </div>
              <Scrubber big class="flex-wrap" />
              <Transport big />
              <div class="flex justify-center gap-2 md:hidden">
                {tabBtn('lyrics', '가사')}
                {tabBtn('queue', '다음 곡')}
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

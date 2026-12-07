/**
 * 오프라인 듣기 화면 조각: 끊김 표시, 목록 머리의 '오프라인 저장' 버튼, 보관함의 '이 기기에 저장한 곡', 설정의 저장 공간.
 * 저장·받기는 lib/offline
 */
import CircleArrowDown from 'lucide-solid/icons/circle-arrow-down'
import CircleCheck from 'lucide-solid/icons/circle-check'
import CloudOff from 'lucide-solid/icons/cloud-off'
import LoaderCircle from 'lucide-solid/icons/loader-circle'
import Play from 'lucide-solid/icons/play'
import Shuffle from 'lucide-solid/icons/shuffle'
import { createResource, createSignal, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { fmtTotal } from '../lib/format.ts'
import { offline, onNetChange } from '../lib/net.ts'
import { confirmClearAll, savedCount } from '../lib/offline/actions.ts'
import { pendingPlays } from '../lib/offline/plays.ts'
import { offlineData, savedBytes, savedTracks, type TrackLite } from '../lib/offline/store.ts'
import { syncing } from '../lib/offline/sync.ts'
import { playTracks } from '../lib/queue.ts'
import { toast } from '../lib/ui.ts'
import { TrackList } from './TrackRow.tsx'

export const fmtBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}GB` : `${Math.max(0, Math.round(n / 1e6))}MB`)

/** 끊긴 동안 화면 위쪽 가운데에 작은 알약 + 끊기고 붙을 때 알림. 앱 전체에 한 번 붙인다 */
export function mountOfflinePill() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  render(
    () => (
      <Show when={offline()}>
        <div
          class="pointer-events-none fixed top-[calc(var(--safe-top)+6px)] left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/70 px-3 py-1 text-xs font-medium text-dim shadow-lg ring-1 ring-white/10 backdrop-blur"
          data-testid="offline-pill"
        >
          <CloudOff class="size-3.5" /> 오프라인 · 저장한 곡만
        </div>
      </Show>
    ),
    host,
  )
  let first = true
  onNetChange((off) => {
    if (first && !off) return
    first = false
    toast(off ? '오프라인이에요. 이 기기에 저장한 곡만 들을 수 있어요' : '다시 연결됐어요')
  })
}

/** 목록 머리의 '오프라인 저장' 켜기/끄기 버튼 (좋아요한 곡 · 플레이리스트) */
export function SaveToggle(p: { on: boolean; items: { itunesId: number }[]; onChange: (on: boolean) => void }) {
  const done = () => savedCount(p.items)
  const total = () => p.items.length
  const label = () => (!p.on ? '오프라인 저장' : done() >= total() ? '저장됨' : `저장 중 ${done()}/${total()}`)
  return (
    <button
      class={`flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm font-medium transition-colors ${p.on ? 'bg-accent/15 text-accent' : 'text-dim hover:bg-white/10 hover:text-fg'}`}
      onClick={() => p.onChange(!p.on)}
      aria-pressed={p.on}
      title={p.on ? '이 기기 저장 끄기' : '인터넷 없이 들을 수 있게 이 기기에 저장'}
      data-testid="save-toggle"
    >
      <Show when={p.on && done() < total() && syncing()} fallback={p.on && done() >= total() ? <CircleCheck class="size-[18px]" /> : <CircleArrowDown class="size-[18px]" />}>
        <LoaderCircle class="size-[18px] animate-spin" />
      </Show>
      <span class="hidden sm:inline">{label()}</span>
    </button>
  )
}

/** 보관함 아래: 이 기기에 저장한 곡 (오프라인이면 여기서 바로 듣는다) */
export function SavedSection(p: { class?: string }) {
  const [all, setAll] = createSignal(false)
  const list = () => savedTracks()
  const shown = () => (all() ? list() : list().slice(0, 10))
  const keys = () => list().map((t) => t.itunesId)
  const total = () => list().reduce((s, t) => s + (t.durationMs ?? 0) / 1000, 0)
  return (
    <Show when={list().length}>
      <section class={p.class} data-testid="saved-section">
        <div class="flex items-end justify-between gap-3 px-2">
          <div>
            <h2 class="text-lg font-bold tracking-tight">이 기기에 저장한 곡</h2>
            <p class="text-[13px] text-dim">
              {list().length}곡 · {fmtTotal(total())} · {fmtBytes(savedBytes())}
              <Show when={syncing()}> · 받는 중</Show>
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <button class="grid size-10 place-items-center rounded-full bg-white/[0.08] hover:bg-white/[0.14]" onClick={() => void playTracks(keys())} aria-label="저장한 곡 재생">
              <Play class="size-4 translate-x-px" fill="currentColor" />
            </button>
            <button class="grid size-10 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg" onClick={() => void playTracks(keys(), undefined, { shuffle: true })} aria-label="저장한 곡 셔플 재생">
              <Shuffle class="size-4" />
            </button>
          </div>
        </div>
        <TrackList tracks={shown() as TrackLite[]} onPlay={(i) => void playTracks(keys(), i)} class="mt-2 flex flex-col" />
        <Show when={list().length > 10}>
          <button class="mt-1 px-4 py-2 text-sm text-dim hover:text-fg" onClick={() => setAll(!all())}>
            {all() ? '접기' : `모두 보기 (${list().length}곡)`}
          </button>
        </Show>
      </section>
    </Show>
  )
}

/** 설정: 오프라인 저장 공간 */
export function OfflineSettings() {
  const [estimate] = createResource(async () => (await navigator.storage?.estimate?.()) ?? null)
  const failed = () => Object.keys(offlineData.failed).length
  return (
    <div class="flex flex-col gap-3" data-testid="offline-settings">
      <div class="flex items-center justify-between gap-4">
        <div>
          <div class="font-medium">이 기기에 저장한 곡</div>
          <div class="text-sm text-dim">
            {savedTracks().length}곡 · {fmtBytes(savedBytes())}
            <Show when={syncing()}> · 받는 중</Show>
            <Show when={failed()}> · 받지 못한 곡 {failed()}</Show>
          </div>
          <Show when={estimate()}>
            {(e) => (
              <div class="mt-0.5 text-xs text-faint">
                이 앱이 쓰는 공간 {fmtBytes(e().usage ?? 0)} / 쓸 수 있는 공간 {fmtBytes(e().quota ?? 0)}
              </div>
            )}
          </Show>
        </div>
        <Show when={savedTracks().length || offlineData.likes || offlineData.playlists.length || offlineData.singles.length}>
          <button class="shrink-0 rounded-full bg-white/[0.07] px-3 py-1.5 text-sm text-danger hover:bg-white/[0.12]" onClick={() => void confirmClearAll()}>
            모두 지우기
          </button>
        </Show>
      </div>
      <p class="text-xs leading-relaxed text-faint">
        좋아요한 곡·플레이리스트 머리의 <CircleArrowDown class="inline size-3.5 align-[-2px]" /> 버튼이나 곡 메뉴의 '오프라인 저장'으로 저장해요. 인터넷이 끊기면
        저장한 곡만으로 이어서 듣고, 들은 기록은 다시 연결될 때 올라가요.
        <Show when={pendingPlays()}> 아직 못 보낸 기록 {pendingPlays()}개.</Show>
      </p>
    </div>
  )
}

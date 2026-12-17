/**
 * Windows·Linux 앱(windows/, Tauri) 안에서 열렸을 때만 쓰는 다리.
 * - 지금 곡·재생 상태·큐를 앱에 알린다 → 트레이 미니 플레이어, 트레이 글자, (켜 두면) Windows 미디어 컨트롤
 * - 앱(미니 플레이어·트레이·미디어 키)이 보내는 조작을 받는다: window.__midifyDesktop.run(명령, 인자)
 * - 앱의 업데이트 상태를 설정 화면에 보여 준다
 * 브라우저·맥·폰에선 아무것도 하지 않는다. 앱이 예전 판이라 명령이 없어도 조용히 넘어간다 (웹과 앱은 따로 배포된다).
 */
import { createEffect, createRoot, createSignal, untrack } from 'solid-js'
import { player, engine } from '../player/store.ts'
import { isLiked, me, setRepeat, toggleLike } from './library.ts'
import { currentIndex, jumpTo, queue, retryTrack, setShuffle, shuffleOn } from './queue.ts'
import { muted, setVolume, volume } from './volume.ts'
import { lang } from './i18n.ts'

/** 앱이 페이지마다 먼저 넣어 두는 정보 (windows/src-tauri/src/shell.rs) */
export type DesktopInfo = { platform: 'windows' | 'linux'; version: string; build: number; server: string }
export const desktopInfo = (): DesktopInfo | null => (window as { __MIDIFY_DESKTOP__?: DesktopInfo }).__MIDIFY_DESKTOP__ ?? null

export type DesktopUpdate = {
  phase: 'disabled' | 'idle' | 'checking' | 'upToDate' | 'downloading' | 'ready' | 'manual' | 'installing' | 'failed'
  version?: string
  progress?: number
  message?: string
  current: { version: string; build: number }
  /** 화면 위 오버레이가 켜져 있는지 (이 값을 주는 앱 버전에서만 설정에 스위치가 보인다) */
  island?: boolean
}

type Internals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }
const internals = () => (window as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__

const [update, setUpdate] = createSignal<DesktopUpdate | null>(null)
/** 앱 업데이트 상태 (앱 안이 아니면 null) */
export const desktopUpdate = update

/** 설정 화면: 'check' 지금 확인 · 'install' 받아 둔 새 버전으로 다시 시작 · 'download' 브라우저로 설치 파일 받기 · 'island:on/off' 화면 위 오버레이 */
export function desktopApp(action: 'status' | 'check' | 'install' | 'download' | 'island:on' | 'island:off') {
  const ipc = internals()
  if (!ipc || !desktopInfo()) return
  ipc.invoke('desktop_app', { action }).then(
    (s) => setUpdate(s as DesktopUpdate),
    () => {},
  )
}

const REPEAT_NEXT = { off: 'all', all: 'one', one: 'off' } as const

function run(cmd: string, arg: unknown) {
  const e = engine()
  const num = typeof arg === 'number' && Number.isFinite(arg) ? arg : null
  switch (cmd) {
    case 'toggle':
      return e.toggle()
    case 'play':
      return e.play()
    case 'pause':
      return e.pause()
    case 'next':
      return e.next()
    case 'prev':
      return e.prev()
    case 'seek':
      if (num !== null) e.seekTrack(num)
      return
    case 'jump':
      if (num !== null) jumpTo(num)
      return
    case 'retry':
      if (num !== null) void retryTrack(num)
      return
    case 'like': {
      const it = player.item
      if (it) void toggleLike(it.itunesId)
      return
    }
    case 'volume':
      if (num !== null) setVolume(Math.min(1, Math.max(0, num)))
      return
    case 'shuffle':
      return void setShuffle(!shuffleOn())
    case 'repeat':
      return void setRepeat(REPEAT_NEXT[me()?.settings.repeat ?? 'off'])
  }
}

/** 미니 플레이어에 보낼 모양 (windows/ui/mini.js가 읽는다). 큐는 앞쪽 300곡까지 */
function snapshot() {
  const it = player.item
  const q = queue()
  return {
    ua: navigator.userAgent,
    /** 화면 언어: 앱이 트레이·미니 플레이어 글자를 같은 언어로 맞춘다 (예전 판은 무시한다) */
    lang: lang(),
    hidden: document.hidden,
    item: it
      ? {
          key: it.itunesId,
          trackId: it.trackId,
          title: it.title,
          artist: it.artist,
          album: it.album ?? '',
          artworkUrl: it.artworkUrl,
          youtube: it.source === 'youtube',
        }
      : null,
    paused: player.paused,
    buffering: player.buffering,
    waiting: player.waiting,
    error: player.error,
    position: untrack(() => player.position),
    duration: player.duration,
    liked: it ? isLiked(it.itunesId) : false,
    shuffle: shuffleOn(),
    repeat: me()?.settings.repeat ?? 'off',
    volume: volume(),
    muted: muted(),
    queue: {
      current: currentIndex(),
      items: (q?.items ?? []).slice(0, 300).map((i) => ({ index: i.index, trackId: i.trackId, title: i.title, artist: i.artist, status: i.status })),
    },
  }
}

let installed = false
export function installDesktopBridge() {
  const ipc = internals()
  if (installed || !ipc || !desktopInfo()) return
  installed = true
  Object.defineProperty(window, '__midifyDesktop', {
    value: Object.freeze({ run, onUpdate: (s: DesktopUpdate) => setUpdate(s) }),
  })

  let queued = false
  const send = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      ipc.invoke('desktop_state', { state: snapshot() }).catch(() => {})
    })
  }
  // 곡·재생 상태·큐·모드가 바뀌면 바로 (위치는 아래 1초 간격으로만)
  createRoot(() => createEffect(() => (snapshot(), send())))
  setInterval(() => {
    if (!player.paused) send()
  }, 1000)
  document.addEventListener('visibilitychange', send)
  desktopApp('status')
}

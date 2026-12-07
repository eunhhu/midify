import { createStore } from 'solid-js/store'
import { initialSnapshot, PlayerEngine, type EngineHooks, type EngineSnapshot } from './engine.ts'
import { AudioFx } from './fx.ts'

/** 플레이어 전역 상태: Solid store. 서버 데이터(검색·큐)는 TanStack Query 담당. */
export const [player, setPlayer] = createStore<EngineSnapshot>({ ...initialSnapshot })

/** 엔진이 서버에 알릴 일(재생 기록·이어 듣기 위치·자동 재생)은 lib/queue.ts가 꽂아 넣는다 */
let hooks: EngineHooks = {}
export const setEngineHooks = (h: EngineHooks) => {
  hooks = h
}

let instance: PlayerEngine | null = null
export const engine = () =>
  (instance ??= new PlayerEngine((patch) => setPlayer(patch), {
    trackChanged: (e) => hooks.trackChanged?.(e),
    progress: (e) => hooks.progress?.(e),
    queueEnd: () => hooks.queueEnd?.() ?? Promise.resolve(null),
    unload: (p) => hooks.unload?.(p),
  }))

/** 소리 처리 (평준화·EQ·크로스페이드·gapless): 엔진의 <audio>에 붙는다 */
let fxInstance: AudioFx | null = null
export const fx = () => (fxInstance ??= new AudioFx(engine()))

// 개발 중 HMR로 엔진이 다시 만들어질 때 이전 <audio>가 남아 같이 재생되지 않게
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    fxInstance?.dispose()
    fxInstance = null
    instance?.audio.pause()
    instance?.audio.remove()
    instance = null
  })
}

// 개발·E2E 점검용 핸들 (프로덕션 빌드에선 빠짐)
if (import.meta.env.DEV) Object.assign(window, { __midify: { engine, player, fx } })

// Windows 앱 안이면 트레이 미니 플레이어·미디어 키와 잇는다 (lib/desktop.ts). 브라우저에선 불러오지도 않는다
if ('__MIDIFY_DESKTOP__' in window) void import('../lib/desktop.ts').then((m) => m.installDesktopBridge())

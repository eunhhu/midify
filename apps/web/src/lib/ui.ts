/** 화면 어디서나 부르는 가벼운 UI: 토스트, 이름 입력 창, 확인 창, 오른쪽 패널 */
import { createSignal } from 'solid-js'
import { createStore, produce } from 'solid-js/store'

// ---------------------------------------------------------------- 토스트

export interface Toast {
  id: number
  text: string
  tone: 'info' | 'error'
  action?: { label: string; run: () => void }
}

export const [toasts, setToasts] = createStore<Toast[]>([])
let seq = 0

export function toast(text: string, opts: { tone?: Toast['tone']; action?: Toast['action']; ms?: number } = {}) {
  const id = ++seq
  setToasts(produce((l) => void l.push({ id, text, tone: opts.tone ?? 'info', action: opts.action })))
  setTimeout(() => dismissToast(id), opts.ms ?? (opts.tone === 'error' ? 4500 : 2600))
  return id
}

export const dismissToast = (id: number) => setToasts((l) => l.filter((t) => t.id !== id))

// ---------------------------------------------------------------- 되돌리기

/** 마지막으로 되돌릴 수 있는 동작 (⌘Z / Ctrl+Z, 알림의 '되돌리기') */
let lastUndo: { run: () => Promise<unknown> | void; until: number; toast: number } | null = null
const UNDO_MS = 6000

/** 빼기·비우기처럼 되돌릴 수 있는 동작을 알린다 */
export function undoable(text: string, undo: () => Promise<unknown> | void) {
  if (lastUndo) dismissToast(lastUndo.toast)
  const entry = { run: undo, until: Date.now() + UNDO_MS, toast: 0 }
  entry.toast = toast(text, { ms: UNDO_MS, action: { label: '되돌리기', run: () => void runUndo(entry) } })
  lastUndo = entry
}

async function runUndo(entry: NonNullable<typeof lastUndo>) {
  if (lastUndo !== entry) return
  lastUndo = null
  dismissToast(entry.toast)
  await entry.run()
  announce('되돌렸어요')
}

/** 키보드 되돌리기: 6초 안에 한 동작만 */
export function undoLast(): boolean {
  if (!lastUndo || lastUndo.until < Date.now()) return false
  void runUndo(lastUndo)
  return true
}

// ---------------------------------------------------------------- 화면 읽기 프로그램 안내

/** 화면이 바뀌거나(app.tsx) 순서를 옮겼을 때 읽어 줄 한 줄 */
export const [announcement, setAnnouncement] = createSignal('')
export function announce(text: string) {
  // 같은 문장을 두 번 알려도 다시 읽히게 한 번 비운다
  setAnnouncement('')
  queueMicrotask(() => setAnnouncement(text))
}

export const toastError = (e: unknown, prefix = '') =>
  toast(`${prefix}${e instanceof Error ? e.message : String(e)}`, { tone: 'error' })

// ---------------------------------------------------------------- 대화상자

export type Dialog =
  | { kind: 'prompt'; title: string; placeholder?: string; initial?: string; confirm: string; resolve: (v: string | null) => void }
  | { kind: 'confirm'; title: string; body?: string; confirm: string; danger?: boolean; resolve: (v: boolean) => void }

export const [dialog, setDialog] = createSignal<Dialog | null>(null)

export const askText = (o: { title: string; placeholder?: string; initial?: string; confirm?: string }) =>
  new Promise<string | null>((resolve) => setDialog({ kind: 'prompt', confirm: '확인', ...o, resolve }))

export const askConfirm = (o: { title: string; body?: string; confirm?: string; danger?: boolean }) =>
  new Promise<boolean>((resolve) => setDialog({ kind: 'confirm', confirm: '확인', ...o, resolve }))

// ---------------------------------------------------------------- 데스크톱 오른쪽 패널

export type Panel = 'queue' | 'lyrics' | null
const saved = (() => {
  try {
    return (localStorage.getItem('midify.panel') as Panel) ?? null
  } catch {
    return null
  }
})()
const [panel, setPanelRaw] = createSignal<Panel>(saved)
export { panel }
export function setPanel(p: Panel) {
  setPanelRaw(p)
  try {
    if (p) localStorage.setItem('midify.panel', p)
    else localStorage.removeItem('midify.panel')
  } catch {
    /* 저장 안 돼도 그만 */
  }
}
export const togglePanel = (p: Exclude<Panel, null>) => setPanel(panel() === p ? null : p)

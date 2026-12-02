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
  setTimeout(() => setToasts((l) => l.filter((t) => t.id !== id)), opts.ms ?? (opts.tone === 'error' ? 4500 : 2600))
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

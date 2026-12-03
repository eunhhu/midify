/** 토스트 · 대화상자: 앱 루트에 한 번 */
import { For, onCleanup, Show } from 'solid-js'
import { Portal } from 'solid-js/web'
import { Motion } from 'solid-motionone'
import { fx, PresenceList, Reveal } from '../lib/motion.ts'
import { dialog, setDialog, toasts } from '../lib/ui.ts'

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * 떠 있는 창(대화상자·도움말)의 키보드 규칙: 열리면 안으로 포커스, Tab은 안에서만 돌고, Esc로 닫고,
 * 닫히면 열기 전 자리로 포커스를 돌려준다. ref 콜백에서 부른다 (닫힐 때 onCleanup).
 */
export function useModal(el: HTMLElement, onClose: () => void, initial?: () => HTMLElement | null | undefined) {
  const before = document.activeElement as HTMLElement | null
  const items = () => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)]
  if (!el.hasAttribute('tabindex')) el.tabIndex = -1
  queueMicrotask(() => {
    const first = initial?.() ?? items()[0] ?? el
    first.focus()
    if (first instanceof HTMLInputElement) first.select()
  })
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      return onClose()
    }
    if (e.key !== 'Tab') return
    const f = items()
    if (!f.length) return e.preventDefault()
    const i = f.indexOf(document.activeElement as HTMLElement)
    if (e.shiftKey && i <= 0) (e.preventDefault(), f.at(-1)!.focus())
    else if (!e.shiftKey && i === f.length - 1) (e.preventDefault(), f[0]!.focus())
  }
  el.addEventListener('keydown', onKey)
  onCleanup(() => {
    el.removeEventListener('keydown', onKey)
    if (before?.isConnected) before.focus({ preventScroll: true })
  })
}

export function Toaster() {
  // 읽어 주는 영역은 처음부터 있어야 화면 읽기 프로그램이 새 토스트를 읽는다 (오류는 바로 끼어들어 읽게 alert)
  return (
    <Portal>
      <div
        class="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+132px)] z-[70] flex flex-col items-center gap-2 px-4 md:bottom-28"
        role="status"
        aria-live="polite"
      >
        <PresenceList>
          <For each={toasts}>
            {(t) => (
              <div
                class={`pointer-events-auto flex max-w-md items-center gap-3 rounded-full px-4 py-2.5 text-sm font-medium shadow-xl shadow-black/40 ${t.tone === 'error' ? 'bg-red-500 text-white' : 'bg-fg text-bg'}`}
                role={t.tone === 'error' ? 'alert' : undefined}
              >
                <span class="min-w-0 truncate">{t.text}</span>
                <Show when={t.action}>
                  <button class="shrink-0 font-semibold underline" onClick={() => t.action!.run()}>
                    {t.action!.label}
                  </button>
                </Show>
              </div>
            )}
          </For>
        </PresenceList>
      </div>
    </Portal>
  )
}

export function DialogHost() {
  let input: HTMLInputElement | undefined
  let cancel: HTMLButtonElement | undefined
  let ok: HTMLButtonElement | undefined
  const close = (v: string | boolean | null) => {
    const d = dialog()
    setDialog(null)
    if (d?.kind === 'prompt') d.resolve(typeof v === 'string' ? v : null)
    else if (d?.kind === 'confirm') d.resolve(v === true)
  }
  return (
    <Portal>
      <Reveal when={dialog()} fx={fx.fade}>
        {(d) => (
          <div class="inset-app z-[80] grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => close(null)}>
            <Motion.form
              {...fx.rise}
              ref={(el) =>
                // 지우기처럼 위험한 확인은 '취소'에 먼저 포커스 (엔터 한 번에 지워지지 않게)
                useModal(el, () => close(null), () => (d().kind === 'prompt' ? input : (d() as { danger?: boolean }).danger ? cancel : ok))
              }
              role="dialog"
              aria-modal="true"
              aria-labelledby="dialog-title"
              aria-describedby={d().kind === 'confirm' && (d() as { body?: string }).body ? 'dialog-body' : undefined}
              class="w-full max-w-sm rounded-2xl border border-line bg-panel p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => {
                e.preventDefault()
                close(d().kind === 'prompt' ? (input?.value ?? '') : true)
              }}
            >
              <h2 id="dialog-title" class="text-lg font-semibold">
                {d().title}
              </h2>
              <Show when={d().kind === 'confirm' && (d() as { body?: string }).body}>
                <p id="dialog-body" class="mt-2 text-sm text-dim">
                  {(d() as { body?: string }).body}
                </p>
              </Show>
              <Show when={d().kind === 'prompt'}>
                <input
                  ref={input}
                  class="mt-4 w-full rounded-lg border border-line bg-raise px-3 py-2.5 text-[15px] outline-none placeholder:text-faint focus:border-accent"
                  placeholder={(d() as { placeholder?: string }).placeholder}
                  value={(d() as { initial?: string }).initial ?? ''}
                  maxLength={80}
                  aria-labelledby="dialog-title"
                />
              </Show>
              <div class="mt-5 flex justify-end gap-2">
                <button ref={cancel} type="button" class="rounded-full px-4 py-2 text-sm text-dim hover:text-fg" onClick={() => close(null)}>
                  취소
                </button>
                <button
                  ref={ok}
                  type="submit"
                  class={`rounded-full px-5 py-2 text-sm font-semibold ${(d() as { danger?: boolean }).danger ? 'bg-red-500 text-white' : 'bg-fg text-bg'}`}
                >
                  {d().confirm}
                </button>
              </div>
            </Motion.form>
          </div>
        )}
      </Reveal>
    </Portal>
  )
}

/** 토스트 · 대화상자: 앱 루트에 한 번 */
import { For, onCleanup, Show } from 'solid-js'
import { Portal } from 'solid-js/web'
import { Motion } from 'solid-motionone'
import { fx, PresenceList, Reveal } from '../lib/motion.ts'
import { dialog, setDialog, type Toast, toasts } from '../lib/ui.ts'
import { tr } from '../lib/i18n.ts'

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

/**
 * 토스트. 휴대폰은 미니 플레이어·탭 바 위, 데스크톱은 하단 플레이어 위에 뜬다.
 * 메뉴 시트가 열려도 자리를 옮기지 않고 그 위에 겹친다: 떠 있던 알림이 시트 때문에 화면 위로 튀어 오르지 않게.
 * low: 휴대폰의 크게 보기(미니 플레이어·탭 바가 없다) → 재생 버튼을 가리지 않게 맨 아래로
 */
export function Toaster(p: { low?: boolean }) {
  const of = (tone: Toast['tone']) => toasts.filter((t) => t.tone === tone)
  return (
    <Portal>
      {/* 읽어 주는 자리는 보이는 토스트와 따로, 처음부터 둔다 (나중에 생기면 화면 읽기 프로그램이 첫 알림을 놓친다).
          오류는 하던 말을 끊고(alert), 나머지는 기다렸다가(status) 읽는다 */}
      <div class="sr-only" role="status" data-testid="toast-status">
        <For each={of('info')}>{(t) => <p>{t.text}</p>}</For>
      </div>
      <div class="sr-only" role="alert" data-testid="toast-alert">
        <For each={of('error')}>{(t) => <p>{t.text}</p>}</For>
      </div>
      <div
        class={`pointer-events-none fixed inset-x-0 z-[70] flex flex-col items-center gap-2 px-4 transition-[bottom] duration-300 md:bottom-28 ${p.low ? 'bottom-[calc(env(safe-area-inset-bottom)+16px)]' : 'bottom-[calc(env(safe-area-inset-bottom)+132px)]'}`}
        data-testid="toasts"
      >
        <PresenceList>
          <For each={toasts}>
            {(t) => (
              // 누를 게 있는 토스트(되돌리기)만 터치를 받는다: 나머지는 밑의 화면이 그대로 눌린다
              <div
                class={`flex max-w-md items-center gap-3 rounded-[22px] px-4 py-2.5 text-sm font-medium shadow-xl shadow-black/40 ${t.action ? 'pointer-events-auto' : ''} ${t.tone === 'error' ? 'bg-red-500 text-white' : 'bg-fg text-bg'}`}
              >
                <span class="line-clamp-2 min-w-0 break-words break-keep">{t.text}</span>
                <Show when={t.action}>
                  <button class="relative shrink-0 font-semibold underline after:absolute after:-inset-3" onClick={() => t.action!.run()}>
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
                  {tr('common.cancel')}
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

/**
 * 팝오버 메뉴. 데스크톱은 버튼 옆에 뜨고, 좁은 화면은 아래에서 올라오는 시트.
 * Portal로 body에 붙여서 스크롤 컨테이너·overflow에 잘리지 않는다.
 */
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import { createComputed, createEffect, createMemo, createSignal, For, type JSX, on, onMount, Show } from 'solid-js'
import { Portal } from 'solid-js/web'
import { swipeDownToClose } from '../lib/gestures.ts'
import { fx, Reveal } from '../lib/motion.ts'
import { tr } from '../lib/i18n.ts'

export interface MenuItem {
  label: string
  icon?: (p: { class?: string }) => JSX.Element
  run?: () => void
  /** 하위 메뉴 (예: 플레이리스트에 추가 → 목록) */
  items?: () => MenuItem[]
  danger?: boolean
  hint?: string
}

const [open, setOpen] = createSignal<{ items: MenuItem[]; rect: DOMRect; title?: string; anchor: HTMLElement } | null>(null)

export function openMenu(anchor: HTMLElement, items: MenuItem[], title?: string) {
  // 키보드로 연 메뉴는 닫히면 연 자리로 포커스를 돌려준다
  const back = (document.activeElement as HTMLElement | null) ?? anchor
  setOpen({ items, rect: anchor.getBoundingClientRect(), title, anchor: back })
}

export function MenuHost() {
  const [stack, setStack] = createSignal<MenuItem[][]>([])
  // 닫히며 빠져나가는 동안에도 마지막 메뉴를 그린다 (항목·자리·제목이 비지 않게). 하위 메뉴는 새로 열 때 비운다
  const shown = createMemo<ReturnType<typeof open>>((prev) => open() ?? prev, null)
  createComputed(on(open, (o) => o && setStack([])))
  let box: HTMLDivElement | undefined
  const close = (restore = true) => {
    const anchor = open()?.anchor
    setOpen(null)
    if (restore && anchor?.isConnected) anchor.focus({ preventScroll: true })
  }
  const items = () => stack().at(-1) ?? shown()?.items ?? []
  const narrow = () => window.innerWidth < 640

  const entries = () => [...(box?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
  const focusAt = (i: number) => {
    const l = entries()
    l[(i + l.length) % l.length]?.focus()
  }
  // 열리거나 하위 메뉴로 들어가면 첫 항목에 포커스
  createEffect(on([open, stack], () => open() && queueMicrotask(() => focusAt(0))))

  /** 메뉴 키보드: ↑↓ Home End로 고르고, → 엔터로 들어가고, ← 로 나오고, Esc·Tab으로 닫는다 */
  const onMenuKey = (e: KeyboardEvent) => {
    const l = entries()
    const i = l.indexOf(document.activeElement as HTMLElement)
    const go = (n: number) => (e.preventDefault(), e.stopPropagation(), focusAt(n))
    switch (e.key) {
      case 'ArrowDown':
        return go(i + 1)
      case 'ArrowUp':
        return go(i - 1)
      case 'Home':
        return go(0)
      case 'End':
        return go(l.length - 1)
      case 'ArrowLeft':
        if (stack().length) return (e.preventDefault(), setStack((s) => s.slice(0, -1)))
        return
      case 'ArrowRight': {
        const it = items()[i - (stack().length ? 1 : 0)]
        if (it?.items) return (e.preventDefault(), choose(it))
        return
      }
      case 'Escape':
        e.preventDefault()
        e.stopPropagation()
        return close()
      case 'Tab':
        e.preventDefault()
        return close()
    }
  }
  onMount(() => window.addEventListener('resize', () => close(false)))

  const pos = () => {
    const o = shown()
    if (!o) return {}
    const w = 240
    const h = Math.min(items().length * 42 + 16, 420)
    const left = Math.min(Math.max(8, o.rect.right - w), window.innerWidth - w - 8)
    const below = o.rect.bottom + 6
    const up = below + h > window.innerHeight - 8
    const top = up ? Math.max(8, o.rect.top - h - 6) : below
    // 버튼 쪽 모서리에서 커지며 나온다
    return { left: `${left}px`, top: `${top}px`, width: `${w}px`, 'transform-origin': up ? 'bottom right' : 'top right' }
  }

  const choose = (it: MenuItem) => {
    if (it.items) return setStack((s) => [...s, it.items!()])
    close()
    it.run?.()
  }

  return (
    <Portal>
      <Reveal when={open()} fx={fx.fade}>
        <div
          class={`inset-app z-[60] ${narrow() ? 'bg-black/50' : ''}`}
          onClick={() => close()}
          onContextMenu={(e) => {
            e.preventDefault()
            // 안드로이드는 손가락으로 조금 길게 눌러도 이 이벤트가 온다: 항목을 길게 눌렀다고 시트가 닫히지 않게 (우클릭은 닫는다)
            if (box?.contains(e.target) && (e as MouseEvent as PointerEvent).pointerType !== 'mouse') return
            close()
          }}
        >
          {/* 들고 나는 움직임은 감싸는 요소가(Reveal), 끌어 닫기(transform)는 안쪽 상자가 쥔다 */}
          <Reveal when={open()} fx={narrow() ? fx.sheet : fx.pop}>
            <div class={narrow() ? 'absolute inset-x-0 bottom-0' : 'absolute'} style={narrow() ? {} : pos()}>
              <div
                class={
                  narrow()
                    ? // 아래로 배경을 늘려 둔다: 올라오며 살짝 넘칠 때·위로 끌 때 시트 밑에 틈이 보이지 않게
                      'relative rounded-t-2xl border-t border-line bg-panel px-2 pt-2 pb-[max(env(safe-area-inset-bottom),12px)] after:absolute after:inset-x-0 after:top-full after:h-40 after:bg-panel'
                    : 'rounded-xl border border-line bg-raise/95 p-1.5 shadow-2xl shadow-black/60 backdrop-blur-xl'
                }
                onClick={(e) => e.stopPropagation()}
                onKeyDown={onMenuKey}
                ref={(el) => {
                  box = el
                  // 시트는 손잡이처럼 아래로 끌어 닫는다
                  if (narrow()) swipeDownToClose(el, () => close(false))
                }}
                role="menu"
                aria-label={shown()?.title ?? tr('common.menu')}
              >
                <Show when={narrow()}>
                  <div class="mx-auto mb-2 h-1 w-10 rounded-full bg-line" />
                  <Show when={shown()?.title && stack().length === 0}>
                    <div class="truncate px-3 pb-2 text-sm font-semibold">{shown()!.title}</div>
                  </Show>
                </Show>
                <Show when={stack().length > 0}>
                  <button
                    role="menuitem"
                    tabIndex={-1}
                    class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-dim outline-none hover:bg-white/5 focus-visible:bg-white/[0.07]"
                    onClick={() => setStack((s) => s.slice(0, -1))}
                  >
                    <ChevronLeft class="size-4" /> {tr('nav.back')}
                  </button>
                </Show>
                <div class={`thin-scrollbar overflow-y-auto ${narrow() ? 'max-h-[60vh] pb-3' : 'max-h-[400px]'}`}>
                  <For each={items()}>
                    {(it) => (
                      <button
                        role="menuitem"
                        tabIndex={-1}
                        aria-haspopup={it.items ? 'menu' : undefined}
                        class={`flex w-full items-center gap-3 rounded-lg px-3 text-left text-sm outline-none transition-colors hover:bg-white/[0.07] focus-visible:bg-white/[0.09] active:bg-white/10 ${narrow() ? 'py-3' : 'py-2'} ${it.danger ? 'text-danger' : ''}`}
                        onClick={() => choose(it)}
                      >
                        <Show when={it.icon}>{(Icon) => Icon()({ class: 'size-4 shrink-0 opacity-80' })}</Show>
                        <span class="min-w-0 flex-1 truncate">{it.label}</span>
                        <Show when={it.hint}>
                          <span class="text-xs text-faint">{it.hint}</span>
                        </Show>
                        <Show when={it.items}>
                          <ChevronLeft class="size-4 rotate-180 opacity-60" />
                        </Show>
                      </button>
                    )}
                  </For>
                </div>
              </div>
            </div>
          </Reveal>
        </div>
      </Reveal>
    </Portal>
  )
}

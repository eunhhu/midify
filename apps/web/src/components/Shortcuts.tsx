/** 단축키 도움말 (? 키). 목록은 lib/keys.ts의 SHORTCUTS 그대로 */
import X from 'lucide-solid/icons/x'
import { For } from 'solid-js'
import { Portal } from 'solid-js/web'
import { Motion } from 'solid-motionone'
import { fx, Reveal } from '../lib/motion.ts'
import { helpOpen, setHelpOpen, SHORTCUTS } from '../lib/keys.ts'
import { useModal } from './Overlays.tsx'

const GROUPS = ['재생', '이동', '화면'] as const

export function ShortcutHelp() {
  return (
    <Portal>
      <Reveal when={helpOpen()} fx={fx.fade}>
        <div class="inset-app z-[85] grid place-items-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => setHelpOpen(false)}>
          <Motion.section
            {...fx.rise}
            ref={(el) => useModal(el, () => setHelpOpen(false))}
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcut-title"
            class="thin-scrollbar max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-panel p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="mb-5 flex items-center justify-between">
              <h2 id="shortcut-title" class="text-lg font-semibold">
                키보드 단축키
              </h2>
              <button class="grid size-8 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg" onClick={() => setHelpOpen(false)} aria-label="닫기">
                <X class="size-4" />
              </button>
            </div>
            <div class="grid gap-x-10 gap-y-6 sm:grid-cols-2">
              <For each={GROUPS}>
                {(g) => (
                  <div class={g === '이동' ? 'sm:row-span-2' : ''}>
                    <h3 class="mb-2 text-xs font-semibold text-faint">{g}</h3>
                    <dl class="flex flex-col">
                      <For each={SHORTCUTS.filter((s) => s.group === g)}>
                        {(s) => (
                          <div class="flex items-center justify-between gap-4 border-b border-line/60 py-2 text-sm last:border-0">
                            <dt class="text-dim">{s.label}</dt>
                            <dd class="flex shrink-0 gap-1">
                              <For each={s.keys}>
                                {(k) => <kbd class="min-w-7 rounded-md border border-line bg-raise px-1.5 py-0.5 text-center font-sans text-xs text-fg">{k}</kbd>}
                              </For>
                            </dd>
                          </div>
                        )}
                      </For>
                    </dl>
                  </div>
                )}
              </For>
            </div>
            <p class="mt-5 text-xs text-faint">글을 쓰는 중에는 한 글자 단축키가 꺼져요. 설정에서 아예 끌 수도 있어요. Tab으로 곡을 고르고 Enter로 재생해요.</p>
          </Motion.section>
        </div>
      </Reveal>
    </Portal>
  )
}

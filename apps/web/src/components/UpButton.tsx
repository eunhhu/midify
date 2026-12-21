/** 모바일 머리의 ‹ 버튼: 상위 화면으로 (lib/nav.ts). 탭 바에 있는 화면과 크게 보기에선 숨긴다 */
import { useRouterState } from '@tanstack/solid-router'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import { Show } from 'solid-js'
import { goUp, parentOf, titleOf } from '../lib/nav.ts'
import { tr } from '../lib/i18n.ts'

const TAB_ROOTS = ['/', '/search', '/trending', '/library', '/settings', '/now']

export function UpButton(p: { class?: string }) {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const parent = () => parentOf(path())
  // 부모 화면 이름 ('‹ 검색', '‹ 보관함', '‹ 아티스트'). 크게 보기처럼 연 화면으로 가는 건 '뒤로'
  const name = () => {
    const to = parent()
    return to && to !== 'back' ? titleOf(to) : null
  }
  return (
    <Show when={!TAB_ROOTS.includes(path()) && parent()}>
      <button
        class={`flex h-9 items-center gap-0.5 rounded-full pr-3 pl-1 text-[15px] font-medium text-accent active:opacity-60 md:hidden ${p.class ?? ''}`}
        onClick={goUp}
        aria-label={name() ? tr('nav.backTo', name()!) : tr('nav.backAria')}
        data-testid="up-button"
      >
        <ChevronLeft class="size-6" />
        {name() ?? tr('nav.back')}
      </button>
    </Show>
  )
}

/** 모바일 머리의 ‹ 버튼: 상위 화면으로 (lib/nav.ts). 탭 바에 있는 화면과 크게 보기에선 숨긴다 */
import { useRouterState } from '@tanstack/solid-router'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import { Show } from 'solid-js'
import { goUp, parentOf } from '../lib/nav.ts'

const TAB_ROOTS = ['/', '/search', '/trending', '/library', '/now']
// 모두 받침으로 끝나 '으로'가 붙는다 (화면 읽기용 이름: '홈으로 돌아가기')
const LABEL: Record<string, string> = { '/': '홈', '/library': '보관함', '/settings': '설정' }

export function UpButton(p: { class?: string }) {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const parent = () => parentOf(path())
  const label = () => {
    const to = parent()
    return to && to !== 'back' ? (LABEL[to] ?? '뒤로') : '뒤로'
  }
  return (
    <Show when={!TAB_ROOTS.includes(path()) && parent()}>
      <button
        class={`flex h-9 items-center gap-0.5 rounded-full pr-3 pl-1 text-[15px] font-medium text-accent active:opacity-60 md:hidden ${p.class ?? ''}`}
        onClick={goUp}
        aria-label={label() === '뒤로' ? '이전 화면으로 돌아가기' : `${label()}으로 돌아가기`}
        data-testid="up-button"
      >
        <ChevronLeft class="size-6" />
        {label()}
      </button>
    </Show>
  )
}

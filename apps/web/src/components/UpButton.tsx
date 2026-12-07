/** 모바일 머리의 ‹ 버튼: 상위 화면으로 (lib/nav.ts). 탭 바에 있는 화면과 크게 보기에선 숨긴다 */
import { useRouterState } from '@tanstack/solid-router'
import ChevronLeft from 'lucide-solid/icons/chevron-left'
import { Show } from 'solid-js'
import { goUp, parentOf, titleOf } from '../lib/nav.ts'

const TAB_ROOTS = ['/', '/search', '/trending', '/library', '/now']
/** '검색으로' · '아티스트로': 받침이 있으면(ㄹ 빼고) '으로' */
const ro = (w: string) => {
  const c = w.charCodeAt(w.length - 1) - 0xac00
  const jong = c >= 0 && c < 11172 ? c % 28 : 0
  return `${w}${jong && jong !== 8 ? '으로' : '로'}`
}

export function UpButton(p: { class?: string }) {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const parent = () => parentOf(path())
  // 부모 화면 이름 ('‹ 검색', '‹ 보관함', '‹ 아티스트'). 크게 보기처럼 연 화면으로 가는 건 '뒤로'
  const label = () => {
    const to = parent()
    return to && to !== 'back' ? titleOf(to) : '뒤로'
  }
  return (
    <Show when={!TAB_ROOTS.includes(path()) && parent()}>
      <button
        class={`flex h-9 items-center gap-0.5 rounded-full pr-3 pl-1 text-[15px] font-medium text-accent active:opacity-60 md:hidden ${p.class ?? ''}`}
        onClick={goUp}
        aria-label={label() === '뒤로' ? '이전 화면으로 돌아가기' : `${ro(label())} 돌아가기`}
        data-testid="up-button"
      >
        <ChevronLeft class="size-6" />
        {label()}
      </button>
    </Show>
  )
}

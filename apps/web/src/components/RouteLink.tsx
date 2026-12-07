/**
 * 트리 안 화면으로 가는 링크 (lib/nav.ts go: 휴대폰에선 기록을 트리 사슬과 맞춘다).
 * 주소가 아티스트·앨범처럼 연 화면 아래에 붙는 거라 TanStack Link의 정해진 경로 대신 이걸 쓴다.
 * 새 탭·창으로 열기(⌘/Ctrl/Shift/가운데 클릭)는 브라우저 몫으로 둔다
 */
import { useRouterState } from '@tanstack/solid-router'
import { type JSX, splitProps } from 'solid-js'
import { go } from '../lib/nav.ts'

export function RouteLink(
  p: JSX.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string
    /** 지금 화면이 이 주소(또는 그 아래)일 때 더할 class */
    activeClass?: string
  },
) {
  const [own, rest] = splitProps(p, ['href', 'activeClass', 'class', 'onClick'])
  const path = useRouterState({ select: (s) => s.location.pathname })
  const active = () => path() === own.href || path().startsWith(`${own.href}/`)
  return (
    <a
      {...rest}
      href={own.href}
      class={`${own.class ?? ''} ${own.activeClass && active() ? own.activeClass : ''}`}
      aria-current={own.activeClass && active() ? 'page' : undefined}
      onClick={(e) => {
        if (typeof own.onClick === 'function') own.onClick(e)
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        go(own.href)
      }}
    />
  )
}

import { createComputed, type JSX, on } from 'solid-js'
import { DUR, EASE, fadeAway, play, swapMotion } from '../lib/motion.ts'

/**
 * 곡이 바뀔 때 글자(제목·아티스트)를 부드럽게: 옛 글자는 살짝 올라가며 빠지고, 새 글자는 아래에서 떠오른다.
 * key가 바뀌는 순간 바뀌기 직전 모습을 복제해 겹친다 (createComputed는 글자를 고치는 렌더 효과보다 먼저 돈다).
 * opacity·transform만 움직여 합성기에서 돈다. 자리·크기는 새 글자가 정하고, 옛 글자는 그 위에 absolute로
 */
export function Crossfade(p: { key: unknown; class?: string; children: JSX.Element }): JSX.Element {
  let box: HTMLDivElement | undefined
  let live: HTMLDivElement | undefined
  let ghost: HTMLElement | null = null
  createComputed(
    on(
      () => p.key,
      () => {
        ghost?.remove()
        ghost = null
        if (!box || !live || !swapMotion()) return
        const g = live.cloneNode(true) as HTMLElement
        g.setAttribute('aria-hidden', 'true')
        g.inert = true
        g.style.cssText = 'position:absolute;inset:0;pointer-events:none'
        // 사라지는 사본이 같은 이름표(data-testid·id)로 잡히지 않게
        for (const el of [g, ...g.querySelectorAll('[data-testid],[id]')]) {
          el.removeAttribute('data-testid')
          el.removeAttribute('id')
        }
        box.appendChild(g)
        ghost = g
        fadeAway(g, { opacity: [1, 0], y: [0, -6] }, { duration: DUR.fast, easing: EASE.exit })
        play(live, { opacity: [0, 1], y: [6, 0] }, { duration: DUR.slow, delay: 0.06 })
      },
      { defer: true },
    ),
  )
  return (
    <div ref={box} class={`relative ${p.class ?? ''}`}>
      <div ref={live}>{p.children}</div>
    </div>
  )
}

/**
 * '맨 위로' 알약. 본문을 한참 내려간 뒤 손가락(휠)으로 위로 조금 올리면 위쪽 가운데에 툭 튀어나온다.
 * 누르면 미끄러지듯 맨 위로. 다시 내리거나 잠깐 가만히 있으면 들어간다.
 * 코드가 옮기는 스크롤(뒤로 가서 되살리기·탭 다시 눌러 맨 위로)에는 뜨지 않는다: 방금 손댄 스크롤일 때만
 */
import ArrowUp from 'lucide-solid/icons/arrow-up'
import { createEffect, createSignal, on, onCleanup, onMount } from 'solid-js'
import { fx, Reveal, scrollGlide } from '../lib/motion.ts'

export function ScrollTop(p: { path: string }) {
  const [shown, setShown] = createSignal(false)
  const [x, setX] = createSignal(0)
  let main: HTMLElement | null = null
  let last = 0
  let upBy = 0
  let touchedAt = 0
  let hideTimer: ReturnType<typeof setTimeout> | undefined

  const hide = () => {
    upBy = 0
    setShown(false)
  }
  // 화면을 바꾸면 들어간다 (그 화면의 스크롤을 되살리는 움직임은 손댄 게 아니다)
  createEffect(
    on(
      () => p.path,
      () => {
        hide()
        touchedAt = 0
        last = main?.scrollTop ?? 0
      },
      { defer: true },
    ),
  )

  onMount(() => {
    main = document.getElementById('main')
    if (!main) return
    const el = main
    last = el.scrollTop
    const touched = () => (touchedAt = performance.now())
    const onScroll = () => {
      const top = el.scrollTop
      const d = top - last
      last = top
      // 화면 높이 두 배쯤 내려가 있어야 쓸모가 있다
      if (top < el.clientHeight * 2) return hide()
      if (d > 0) return hide()
      // 손을 뗀 뒤 관성으로 굴러가는 것까지는 손댄 걸로 친다
      if (performance.now() - touchedAt > 1500) return
      upBy -= d
      if (upBy > 80 && !shown()) {
        const r = el.getBoundingClientRect()
        setX(r.left + r.width / 2)
        setShown(true)
      }
      clearTimeout(hideTimer)
      hideTimer = setTimeout(hide, 2600)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('touchmove', touched, { passive: true })
    el.addEventListener('wheel', touched, { passive: true })
    onCleanup(() => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('touchmove', touched)
      el.removeEventListener('wheel', touched)
      clearTimeout(hideTimer)
    })
  })

  const go = () => {
    touchedAt = 0 // 올라가는 동안 다시 뜨지 않게
    hide()
    if (main) void scrollGlide(main, { top: 0 })
  }

  return (
    <Reveal when={shown()} fx={fx.bounce}>
      {/* 가운데 맞춤은 translate 속성으로 (튀어나오는 움직임이 transform을 쓴다) */}
      <div class="pointer-events-none fixed top-[calc(var(--safe-top)+10px)] z-[31] -translate-x-1/2" style={{ left: `${x()}px` }}>
        <button
          class="pointer-events-auto flex items-center gap-1.5 rounded-full bg-fg py-2 pr-4 pl-3 text-[13px] font-semibold text-bg shadow-lg shadow-black/50 active:scale-95"
          onClick={go}
          data-testid="scroll-top"
        >
          <ArrowUp class="size-4" stroke-width={2.5} /> 맨 위로
        </button>
      </div>
    </Reveal>
  )
}

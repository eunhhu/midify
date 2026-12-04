/**
 * 터치 제스처. iOS 홈 화면 앱엔 브라우저의 '뒤로' 스와이프가 없어서 직접 만든다.
 */
import { css, EASE, reduced, SPRING, type SpringRun, springTo } from './motion.ts'

/** 손을 뗀 뒤 이어지는 움직임: 손가락 속도를 이어받아 멈추는 등장 곡선 */
const release = css(EASE.enter)

/** 손가락 자취에서 마지막 0.1초 속도 (px/ms). 손을 멈췄다 떼면 0 */
function velocity(samples: [number, number][]) {
  const a = samples[0]
  const b = samples.at(-1)
  if (!a || !b || b[0] - a[0] <= 0 || performance.now() - b[0] > 120) return 0
  return (b[1] - a[1]) / (b[0] - a[0])
}
function pushSample(samples: [number, number][], v: number) {
  const now = performance.now()
  samples.push([now, v])
  while (samples.length > 2 && now - samples[0]![0] > 100) samples.shift()
}

/** 갈 수 없는 쪽으로 끌면 점점 덜 따라온다 (iOS 고무줄). d: 손가락이 간 거리, 돌려주는 건 화면이 갈 거리 */
export const rubber = (d: number, limit = 90) => (d <= 0 ? 0 : limit * (1 - 1 / (d / limit + 1)))

/** iOS 홈 화면 앱인지 (Safari 탭에선 Safari 자체 뒤로 스와이프와 겹치므로 켜지 않는다) */
export const isIOSStandalone = () => (navigator as Navigator & { standalone?: boolean }).standalone === true

/**
 * 왼쪽 가장자리에서 오른쪽으로 밀면 뒤로. 손가락을 따라 화면이 조금 밀리고, 충분히 밀었을 때만 간다.
 * 세로로 먼저 움직이면(스크롤) 손대지 않는다.
 */
export function installEdgeBack(opts: { canGoBack: () => boolean; back: () => void; target: () => HTMLElement | null }) {
  const EDGE = 28
  const GO = 80
  let sx = 0
  let sy = 0
  let dx = 0
  let state: 'idle' | 'maybe' | 'drag' = 'idle'
  let el: HTMLElement | null = null
  let samples: [number, number][] = []

  const settle = () => {
    if (!el) return
    el.style.transition = `transform 180ms ${release}`
    el.style.transform = ''
  }

  document.addEventListener(
    'touchstart',
    (e: TouchEvent) => {
      const t = e.touches[0]
      state = 'idle'
      if (e.touches.length !== 1 || !t || t.clientX > EDGE || !opts.canGoBack()) return
      if ((e.target as Element).closest?.('[data-no-swipe]')) return // 재생 위치 막대 등: 가장자리에서 잡아도 뒤로 가지 않게
      sx = t.clientX
      sy = t.clientY
      dx = 0
      samples = [[performance.now(), t.clientX]]
      el = opts.target()
      state = 'maybe'
    },
    { passive: true },
  )
  document.addEventListener(
    'touchmove',
    (e: TouchEvent) => {
      if (state === 'idle') return
      const t = e.touches[0]
      if (!t) return
      dx = t.clientX - sx
      const dy = t.clientY - sy
      if (state === 'maybe') {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (Math.abs(dy) > dx) return void (state = 'idle')
        state = 'drag'
      }
      pushSample(samples, t.clientX)
      if (el) {
        el.style.transition = ''
        el.style.transform = `translateX(${Math.max(0, dx) * 0.5}px)`
      }
    },
    { passive: true },
  )
  const end = () => {
    if (state === 'drag') {
      settle()
      // 충분히 밀었거나, 짧아도 오른쪽으로 휙 튕겼으면
      if (dx > GO || (dx > 24 && velocity(samples) > 0.35)) opts.back()
    }
    state = 'idle'
  }
  document.addEventListener('touchend', end, { passive: true })
  document.addEventListener('touchcancel', () => ((dx = 0), end()), { passive: true })
}

/**
 * 아래로 끌어 닫기 (휴대폰 메뉴 시트). 시트가 손가락을 그대로 따라 내려가고, 위로 끌면 고무줄처럼 조금만 따라온다.
 * 충분히 끌었거나 아래로 휙 튕기면 손가락 속도를 이어받아 빠져나가며 닫고, 아니면 스프링으로 제자리.
 * 슬라이더(input)나 스크롤이 내려가 있는 목록 위에서 시작하면 무시한다. 시트 아래는 배경을 늘려 둬야 위로 끌 때 틈이 안 보인다
 */
export function swipeDownToClose(sheet: HTMLElement, close: () => void) {
  const GO = 110
  let sx = 0
  let sy = 0
  let dy = 0
  let y = 0
  let state: 'idle' | 'maybe' | 'drag' = 'idle'
  let samples: [number, number][] = []
  let anim: SpringRun | null = null
  const put = (v: number) => {
    y = v
    sheet.style.transition = ''
    sheet.style.transform = Math.abs(v) > 0.01 ? `translateY(${v}px)` : ''
  }

  const scrolledAbove = (n: Element | null) => {
    for (; n && n !== sheet; n = n.parentElement) if (n.scrollTop > 0) return true
    return false
  }

  sheet.addEventListener(
    'touchstart',
    (e) => {
      const t = e.touches[0]
      const target = e.target as Element
      state = 'idle'
      if (e.touches.length !== 1 || !t || target.closest('input, [data-no-swipe]') || scrolledAbove(target)) return
      sx = t.clientX
      sy = t.clientY
      dy = 0
      samples = [[performance.now(), t.clientY]]
      state = 'maybe'
      if (anim) {
        // 제자리로 돌아가던 중에 다시 잡았다: 그 자리에서 이어서
        anim.stop()
        anim = null
        sy -= y
        dy = y
        state = 'drag'
      }
    },
    { passive: true },
  )
  sheet.addEventListener(
    'touchmove',
    (e) => {
      if (state === 'idle') return
      const t = e.touches[0]
      if (!t) return
      dy = t.clientY - sy
      const dx = t.clientX - sx
      if (state === 'maybe') {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (dy <= 0 || Math.abs(dx) > dy) return void (state = 'idle')
        state = 'drag'
      }
      if (e.cancelable) e.preventDefault()
      pushSample(samples, t.clientY)
      put(dy >= 0 ? dy : -rubber(-dy, 60))
    },
    { passive: false },
  )
  const end = (cancelled: boolean) => {
    if (state !== 'drag') return void (state = 'idle')
    state = 'idle'
    const v = cancelled ? 0 : velocity(samples)
    if (dy > GO || (dy > 20 && v > 0.45)) {
      // 손가락 속도 그대로 빠져나가고, 다 빠지면 닫는다 (바깥 Reveal의 나가는 움직임은 이미 화면 밖이라 안 보인다)
      const h = sheet.offsetHeight
      anim = springTo(y, h, {
        ...SPRING.sheet,
        velocity: Math.max(v, 0.6) * 1000,
        eps: 0.5,
        onUpdate: (v) => {
          put(Math.min(v, h))
          if (v >= h * 0.92 && anim) {
            anim.stop()
            anim = null
            close()
          }
        },
      })
      void anim.done.then((ok) => ok && ((anim = null), close()))
    } else {
      anim = springTo(y, 0, { ...SPRING.snap, velocity: v * 1000, eps: 0.5, onUpdate: put })
      void anim.done.then(() => (anim = null))
    }
  }
  sheet.addEventListener('touchend', () => end(false), { passive: true })
  sheet.addEventListener('touchcancel', () => end(true), { passive: true })
}

/** 가로로 스크롤되는 것(홈 선반·국가 칩) 안에서 시작했는지 */
function inHorizontalScroller(n: Element | null, stop: Element) {
  for (; n && n !== stop; n = n.parentElement) {
    const cs = getComputedStyle(n)
    if (cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') continue
    // 지금 넘칠 만큼 있거나, 넘기는 선반(스냅)처럼 생겼으면 (곡이 몇 개 없어도 선반 위에선 탭이 넘어가지 않게)
    if (n.scrollWidth > n.clientWidth + 1 || cs.scrollSnapType.startsWith('x')) return true
  }
  return false
}

/**
 * 탭 화면에서 좌우로 밀면 옆 탭으로. 지금 화면이 손가락을 그대로 따라가고, 옆 탭 화면(peek)이 반대쪽에서 같이 들어온다.
 * 충분히 밀거나 빠르게 튕기면 넘어간다. 양쪽 가장자리(왼쪽은 뒤로 스와이프 자리)·가로 스크롤 목록·입력칸·슬라이더에서
 * 시작하면 손대지 않는다. 세로로 먼저 움직이면 스크롤.
 */
export function installTabSwipe(opts: {
  target: () => HTMLElement | null
  enabled: () => boolean
  neighbor: (dir: 1 | -1) => unknown
  /** 옆 탭 미리보기를 만들어 붙인다 (target과 같은 자리·크기) */
  peek: (dir: 1 | -1) => HTMLElement | null
  /** 탭을 바꾸고, 새 화면이 다 그려지면(스크롤까지) 끝나는 약속 */
  go: (dir: 1 | -1) => Promise<unknown>
}) {
  const EDGE = 28
  let sx = 0
  let sy = 0
  let dx = 0
  let t0 = 0
  let state: 'idle' | 'maybe' | 'drag' | 'settling' = 'idle'
  let el: HTMLElement | null = null
  let peek: HTMLElement | null = null
  let peekDir: 1 | -1 | 0 = 0

  const move = (node: HTMLElement | null, x: number, ms = 0) => {
    if (!node) return
    node.style.transition = ms ? `transform ${ms}ms ${release}` : ''
    node.style.transform = x ? `translateX(${x}px)` : ''
  }
  const dropPeek = () => {
    peek?.remove()
    peek = null
    peekDir = 0
  }
  const after = (ms: number) => new Promise((r) => setTimeout(r, ms))

  document.addEventListener(
    'touchstart',
    (e) => {
      if (state === 'settling') return
      state = 'idle'
      const t = e.touches[0]
      const root = opts.target()
      const target = e.target as Element
      if (e.touches.length !== 1 || !t || !root || !root.contains(target) || !opts.enabled()) return
      if (t.clientX < EDGE || t.clientX > innerWidth - EDGE) return
      if (target.closest('input, textarea, select, [data-no-swipe]') || inHorizontalScroller(target, root)) return
      sx = t.clientX
      sy = t.clientY
      dx = 0
      t0 = performance.now()
      el = root
      state = 'maybe'
    },
    { passive: true },
  )
  document.addEventListener(
    'touchmove',
    (e) => {
      if (state !== 'maybe' && state !== 'drag') return
      const t = e.touches[0]
      if (!t) return
      dx = t.clientX - sx
      const dy = t.clientY - sy
      if (state === 'maybe') {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
        // 세로로 움직였거나, 그사이 메뉴(길게 누르기)가 열렸으면 손대지 않는다
        if (Math.abs(dx) < Math.abs(dy) * 1.3 || !opts.enabled()) return void (state = 'idle')
        state = 'drag'
        ;(document.activeElement as HTMLElement | null)?.blur?.() // 검색 키보드 내리기
      }
      if (e.cancelable) e.preventDefault() // 가로로 끄는 중엔 세로 스크롤을 막는다
      const dir: 1 | -1 = dx < 0 ? 1 : -1
      const has = opts.neighbor(dir) != null
      if (reduced()) return
      // 미는 방향의 옆 탭 화면을 붙인다 (방향을 바꾸면 반대쪽 것으로)
      if (has && peekDir !== dir) {
        dropPeek()
        peek = opts.peek(dir)
        peekDir = peek ? dir : 0
      } else if (!has && peek) dropPeek()
      const w = el?.offsetWidth ?? innerWidth
      const x = has ? dx : dx * 0.2
      move(el, x)
      move(peek, x + dir * w)
    },
    { passive: false },
  )
  const end = async () => {
    if (state !== 'drag') return void (state = state === 'settling' ? state : 'idle')
    const dir: 1 | -1 = dx < 0 ? 1 : -1
    const v = Math.abs(dx) / Math.max(1, performance.now() - t0)
    const far = Math.abs(dx) > Math.min(96, innerWidth * 0.25) || (v > 0.5 && Math.abs(dx) > 40)
    const w = el?.offsetWidth ?? innerWidth
    if (!far || opts.neighbor(dir) == null) {
      state = 'settling'
      move(el, 0, 220)
      move(peek, dir * w, 220)
      await after(230)
      dropPeek()
      state = 'idle'
      return
    }
    if (reduced()) {
      state = 'idle'
      move(el, 0)
      dropPeek()
      return void opts.go(dir)
    }
    state = 'settling'
    const ms = Math.round(Math.min(260, Math.max(140, ((w - Math.abs(dx)) / Math.max(v, 0.6)) * 0.9)))
    move(el, -dir * w, ms)
    move(peek, 0, ms)
    await after(ms)
    // 미리보기가 그 자리를 덮고 있는 동안 진짜 화면으로 바꾼다 → 다 그려지면 미리보기를 걷는다
    const shown = peek
    peek = null
    peekDir = 0
    await opts.go(dir)
    move(el, 0)
    if (shown) {
      shown.style.transition = `opacity 140ms ${css(EASE.exit)}`
      shown.style.opacity = '0'
      await after(150)
      shown.remove()
    }
    state = 'idle'
  }
  document.addEventListener('touchend', () => void end(), { passive: true })
  document.addEventListener('touchcancel', () => ((dx = 0), void end()), { passive: true })
}

/**
 * 길게 누르기 (아이폰은 contextmenu 이벤트가 없다). 손가락을 떼도 누른 것(재생)으로 치지 않고,
 * 안드로이드·데스크톱의 contextmenu가 같은 메뉴를 한 번 더 열지 않게 막는다.
 * 누르고 있는 동안 그 줄이 살짝 눌려 작아지고(iOS 길게 누르기처럼), 메뉴가 열리는 순간 톡 튀며 제 크기로 돌아온다.
 * 크기는 transform이 아니라 CSS scale 속성으로 (목록 순서 바꾸기·FLIP이 transform을 쥔다). 인라인 transition도 쓰지 않는다
 * (순서 바꾸기가 행의 style.transition을 쓴다): Web Animations로 움직이고, 끝나면 아무것도 남기지 않는다
 */
export function longPress(el: HTMLElement, fire: () => void, ms = 450) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pressTimer: ReturnType<typeof setTimeout> | undefined
  let sx = 0
  let sy = 0
  /** 길게 눌러 메뉴를 열었음 → 이번 손가락의 click(재생)·contextmenu는 먹는다 */
  let armed = false
  let pressing: Animation | null = null
  const press = (on: 'in' | 'out' | 'pop') => {
    if (reduced() || typeof el.animate !== 'function') return
    if (on !== 'in' && !pressing) return // 눌린 적 없으면 돌아올 것도 없다
    // 움직이던 중이면 지금 크기에서 이어서
    const now = getComputedStyle(el).scale
    const from = !now || now === 'none' ? '1' : now
    pressing?.cancel()
    if (on === 'in') {
      // 스크롤하려고 잠깐 닿은 건 눌리지 않게 조금 기다렸다가, 메뉴가 열릴 때까지 천천히
      pressing = el.animate([{ scale: from }, { scale: '0.965' }], { duration: ms - 90, easing: 'cubic-bezier(0.2, 0, 0.2, 1)', fill: 'forwards' })
    } else {
      const back = el.animate([{ scale: from }, { scale: '1' }], {
        duration: on === 'pop' ? 420 : 180,
        easing: on === 'pop' ? 'cubic-bezier(0.3, 1.6, 0.5, 1)' : release,
      })
      pressing = back
      back.onfinish = () => pressing === back && (pressing = null)
    }
  }
  const cancel = () => {
    if (pressTimer) clearTimeout(pressTimer)
    pressTimer = undefined
    if (timer) {
      clearTimeout(timer)
      timer = undefined
      press('out')
    }
  }
  el.addEventListener(
    'touchstart',
    (e) => {
      cancel()
      armed = false
      const t = e.touches[0]
      if (e.touches.length !== 1 || !t) return
      sx = t.clientX
      sy = t.clientY
      pressTimer = setTimeout(() => press('in'), 90)
      timer = setTimeout(() => {
        timer = undefined
        armed = true
        navigator.vibrate?.(8)
        press('pop')
        fire()
      }, ms)
    },
    { passive: true },
  )
  el.addEventListener(
    'touchmove',
    (e) => {
      const t = e.touches[0]
      if (t && Math.hypot(t.clientX - sx, t.clientY - sy) > 10) cancel()
    },
    { passive: true },
  )
  el.addEventListener('touchcancel', cancel, { passive: true })
  el.addEventListener(
    'touchend',
    (e) => {
      cancel()
      if (!armed) return
      e.preventDefault() // 뗄 때 click이 생기지 않게
      setTimeout(() => (armed = false), 600)
    },
    { passive: false },
  )
  // 그래도 생긴 click, 안드로이드가 뒤따라 보내는 contextmenu는 여기서 끊는다 (Solid는 document에서 받으므로 전파만 막으면 된다).
  // 우리 타이머보다 contextmenu가 먼저 오면 그쪽(onContextMenu)이 메뉴를 연다
  el.addEventListener('click', (e) => armed && (e.preventDefault(), e.stopPropagation(), (armed = false)), true)
  el.addEventListener('contextmenu', (e) => (armed ? (e.preventDefault(), e.stopPropagation()) : cancel()), true)
}

/**
 * 짧게 밀기 (미니 플레이어·크게 보기 아트): 왼쪽/오른쪽/위로. 밀었으면 뒤따르는 click(열기)은 먹는다.
 * follow를 주면 가로로 미는 동안 그 요소가 손가락을 거의 그대로 따라오고, 넘기면 미는 쪽으로 흐려지며 빠져나갔다가
 * (그때 곡이 바뀐다) 반대쪽에서 새 곡이 스프링으로 들어온다. 못 넘기면 제자리로 튕겨 돌아온다
 */
export function swipe(el: HTMLElement, on: { left?: () => void; right?: () => void; up?: () => void }, follow?: HTMLElement) {
  let sx = 0
  let sy = 0
  let dx = 0
  let dy = 0
  let state: 'idle' | 'maybe' | 'x' | 'y' = 'idle'
  let swallow = false
  let samples: [number, number][] = []
  let anim: SpringRun | null = null
  /** 빠져나가는 중에 다시 잡으면 곡 넘기기를 바로 마친다 */
  let pending: (() => void) | null = null
  const FOLLOW = 0.85
  const paint = (x: number, fade = 0) => {
    if (!follow) return
    follow.style.transition = ''
    follow.style.transform = Math.abs(x) > 0.01 ? `translateX(${x}px)` : ''
    follow.style.opacity = fade > 0.001 ? String(1 - fade) : ''
  }
  const flush = () => {
    anim?.stop()
    anim = null
    const fn = pending
    pending = null
    fn?.()
    paint(0)
  }
  el.addEventListener(
    'touchstart',
    (e) => {
      const t = e.touches[0]
      state = 'idle'
      swallow = false
      if (e.touches.length !== 1 || !t || (e.target as Element).closest('input, [data-no-swipe]')) return
      if (anim) flush()
      sx = t.clientX
      sy = t.clientY
      dx = dy = 0
      samples = [[performance.now(), t.clientX]]
      state = 'maybe'
    },
    { passive: true },
  )
  el.addEventListener(
    'touchmove',
    (e) => {
      if (state === 'idle') return
      const t = e.touches[0]
      if (!t) return
      dx = t.clientX - sx
      dy = t.clientY - sy
      if (state === 'maybe') {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
        state = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
        if (state === 'y' && !on.up) state = 'idle'
        if (state === 'x' && !on.left && !on.right) state = 'idle'
        if (state === 'idle') return
      }
      if (e.cancelable) e.preventDefault()
      if (state === 'x') {
        pushSample(samples, t.clientX)
        // 갈 곡이 없는 쪽은 고무줄
        const can = dx < 0 ? on.left : on.right
        paint(can ? dx * FOLLOW : Math.sign(dx) * rubber(Math.abs(dx), 40))
      }
    },
    { passive: false },
  )
  el.addEventListener(
    'touchend',
    (e) => {
      if (state === 'x') {
        const v = velocity(samples)
        const fn = dx < 0 ? on.left : on.right
        const go = !!fn && (Math.abs(dx) > 56 || (Math.abs(dx) > 16 && Math.abs(v) > 0.4 && Math.sign(v) === Math.sign(dx)))
        const at = dx * FOLLOW
        if (go && follow && !reduced() && !document.hidden) {
          const w = follow.offsetWidth || 300
          const dir = Math.sign(dx)
          const out = dir * w * 0.45
          pending = fn!
          anim = springTo(at, out, {
            response: 0.22,
            bounce: 0,
            velocity: v * 1000,
            eps: 1,
            onUpdate: (x) => paint(x, Math.min(1, Math.abs(x) / Math.abs(out))),
          })
          void anim.done.then((ok) => {
            if (!ok) return
            pending?.()
            pending = null
            const from = -dir * w * 0.3
            anim = springTo(from, 0, {
              ...SPRING.snap,
              eps: 0.5,
              onUpdate: (x) => paint(x, Math.min(1, Math.abs(x) / Math.abs(from)) * 0.9),
            })
            void anim.done.then(() => (anim = null))
          })
        } else {
          if (go) fn!()
          anim = springTo(at, 0, { ...SPRING.snap, velocity: v * 1000, eps: 0.5, onUpdate: (x) => paint(x) })
          void anim.done.then(() => (anim = null))
        }
        swallow = true
      } else if (state === 'y') {
        if (dy < -40) on.up?.()
        swallow = true
      }
      state = 'idle'
      if (swallow) e.preventDefault()
    },
    { passive: false },
  )
  el.addEventListener(
    'touchcancel',
    () => {
      state = 'idle'
      anim = springTo(dx * FOLLOW, 0, { ...SPRING.snap, eps: 0.5, onUpdate: (x) => paint(x) })
    },
    { passive: true },
  )
  el.addEventListener('click', (e) => swallow && (e.preventDefault(), e.stopPropagation(), (swallow = false)), true)
}

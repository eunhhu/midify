/**
 * 끌어서 순서 바꾸기 (재생 목록·플레이리스트).
 * 목록의 행마다 바깥 요소에 data-reorder를 붙이고(목록 컨테이너의 바로 아래 자식), 행 안의 손잡이에 reorderHandle을 건다.
 * - 손잡이를 잡고 끌면 그 행이 손가락·커서를 따라오고 다른 행은 비켜 준다. 놓으면 onMove(from, to) (목록 안 위치)
 * - 목록이 스크롤 영역 끝에 닿으면 저절로 스크롤
 * - 키보드: 손잡이에서 ↑/↓로 한 칸씩, 옮긴 뒤에도 그 곡의 손잡이에 포커스가 남는다
 * 행을 누르면 재생되고 길게 누르면 메뉴가 뜨므로, 손잡이에서 시작한 누름은 행까지 올라가지 않게 막는다.
 */
import { css, EASE } from './motion.ts'
import { announce } from './ui.ts'

/** 가장 최근 키보드 이동만 포커스를 되돌린다 */
let focusToken = 0

const rowsOf = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>(':scope > [data-reorder]')]

/** 목록이 다시 그려지는 순간 (행이 늘고 줄거나, 행이 그리는 곡이 바뀜: data-flip-key) */
function nextRender(list: HTMLElement) {
  const observers: MutationObserver[] = []
  const rendered = new Promise<void>((done) => {
    const a = new MutationObserver(() => done())
    a.observe(list, { childList: true })
    const b = new MutationObserver(() => done())
    b.observe(list, { subtree: true, attributes: true, attributeFilter: ['data-flip-key'] })
    observers.push(a, b)
  })
  return { rendered, stop: () => observers.forEach((m) => m.disconnect()) }
}
const after = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function scrollParent(el: HTMLElement): HTMLElement {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const y = getComputedStyle(n).overflowY
    if ((y === 'auto' || y === 'scroll') && n.scrollHeight > n.clientHeight) return n
  }
  return document.scrollingElement as HTMLElement
}

export interface ReorderOptions {
  /** 옮긴 뒤 서버 반영까지 기다린다 (그동안 행을 옮긴 자리에 둔다) */
  onMove: (from: number, to: number) => Promise<unknown> | void
  /** 화면 읽기 프로그램 안내용 곡 이름 */
  label: () => string
}

export function reorderHandle(handle: HTMLElement, o: ReorderOptions) {
  handle.dataset.reorderHandle = ''
  handle.style.touchAction = 'none'
  handle.setAttribute('data-no-swipe', '')
  const stop = (e: Event) => e.stopPropagation()
  // 행의 재생(click)·길게 누르기(touchstart)·가장자리 스와이프로 올라가지 않게
  handle.addEventListener('click', stop)
  handle.addEventListener('touchstart', stop, { passive: true })
  handle.addEventListener('contextmenu', (e) => (e.preventDefault(), e.stopPropagation()))

  /**
   * 옮긴 곡의 손잡이에 포커스를 되돌린다. 목록은 서버 응답 뒤 조금 늦게, 때로는 두 번 다시 그려진다 (행이 새로 만들어지거나,
   * 행은 그대로 두고 그리는 곡만 바뀐다). 그래서 1.5초 동안, to 자리에 그 곡(key)이 오면 그 자리 손잡이에 포커스를 붙잡아 둔다.
   * 그사이 사용자가 다른 곳으로 옮기면 손을 뗀다
   */
  const refocus = (list: HTMLElement, at: number, key: string | undefined) => {
    const token = ++focusToken
    const until = performance.now() + 1500
    const attempt = () => {
      if (token !== focusToken) return
      const there = rowsOf(list)[at]
      const settled = key !== undefined ? there?.dataset.flipKey === key : handle.isConnected ? there?.contains(handle) : true
      const target = rowsOf(list)[at]?.querySelector<HTMLElement>('[data-reorder-handle]')
      const a = document.activeElement
      if (settled && target && a !== target) {
        if (a && a !== document.body && a.isConnected && !list.contains(a)) return // 사용자가 다른 곳으로
        target.focus()
      }
      if (performance.now() < until) requestAnimationFrame(attempt)
    }
    requestAnimationFrame(attempt)
  }

  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    const row = handle.closest<HTMLElement>('[data-reorder]')
    const list = row?.parentElement
    if (!row || !list) return
    e.preventDefault()
    const rows = rowsOf(list)
    const from = rows.indexOf(row)
    const to = from + (e.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= rows.length) return
    // 이름·키는 옮기기 전에: 행이 자리 기준이라 옮긴 뒤엔 그 자리에 온 다른 곡 것이 나온다
    const name = o.label()
    const key = row.dataset.flipKey
    void Promise.resolve(o.onMove(from, to)).then(() => {
      refocus(list, to, key)
      announce(`${name}: ${to + 1}번째로`)
    })
  })

  handle.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const row = handle.closest<HTMLElement>('[data-reorder]')
    const list = row?.parentElement
    if (!row || !list) return
    e.preventDefault()
    e.stopPropagation()
    try {
      handle.setPointerCapture(e.pointerId)
    } catch {
      /* 합성 이벤트: window 리스너로 충분 */
    }

    const rows = rowsOf(list)
    const from = rows.indexOf(row)
    const rects = rows.map((r) => r.getBoundingClientRect())
    const centers = rects.map((r) => r.top + r.height / 2)
    // 한 칸 = 행 높이 + 행 사이 간격
    const step = rows.length > 1 ? rects[1]!.top - rects[0]!.top : rects[from]!.height
    const scroller = scrollParent(list)
    const startScroll = scroller.scrollTop
    const startY = e.clientY
    let y = e.clientY
    let to = from
    let frame = 0

    row.dataset.dragging = ''
    row.style.position = 'relative'
    row.style.zIndex = '20'
    for (const r of rows) if (r !== row) r.style.transition = `transform 150ms ${css(EASE.move)}`

    const layout = () => {
      const dy = y - startY + (scroller.scrollTop - startScroll)
      row.style.transform = `translateY(${dy}px)`
      const center = centers[from]! + dy
      let t = 0
      for (let i = 0; i < rows.length; i++) if (i !== from && centers[i]! < center) t++
      if (t !== to) {
        to = t
        navigator.vibrate?.(4)
      }
      rows.forEach((r, i) => {
        if (i === from) return
        const shift = from < to && i > from && i <= to ? -step : to < from && i >= to && i < from ? step : 0
        r.style.transform = shift ? `translateY(${shift}px)` : ''
      })
    }
    // 스크롤 영역 위·아래 끝 근처에선 저절로 스크롤
    const tick = () => {
      const box = scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect()
      const edge = 48
      const v = y < box.top + edge ? -Math.ceil((box.top + edge - y) / 6) : y > box.bottom - edge ? Math.ceil((y - (box.bottom - edge)) / 6) : 0
      if (v) {
        scroller.scrollTop += v
        layout()
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      y = ev.clientY
      layout()
    }
    const reset = () => {
      for (const r of rows) {
        r.style.transition = ''
        r.style.transform = ''
        r.style.zIndex = ''
        r.style.position = ''
        delete r.dataset.dragging
      }
    }
    const end = async (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      cancelAnimationFrame(frame)
      if (ev.type === 'pointerup' && to !== from) {
        // 옮긴 자리에 둔 채로 있다가 목록이 새 순서로 다시 그려지는 순간 푼다. 먼저 풀면 옛 순서가 한 번 비치고,
        // 늦게 풀면 새 순서 위에 옮겨 둔 자리가 겹친다. 그 순간 행이 아직 data-dragging이라 flipList도 움직이지 않는다
        row.style.transform = `translateY(${(to - from) * step}px)`
        const r = nextRender(list)
        const moved = Promise.resolve()
          .then(() => o.onMove(from, to))
          .catch(() => {})
        await Promise.race([r.rendered, moved.then(() => Promise.race([r.rendered, after(400)]))])
        r.stop()
        reset()
      } else reset()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  })
}

/**
 * 움직임 한곳 (solid-motionone = Motion One). 길이·곡선·효과는 여기서만 정하고, 화면에선 이름으로 가져다 쓴다.
 *
 * 쓰는 법
 * - 열리고 닫히는 층 (메뉴·대화상자·패널): <Reveal when={열림()} fx={fx.fade}>{(값) => <div>…</div>}</Reveal>
 *   · 닫히는 동안엔 마지막 값으로 그대로 그리고(값 accessor), 클릭·포커스는 막는다
 *   · 안쪽 상자도 따로 나가게 하려면 Reveal을 겹친다. 바깥의 나가는 시간이 안쪽보다 짧으면 안 된다 (바깥이 끝나면 통째로 빠진다)
 *   · solid-motionone의 Presence는 쓰지 않는다: 화면을 옮길 때(라우터의 Solid transition) 열려 있던 요소를 처음 상태로
 *     되돌려 놓아 오른쪽 패널이 투명해졌다
 * - 들어올 때만 움직이면 되는 것: <Motion.div {...fx.rise}> (solid-motionone)
 * - 여러 개가 따로 들고 나는 것 (토스트): <PresenceList><For …/></PresenceList>
 * - 한 번 툭 (좋아요 등): play(el, 키프레임)
 * - 목록 행이 들어오고 빠지고 자리 바꿀 때 미끄러지게: 목록 ref={flipList}, 행마다 data-flip-key
 * - 화면(경로)이 바뀔 때: pageIn(main)
 * - 막대(재생 위치·음량) 손잡이가 순간 이동할 때 (눌러서 옮김·가사 줄에 붙음·키·음소거): createGlide(값)으로 그린다
 * - 코드가 스크롤을 옮길 때 (가사 줄 따라가기, 선반 넘기기, 탭 다시 눌러 맨 위로): scrollGlide(el, { top | left })
 *   손가락·휠로 미는 스크롤과 그 끝의 붙기(scroll-snap)는 브라우저 그대로 둔다 (손 속도를 이어받는 게 더 자연스럽다)
 *
 * 나누는 기준
 * - hover·누름 같은 작은 상태 변화는 CSS(transition-colors 등) 그대로 둔다
 * - 손가락을 따라 움직이는 것(gestures.ts, reorder.ts)은 그쪽이 transform을 직접 쥔다 → 같은 요소의 transform을 여기서 건드리지
 *   않는다 (필요하면 감싸는 요소에 건다)
 * - Motion One은 끝난 뒤에도 transform 스타일을 남긴다 → 안에 position:fixed가 있는 요소(#main 등)엔 opacity만
 *
 * 움직임 줄이기(prefers-reduced-motion)면 모두 바로 끝 상태로. styles.css의 같은 규칙은 CSS 애니메이션에만 먹고 여기엔 안 먹는다.
 */
import { animate, type AnimationOptionsWithOverrides, type MotionKeyframesDefinition, type Options } from '@motionone/dom'
import { resolveElements } from '@solid-primitives/refs'
import { createListTransition } from '@solid-primitives/transition-group'
import { resolveFirst } from '@solid-primitives/refs'
import { type Accessor, createComponent, createComputed, createEffect, createMemo, createSignal, on, onCleanup, Show, untrack, type JSX } from 'solid-js'

type Bezier = [number, number, number, number]

/** 길이 (초) */
export const DUR = { fast: 0.14, base: 0.2, slow: 0.32, scroll: 0.45 } as const
/**
 * 곡선 세 가지 (정해 둔 값). 새 움직임도 이 셋 중에서 고른다
 * - enter 등장: 빠르게 나타나 부드럽게 멈춘다. 손을 뗀 뒤 이어지는 움직임도 이것 (손가락 속도를 이어받아 멈춘다)
 * - move 이동: 제자리에서 다른 자리로 (목록 행이 비켜 가기·미끄러지기, 막대 손잡이, 톡)
 * - exit 퇴장: 천천히 출발해 빠르게 사라진다
 */
export const EASE: { enter: Bezier; move: Bezier; exit: Bezier } = {
  enter: [0, 0, 0, 1],
  move: [0.65, 0, 0.35, 1],
  exit: [0.55, 0, 0.9, 0.45],
}
/** CSS transition에 쓸 같은 곡선 (손가락을 따라가는 코드처럼 style을 직접 쥐는 곳) */
export const css = (b: Bezier) => `cubic-bezier(${b.join(', ')})`

/** cubic-bezier를 진행률 함수로 (createGlide처럼 JS로 값을 움직일 때) */
export function bezier([x1, y1, x2, y2]: Bezier) {
  const at = (a: number, b: number, t: number) => 3 * a * (1 - t) ** 2 * t + 3 * b * (1 - t) * t ** 2 + t ** 3
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let lo = 0
    let hi = 1
    let t = x
    for (let i = 0; i < 24; i++) {
      t = (lo + hi) / 2
      if (at(x1, x2, t) < x) lo = t
      else hi = t
    }
    return at(y1, y2, t)
  }
}

const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
const [reduced, setReduced] = createSignal(mq?.matches ?? false)
mq?.addEventListener('change', (e) => setReduced(e.matches))
/** 움직임 줄이기 (setReduced는 시험용) */
export { reduced, setReduced }

/** Motion 요소에 펼치는 효과 한 벌 */
export type Fx = Pick<Options, 'initial' | 'animate' | 'exit' | 'transition'>

/**
 * from에서 to로 들어오고, 나갈 땐 from으로 되돌아간다. 움직임 줄이기면 처음부터 to, 나갈 땐 바로 빠진다.
 * spring을 주면 들어올 때 그 스프링 모양으로 (bounce가 있으면 살짝 넘쳤다 자리 잡는다. 길이는 스프링이 정한다)
 */
export function effect(
  from: MotionKeyframesDefinition,
  to: MotionKeyframesDefinition,
  o: { in?: number; out?: number; spring?: SpringSpec } = {},
): Fx {
  if (reduced()) return { initial: false, animate: to }
  const sp = o.spring && springEase(o.spring)
  return {
    initial: from,
    animate: to,
    transition: sp ? { duration: sp.duration, easing: sp.easing } : { duration: o.in ?? DUR.base, easing: EASE.enter },
    exit: { ...from, transition: { duration: o.out ?? DUR.fast, easing: EASE.exit } },
  }
}

/** 이름 붙인 효과. 읽을 때마다 새로 만든다 (움직임 줄이기 설정을 그때그때 따른다) */
export const fx = {
  /** 흐려졌다 또렷해짐: 뒤 배경 막. 안쪽 상자보다 늦게 사라져야 하므로 나가는 것도 base */
  get fade() {
    return effect({ opacity: 0 }, { opacity: 1 }, { out: DUR.base })
  },
  /** 커지며 툭 (살짝 넘쳤다 자리 잡는다): 데스크톱 팝오버 메뉴 */
  get pop() {
    return effect({ opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1 }, { spring: SPRING.pop })
  },
  /** 작은 것이 튀어나오며 (맨 위로 버튼): 더 작게 시작해 더 크게 튄다 */
  get bounce() {
    return effect({ opacity: 0, scale: 0.6, y: -8 }, { opacity: 1, scale: 1, y: 0 }, { spring: SPRING.pop })
  },
  /** 아래에서 살짝 떠오르며: 대화상자·단축키 도움말 */
  get rise() {
    return effect({ opacity: 0, y: 10 }, { opacity: 1, y: 0 })
  },
  /** 아래 끝에서 올라오는 시트: 휴대폰 메뉴. 살짝 넘쳐 올라왔다 내려앉는다 (시트 아래는 배경을 늘려 틈이 안 보이게) */
  get sheet() {
    return effect({ y: '100%' }, { y: 0 }, { out: DUR.base, spring: SPRING.menu })
  },
  /** 크게 보기(재생 화면): 아래에서 올라오며 또렷해짐 */
  get lift() {
    return effect({ opacity: 0, y: 48 }, { opacity: 1, y: 0 }, { in: DUR.slow })
  },
  /** 오른쪽에서 들어오는 패널 */
  get side() {
    return effect({ opacity: 0, x: 16 }, { opacity: 1, x: 0 })
  },
}

/** 한 번 움직이기 (기본은 등장 곡선). 움직임 줄이기면 아무것도 안 하고 null */
export function play(el: Element | null | undefined, keyframes: MotionKeyframesDefinition, o: AnimationOptionsWithOverrides = {}) {
  if (!el || reduced()) return null
  return animate(el, keyframes, { duration: DUR.base, easing: EASE.enter, ...o })
}

/** 좋아요·담기처럼 눌렀다는 걸 보여 주는 톡 튀는 움직임 */
export const bump = (el: Element | null | undefined) => play(el, { scale: [1, 1.3, 1] }, { duration: 0.32, easing: EASE.move })

/** 효과의 두 상태 사이 키프레임. from이 null이면 지금 값에서 출발 */
function frames(from: unknown, to: unknown): MotionKeyframesDefinition {
  const a = from as Record<string, unknown> | null
  const b = (to ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(b)) if (k !== 'transition') out[k] = [a ? (a[k] ?? b[k]) : null, b[k]]
  return out as MotionKeyframesDefinition
}

/**
 * 열리고 닫히는 층 하나 (메뉴·대화상자·단축키 도움말·오른쪽 패널). when이 참이면 그리고, 효과(fx)대로 들어오고 나간다.
 * - 자식은 요소 하나. 함수로 주면 값 accessor를 받는다: 닫히는 동안에도 마지막 값을 준다 (null을 읽지 않게)
 * - 나가는 동안엔 클릭·포커스가 안 먹는다. 움직임이 안 끝나도 (가려진 화면 등) 늦어도 정해진 시각엔 빠진다
 * - when의 참/거짓이 바뀔 때만 움직인다 (화면 이동 같은 다른 일엔 흔들리지 않는다)
 */
export function Reveal<T>(p: {
  when: T | undefined | null | false
  fx: Fx
  children: JSX.Element | ((v: Accessor<NonNullable<T>>) => JSX.Element)
}): JSX.Element {
  const [shown, setShown] = createSignal<T | undefined | null | false>()
  // 열리거나 값이 바뀌면 바로 그 값으로 (닫힐 땐 마지막 값을 붙들고 나간다)
  createComputed(() => {
    const w = p.when
    if (w) setShown(() => w)
  })
  // Show (keyed 아님): 함수 자식이면 값 accessor를 넘긴다
  const view = createComponent(Show as unknown as (props: { when: unknown; children: unknown }) => JSX.Element, {
    get when() {
      return shown()
    },
    get children() {
      return p.children
    },
  })
  const root = resolveFirst(() => view)
  // 참/거짓이 바뀔 때만 (값만 바뀌면 — 패널의 재생 목록 ↔ 가사 — 그대로)
  const isOpen = createMemo(() => !!p.when)
  let gen = 0
  createEffect(
    on(
      isOpen,
      (open) => {
        const my = ++gen
        const el = untrack(root)
        const f = untrack(() => p.fx)
        if (open) {
          if (el instanceof HTMLElement) {
            el.inert = false
            el.style.pointerEvents = ''
          }
          if (el && f.initial) queueMicrotask(() => play(el, frames(f.initial, f.animate), f.transition))
          return
        }
        if (!untrack(shown)) return
        const done = () => my === gen && setShown(undefined) // 그새 다시 열렸으면 그대로 둔다
        if (!(el instanceof HTMLElement) || !f.exit || typeof f.exit !== 'object') return done()
        el.inert = true
        el.style.pointerEvents = 'none'
        const { transition, ...to } = f.exit as Record<string, unknown> & { transition?: AnimationOptionsWithOverrides }
        const a = play(el, frames(null, to), transition)
        if (!a) return done()
        void a.finished.then(done, done)
        setTimeout(done, (DUR.slow + 0.2) * 1000)
      },
    ),
  )
  return view
}

/** 그림이 늦게 오면 살짝 또렷해지게 (캐시에 있어 바로 뜨는 그림은 그대로). img의 ref로 */
export function revealOnLoad(img: HTMLImageElement) {
  queueMicrotask(() => {
    if (img.complete || reduced()) return
    img.style.opacity = '0'
    const show = () => {
      if (!play(img, { opacity: [0, 1] })) img.style.opacity = ''
    }
    img.addEventListener('load', show, { once: true })
  })
}

/** 곡이 바뀔 때 바꿔 끼우는 움직임을 할지: 움직임 줄이기거나 화면이 안 보이면(잠금 화면) 그냥 바꾼다 */
export const swapMotion = () => !reduced() && !document.hidden

/**
 * 겹쳐 둔 옛 모습(ghost)을 사라지게 하고 치운다. 화면이 가려져 움직임이 멈춰도 늦어도 정해진 시각엔 치운다
 */
export function fadeAway(ghost: Element, keyframes: MotionKeyframesDefinition, o: AnimationOptionsWithOverrides) {
  const done = () => ghost.remove()
  const a = play(ghost, keyframes, o)
  if (!a) return done()
  void a.finished.then(done, done)
  setTimeout(done, ((Number(o.duration) || DUR.base) + 0.3) * 1000)
}

/**
 * 따로 들고 나는 여러 요소 (토스트). 자식은 요소로 그려지는 것이어야 한다 (<For>로 그린 div 등).
 * 빠지는 요소는 제자리에 남아 사라진 뒤 빠진다 (그동안 클릭 안 됨)
 */
export function PresenceList(p: { children: JSX.Element; enter?: MotionKeyframesDefinition; exit?: MotionKeyframesDefinition }): JSX.Element {
  const els = createListTransition(resolveElements(() => p.children).toArray, {
    exitMethod: 'keep-index',
    onChange({ added, removed, finishRemoved }) {
      for (const el of added) play(el, p.enter ?? { opacity: [0, 1], y: [10, 0] })
      for (const el of removed) {
        if (el instanceof HTMLElement) {
          el.inert = true
          el.style.pointerEvents = 'none'
        }
        const a = play(el, p.exit ?? { opacity: 0, y: 6 }, { duration: DUR.fast, easing: EASE.exit })
        // 화면이 가려져 있으면 움직임이 멈춰 끝나지 않는다 → 늦어도 이때 뺀다
        let gone = false
        const finish = () => !gone && ((gone = true), finishRemoved([el]))
        if (a) void a.finished.then(finish, finish)
        setTimeout(finish, a ? (DUR.slow + 0.2) * 1000 : 0)
      }
    },
  })
  return els as unknown as JSX.Element
}

/** 목록 안 행의 세로 위치 (transform은 빼고 배치 기준). 같은 곡이 두 번이면 '키#순번'으로 가른다 */
function rowsByKey(list: HTMLElement) {
  const out = new Map<string, { el: HTMLElement; top: number }>()
  const seen = new Map<string, number>()
  const base = list.offsetTop
  for (const el of list.children) {
    if (!(el instanceof HTMLElement)) continue
    const k = el.dataset.flipKey
    if (k == null) continue
    const n = seen.get(k) ?? 0
    seen.set(k, n + 1)
    out.set(`${k}#${n}`, { el, top: el.offsetParent === list ? el.offsetTop : el.offsetTop - base })
  }
  return out
}

/**
 * 목록 행이 들어오고 빠지고 자리 바꿀 때 제자리로 미끄러지게 (FLIP). 목록 요소의 ref로 쓴다.
 * 행은 목록 바로 아래 자식이고 data-flip-key(곡 id)를 단다. 행 요소는 다시 만들어지거나 다른 곡을 그리게 되므로
 * 요소가 아니라 이 키로 짝짓는다.
 * - 거의 다 새 행이면 (다른 목록으로 바뀜) 움직이지 않는다
 * - 끌어서 옮기는 중엔 (data-dragging) 손가락이 이미 옮겨 놨으므로 위치만 새로 적는다
 */
export function flipList(list: HTMLElement) {
  let last = new Map<string, number>()
  const remember = (rows: ReturnType<typeof rowsByKey>) => (last = new Map([...rows].map(([k, r]) => [k, r.top])))
  const run = () => {
    const rows = rowsByKey(list)
    const prev = last
    remember(rows)
    if (reduced() || !prev.size || list.querySelector(':scope > [data-dragging]')) return
    let kept = 0
    for (const k of rows.keys()) if (prev.has(k)) kept++
    if (kept < rows.size / 2) return
    for (const [k, { el, top }] of rows) {
      const before = prev.get(k)
      if (before === undefined) play(el, { opacity: [0, 1] })
      else if (before !== top) play(el, { transform: [`translateY(${before - top}px)`, 'none'] }, { duration: DUR.base, easing: EASE.move })
    }
  }
  // 행이 늘고 줄 때 + 자리 기준으로 다시 그려져 행이 그리는 곡이 바뀔 때
  const children = new MutationObserver(run)
  children.observe(list, { childList: true })
  const keys = new MutationObserver(run)
  keys.observe(list, { subtree: true, attributes: true, attributeFilter: ['data-flip-key'] })
  // 너비가 바뀌어 행 높이가 달라지면 위치만 다시 적는다
  const resize = new ResizeObserver(() => remember(rowsByKey(list)))
  resize.observe(list)
  queueMicrotask(() => remember(rowsByKey(list)))
  onCleanup(() => {
    children.disconnect()
    keys.disconnect()
    resize.disconnect()
  })
}

let quietNext = false
/** 다음 화면 바뀜은 움직이지 않는다 (탭을 밀어 넘길 때: 이미 손가락을 따라 들어왔다) */
export const skipNextPage = () => void (quietNext = true)

/** 화면(경로)이 바뀌었을 때 본문이 살짝 또렷해지게. 본문 안에 position:fixed(크게 보기)가 있어 opacity만 쓴다 */
export function pageIn(main: HTMLElement | null) {
  if (quietNext) return void (quietNext = false)
  play(main, { opacity: [0.4, 1] }, { duration: DUR.fast })
}

const glideEase = bezier(EASE.move)

/**
 * 순간 이동하는 숫자를 짧게 미끄러지며 따라가는 값 (막대 손잡이·채움을 이걸로 그린다).
 * glide(from, to)가 true일 때만 미끄러지고, 아니면 바로 따라간다 (손가락으로 끄는 중, 재생하며 조금씩 늘 때).
 * 미끄러지는 중에 값이 또 바뀌면 같은 끝 시각에 새 값으로 도착한다 (끄는 손가락을 놓치지 않게)
 */
export function createGlide(source: () => number, glide: (from: number, to: number) => boolean, duration = DUR.fast) {
  const [value, setValue] = createSignal(untrack(source))
  let raf = 0
  let from = 0
  let target = 0
  let t0 = 0
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / (duration * 1000))
    setValue(from + (target - from) * glideEase(k))
    raf = k < 1 ? requestAnimationFrame(step) : 0
  }
  createEffect(
    on(
      source,
      (to) => {
        target = to
        if (raf) return
        // 가려진 화면에선 프레임이 멈추므로 바로
        if (reduced() || document.hidden || !glide(value(), to)) return void setValue(to)
        from = value()
        t0 = performance.now()
        raf = requestAnimationFrame(step)
      },
      { defer: true },
    ),
  )
  onCleanup(() => cancelAnimationFrame(raf))
  return value
}

// ---------------------------------------------------------------- 스프링 (손을 뗀 뒤 손가락 속도를 이어받는 움직임)

/**
 * 스프링 성격 (SwiftUI의 .spring(response:bounce:)와 같은 뜻).
 * response: 한 번 출렁이는 데 걸리는 시간(초) — 짧을수록 빠릿. bounce: 0이면 넘치지 않고 멈춤, 0.2~0.3이면 살짝 튕겼다 멈춤
 */
export interface SpringSpec {
  response: number
  bounce: number
}
export const SPRING = {
  /** 손가락을 떠난 시트·크게 보기가 마저 가거나 되돌아갈 때: 넘치지 않고 빠릿하게 (iOS 시트) */
  sheet: { response: 0.36, bounce: 0 },
  /** 툭 튀어나오는 것 (메뉴 시트 열림·맨 위로 버튼): 살짝 커졌다 자리 잡는다 */
  pop: { response: 0.42, bounce: 0.26 },
  /** 손가락을 따라가던 카드가 제자리로 (곡 넘기기 카드·놓친 끌기) */
  snap: { response: 0.32, bounce: 0.14 },
  /** 휴대폰 메뉴 시트가 올라올 때: 살짝 넘쳤다 내려앉는다 */
  menu: { response: 0.44, bounce: 0.16 },
} satisfies Record<string, SpringSpec>

/** 스프링 한 스텝 (반-암시적 오일러, 질량 1). x: 지금 값, v: 속도(단위/초), dt: 초 */
export function springStep(x: number, v: number, to: number, dt: number, s: SpringSpec): [number, number] {
  const k = (2 * Math.PI / s.response) ** 2
  const c = (4 * Math.PI * (1 - Math.min(0.95, Math.max(0, s.bounce)))) / s.response
  const nv = v + (-k * (x - to) - c * v) * dt
  return [x + nv * dt, nv]
}

/** 다 왔는지: 남은 거리·속도가 거리 단위 eps보다 작다 */
const settled = (x: number, v: number, to: number, eps: number) => Math.abs(x - to) < eps && Math.abs(v) < eps * 10

/**
 * 시뮬레이션만 (시험·길이 어림용): 프레임 간격 dt로 끝날 때까지의 값들
 */
export function simulateSpring(from: number, to: number, s: SpringSpec, velocity = 0, dt = 1 / 120, eps = 1e-3): number[] {
  const out: number[] = []
  let x = from
  let v = velocity
  for (let i = 0; i < 2000; i++) {
    ;[x, v] = springStep(x, v, to, dt, s)
    out.push(x)
    if (settled(x, v, to, eps)) break
  }
  return out
}

export interface SpringRun {
  /** 끝났으면 true, 도중에 멈췄으면(다른 움직임·손가락) false */
  done: Promise<boolean>
  stop: () => void
}

/**
 * 값 하나를 스프링으로 to까지 (프레임마다 onUpdate). velocity: 시작 속도(단위/초) — 손가락 속도를 넘긴다.
 * 움직임 줄이기·가려진 화면이면 바로 끝 값. 프레임이 밀려도 튀지 않게 한 스텝은 짧게 잘라 여러 번 돈다.
 * eps: 다 왔다고 볼 거리 (진행도 0~1이면 0.001, 픽셀이면 0.5쯤)
 */
export function springTo(from: number, to: number, o: SpringSpec & { velocity?: number; eps?: number; onUpdate: (x: number) => void }): SpringRun {
  if (reduced() || document.hidden) {
    o.onUpdate(to)
    return { done: Promise.resolve(true), stop: () => {} }
  }
  let x = from
  let v = o.velocity ?? 0
  const eps = o.eps ?? 1e-3
  let raf = 0
  let last = performance.now()
  let finish: (v: boolean) => void = () => {}
  const done = new Promise<boolean>((r) => (finish = r))
  const tick = (now: number) => {
    let left = Math.min(0.064, (now - last) / 1000) // 탭이 잠깐 멈췄다 돌아와도 한 번에 크게 뛰지 않게
    last = now
    while (left > 0) {
      const dt = Math.min(1 / 240, left)
      ;[x, v] = springStep(x, v, to, dt, o)
      left -= dt
    }
    if (settled(x, v, to, eps)) {
      o.onUpdate(to)
      raf = 0
      return finish(true)
    }
    o.onUpdate(x)
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return {
    done,
    stop: () => {
      if (!raf) return
      cancelAnimationFrame(raf)
      raf = 0
      finish(false)
    },
  }
}

/**
 * 스프링을 Motion One에 넘길 곡선으로 (0→1 모양을 미리 계산해 둔 함수 + 다 서는 데 걸리는 시간).
 * bounce가 있으면 1을 살짝 넘었다 돌아온다: 메뉴 시트·버튼이 툭 튀어나와 자리 잡는 움직임
 */
const springCurves = new Map<string, { easing: (t: number) => number; duration: number }>()
export function springEase(s: SpringSpec): { easing: (t: number) => number; duration: number } {
  const key = `${s.response}:${s.bounce}`
  const hit = springCurves.get(key)
  if (hit) return hit
  const dt = 1 / 120
  const xs = [0, ...simulateSpring(0, 1, s, 0, dt, 2e-3)]
  const n = xs.length - 1
  const easing = (t: number) => {
    if (t <= 0) return 0
    if (t >= 1) return 1
    const f = t * n
    const i = Math.floor(f)
    return xs[i]! + (xs[i + 1]! - xs[i]!) * (f - i)
  }
  const out = { easing, duration: n * dt }
  springCurves.set(key, out)
  return out
}

const running = new WeakMap<Element, () => void>()
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * 스크롤을 이동 곡선으로 옮긴다. duration이 0이면 바로 (하던 것도 멈춤).
 * - 사용자가 휠·터치·누르기·키로 손대면 그 자리에서 멈춘다
 * - scroll-snap이 걸린 곳은 움직이는 동안만 붙기를 끈다 (프레임마다 가까운 칸에 붙어 덜컹거리지 않게) → 목표는 붙을 자리로 준다
 */
export function scrollGlide(el: HTMLElement, to: { top?: number; left?: number }, duration: number = DUR.scroll): Promise<void> {
  running.get(el)?.()
  const fromTop = el.scrollTop
  const fromLeft = el.scrollLeft
  const top = to.top === undefined ? fromTop : clamp(to.top, 0, el.scrollHeight - el.clientHeight)
  const left = to.left === undefined ? fromLeft : clamp(to.left, 0, el.scrollWidth - el.clientWidth)
  if (duration <= 0 || reduced() || document.hidden || (Math.abs(top - fromTop) < 1 && Math.abs(left - fromLeft) < 1)) {
    el.scrollTop = top
    el.scrollLeft = left
    return Promise.resolve()
  }
  const snap = el.style.scrollSnapType
  el.style.scrollSnapType = 'none'
  const USER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
  return new Promise((done) => {
    let raf = 0
    const t0 = performance.now()
    const stop = () => {
      cancelAnimationFrame(raf)
      el.style.scrollSnapType = snap
      for (const ev of USER) el.removeEventListener(ev, stop)
      running.delete(el)
      done()
    }
    for (const ev of USER) el.addEventListener(ev, stop, { passive: true })
    running.set(el, stop)
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / (duration * 1000))
      const e = glideEase(k)
      el.scrollTop = fromTop + (top - fromTop) * e
      el.scrollLeft = fromLeft + (left - fromLeft) * e
      if (k < 1) raf = requestAnimationFrame(step)
      else stop()
    }
    raf = requestAnimationFrame(step)
  })
}

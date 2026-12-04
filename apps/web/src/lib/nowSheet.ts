/**
 * 크게 보기(지금 재생 화면)를 여닫는 움직임. 진행도 p 하나로 모두 그린다 (0 = 미니 플레이어, 1 = 화면 가득):
 * - 시트: 미니 플레이어 카드 모양에서 화면 가득으로 자라며 올라온다 (위 끝이 미니 플레이어 위 끝 → 화면 위, 양옆·아래 여백과
 *   모서리가 줄어든다). 처음 조금 동안 또렷해지며 미니 플레이어를 덮는다
 * - 아트: 미니 플레이어의 작은 아트에서 큰 아트 자리로, 시트에 실려 가며 먼저 커진다 (그동안 진짜 아트 둘은 숨기고 대역이 난다)
 * - 뒤 화면: 보던 화면의 복사본이 살짝 작아지고 어두워진다 (iOS 카드 시트처럼). /now는 본문을 비우므로 닫을 때도 복사본이 깔려 있다
 * 손가락이 쥐고 있는 동안은 p가 손가락을 그대로 따라가고, 놓으면 손가락 속도를 이어받은 스프링으로 끝까지 가거나 되돌아간다.
 * 움직이는 중에 다시 잡으면 그 자리에서 멈춰 이어서 쥔다.
 *
 * 폰에서 끊기지 않게 (2026-12): 움직이는 동안엔 transform·opacity·clip-path만 바꾸고, 무거운 일(보던 화면을 내리고 올리는 경로 이동,
 * 시트 그리기)은 움직임 밖으로 뺀다. 경로는 복사본이 덮고 있으면 다 열린 뒤·다 닫힌 뒤에 옮기고, 시트는 미니 플레이어에 손이 닿을 때 미리 그린다.
 * 움직이는 동안 <html data-sheet-moving>: 뒤에 깔린 반투명 막대의 배경 흐림(backdrop-filter)을 끈다 (styles.css)
 *
 * 주소가 기준: 열려 있으면 /now. 버튼·단축키·뒤로 가기·새로 고침·다른 화면으로 가는 링크처럼 주소가 바뀌는 모든 길은
 * installNowSheet의 효과가 받아 같은 움직임으로 열고 닫는다. /now 경로는 아무것도 그리지 않고 (app.tsx), 시트는 #main 밖(NowLayer)에 있다.
 */
import { createEffect, createSignal, on } from 'solid-js'
import { reduced, skipNextPage, SPRING, type SpringRun, springTo } from './motion.ts'
import { snapshotMain } from './tabs.ts'

type State = 'closed' | 'drag' | 'opening' | 'open' | 'closing'

interface Box {
  x: number
  y: number
  w: number
  h: number
  r: number
}
interface Geo {
  /** 시트 높이 (화면) */
  H: number
  /** 미니 플레이어 카드. 없으면 (데스크톱·미니 플레이어가 안 보임) 시트가 아래 끝에서 통째로 올라온다 */
  mini: Box | null
  miniEl: HTMLElement | null
  /** 미니 플레이어 아트 → 큰 아트 (시트가 제자리일 때 자리) */
  from: Box | null
  fromEl: HTMLElement | null
  to: Box | null
  toEl: HTMLElement | null
}
interface Stage {
  el: HTMLElement
  inner: HTMLElement
  dim: HTMLElement
  path: string
  top: number
}

let state: State = 'closed'
const [mounted, setMounted] = createSignal(false)
/** 시트(크게 보기)를 그리는 중인지: 열려 있거나 여닫는 중 */
export const nowMounted = mounted

let layer: HTMLElement | null = null
/** NowLayer가 시트 상자를 넘긴다 (없어지면 null) */
export const setNowLayer = (el: HTMLElement | null) => void (layer = el)

let p = 0
let run: SpringRun | null = null
let geo: Geo | null = null
let ghost: HTMLElement | null = null
let stage: Stage | null = null

let path = () => location.pathname
let goNow = () => {}
let goBack = () => {}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
/** x가 a..b 사이 어디쯤인지 (0~1) */
const seg = (x: number, a: number, b: number) => clamp01((x - a) / (b - a))
/** 빨리 가다 천천히 (아트가 시트보다 먼저 커지게) */
const out2 = (x: number) => 1 - (1 - x) * (1 - x)

// ---------------------------------------------------------------- 뒤 화면 복사본

function takeStage() {
  dropStage()
  const main = document.getElementById('main')
  const shot = snapshotMain()
  if (!main || !shot) return
  const r = main.getBoundingClientRect()
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  el.className = 'now-stage' // 복사본 안의 배경 흐림은 끈다 (styles.css): 줄어드는 동안 매 프레임 다시 흐리게 계산한다
  el.inert = true
  Object.assign(el.style, {
    position: 'fixed',
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
    overflow: 'hidden',
    zIndex: '35',
    pointerEvents: 'none',
    background: '#000',
  })
  const inner = document.createElement('div')
  inner.className = 'pt-safe bg-bg'
  Object.assign(inner.style, { position: 'absolute', inset: '0', overflow: 'hidden', transformOrigin: '50% 0', willChange: 'transform' })
  inner.appendChild(shot.node)
  const dim = document.createElement('div')
  Object.assign(dim.style, { position: 'absolute', inset: '0', background: '#000', opacity: '0' })
  el.append(inner, dim)
  document.body.appendChild(el)
  inner.scrollTop = shot.top
  stage = { el, inner, dim, path: path(), top: shot.top }
}

function dropStage(fadeMs = 0) {
  const s = stage
  stage = null
  if (!s) return
  if (!fadeMs || reduced() || document.hidden) return s.el.remove()
  s.el.style.transition = `opacity ${fadeMs}ms`
  s.el.style.opacity = '0'
  setTimeout(() => s.el.remove(), fadeMs + 30)
}

/** 닫고 난 뒤: 진짜 화면이 같은 자리까지(스크롤 되살리기) 그려지면 복사본을 걷는다. 다른 화면으로 갔으면 바로 */
function settleStage() {
  const s = stage
  if (!s) return
  if (path() !== s.path) return dropStage()
  const main = document.getElementById('main')
  const until = performance.now() + 700
  const check = () => {
    if (stage !== s) return
    const landed =
      !!main &&
      main.childElementCount > 0 &&
      (Math.abs(main.scrollTop - s.top) < 2 || main.scrollTop >= main.scrollHeight - main.clientHeight - 1)
    if (landed || performance.now() > until) dropStage(120)
    else requestAnimationFrame(check)
  }
  requestAnimationFrame(check)
  setTimeout(() => stage === s && dropStage(), 1000) // 가려진 탭은 프레임이 멈춘다
}

// ---------------------------------------------------------------- 자리 재기 · 아트 대역

function boxOf(el: Element | null | undefined): Box | null {
  if (!el) return null
  const b = el.getBoundingClientRect()
  if (b.width < 1 || b.height < 1) return null
  return { x: b.left, y: b.top, w: b.width, h: b.height, r: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 }
}

function measure(): Geo {
  const H = layer?.offsetHeight || innerHeight
  const miniEl = document.querySelector<HTMLElement>('[data-mini-card]')
  const mini = boxOf(miniEl)
  const fromEl = mini ? (miniEl?.firstElementChild as HTMLElement | null) : null
  let toEl: HTMLElement | null = null
  let to: Box | null = null
  if (layer) {
    // 큰 아트는 시트가 제자리일 때 자리로 잰다
    const keep = [layer.style.transform, layer.style.clipPath] as const
    layer.style.transform = 'none'
    layer.style.clipPath = 'none'
    toEl = layer.querySelector<HTMLElement>('[data-now-art] > div')
    to = boxOf(toEl)
    layer.style.transform = keep[0]
    layer.style.clipPath = keep[1]
  }
  return { H, mini, miniEl: mini ? miniEl : null, from: boxOf(fromEl), fromEl, to, toEl: to ? toEl : null }
}

/**
 * 날아가는 아트: 이미 받아 둔 작은 아트를 깔고, 큰 아트가 받아져 있으면 위에 덮는다.
 * 크기는 큰 아트 자리로 고정하고 transform(이동·확대)으로만 움직인다: 폭·높이·그림자를 매 프레임 바꾸면 매번 다시 그린다.
 * 그림자는 따로 한 겹(처음 한 번 그림)을 두고 opacity로만 짙어진다
 */
interface Ghost {
  el: HTMLElement
  clip: HTMLElement
  shadow: HTMLElement
}
let ghostParts: Ghost | null = null

function makeGhost() {
  dropGhost()
  const g = geo
  if (!g?.from || !g.to || reduced()) return
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  Object.assign(el.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: `${g.to.w}px`,
    height: `${g.to.h}px`,
    zIndex: '41',
    pointerEvents: 'none',
    transformOrigin: '0 0',
    willChange: 'transform',
  })
  const shadow = document.createElement('div')
  Object.assign(shadow.style, { position: 'absolute', inset: '0', borderRadius: `${g.to.r}px`, boxShadow: '0 24px 48px -12px rgba(0,0,0,0.6)', opacity: '0' })
  const clip = document.createElement('div')
  clip.className = 'bg-raise'
  Object.assign(clip.style, { position: 'absolute', inset: '0', overflow: 'hidden' })
  for (const img of [g.fromEl?.querySelector('img'), g.toEl?.querySelector('img')]) {
    const src = img?.currentSrc || img?.src
    if (!src) continue
    const c = document.createElement('img')
    c.alt = ''
    c.src = src
    c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover'
    c.onerror = () => c.remove()
    clip.appendChild(c)
  }
  el.append(shadow, clip)
  document.body.appendChild(el)
  ghost = el
  ghostParts = { el, clip, shadow }
  if (g.fromEl) g.fromEl.style.visibility = 'hidden'
  if (g.toEl) g.toEl.style.visibility = 'hidden'
}

function dropGhost() {
  ghost?.remove()
  ghost = null
  ghostParts = null
}

// ---------------------------------------------------------------- 그리기

function paint(v: number) {
  p = v
  const g = geo
  if (!layer || !g) return
  const q = clamp01(v)
  const T = g.mini ? g.mini.y : g.H
  const y = (1 - q) * T
  layer.style.transform = y > 0.01 ? `translate3d(0,${y}px,0)` : ''
  if (g.mini) {
    // 미니 카드 모양에서 화면 가득으로: 아래 끝이 먼저 화면 밖으로 빠지고, 양옆 여백과 모서리는 마지막까지 조금 남는다
    const side = g.mini.x * (1 - out2(seg(q, 0, 0.6)))
    const bottom = Math.max(0, g.H - g.mini.h) * (1 - out2(seg(q, 0, 0.5)))
    const r = g.mini.r * (1 - seg(q, 0.75, 1))
    layer.style.clipPath = q < 1 ? `inset(0px ${side}px ${bottom}px ${side}px round ${r}px)` : ''
    // 미니 플레이어 글자와 시트 머리가 겹쳐 보이는 때를 짧게: 미니는 빨리 빠지고 시트는 빨리 또렷해진다
    layer.style.opacity = String(seg(q, 0, 0.22))
    if (g.miniEl) g.miniEl.style.opacity = String(1 - seg(q, 0, 0.12))
  } else layer.style.opacity = ''

  const gp = ghostParts
  if (gp && g.from && g.to) {
    // 시트 안 자리끼리 섞고 시트가 내려가 있는 만큼 더한다 → 아트가 시트에 실려 가며 커진다
    const e = out2(q)
    const fy = g.mini ? g.from.y - g.mini.y : g.from.y
    const x = g.from.x + (g.to.x - g.from.x) * e
    const top = y + fy + (g.to.y - fy) * e
    const sx = (g.from.w + (g.to.w - g.from.w) * e) / g.to.w
    const sy = (g.from.h + (g.to.h - g.from.h) * e) / g.to.h
    gp.el.style.transform = `translate3d(${x}px,${top}px,0) scale(${sx},${sy})`
    // 확대와 같이 모서리도 줄어드니, 보이는 둥글기가 작은 아트 → 큰 아트가 되도록 되돌려 준다
    gp.clip.style.borderRadius = `${((g.from.r + (g.to.r - g.from.r) * e) / Math.max(sx, 0.01)).toFixed(2)}px`
    gp.shadow.style.opacity = e.toFixed(3)
  }

  if (stage && g.mini) {
    stage.inner.style.transform = `translate3d(0,${(q * 6).toFixed(2)}px,0) scale(${1 - 0.06 * q})`
    stage.inner.style.borderRadius = `${14 * q}px`
    stage.dim.style.opacity = String(0.5 * q)
  }
}

/** 움직이는 동안 (styles.css가 배경 흐림을 끈다). 시트는 따로 한 겹으로 둬서 움직임이 다시 그리기 없이 합성만 되게 */
function moving(on: boolean) {
  document.documentElement.toggleAttribute('data-sheet-moving', on)
  if (layer) layer.style.willChange = on ? 'transform, opacity, clip-path' : ''
}

/** 움직임이 끝나면 대역·숨김을 걷고 시트를 제 모습으로 */
function clearPaint() {
  moving(false)
  if (layer) {
    layer.style.transform = ''
    layer.style.clipPath = ''
    layer.style.opacity = ''
  }
  if (geo?.miniEl) geo.miniEl.style.opacity = ''
  if (geo?.fromEl) geo.fromEl.style.visibility = ''
  if (geo?.toEl) geo.toEl.style.visibility = ''
  dropGhost()
}

// ---------------------------------------------------------------- 상태

/** 닫혀 있던 시트를 그릴 준비: 뒤 화면 복사본 → 시트 → 자리 재기 → 아트 대역 */
function prepareOpen(withStage: boolean) {
  cancelPremount()
  if (withStage && path() !== '/now') takeStage()
  setMounted(true) // NowLayer가 그 자리에서 그린다 (layer가 생긴다). 손이 닿을 때 미리 그려 뒀으면 이미 있다
  p = 0
  const ready = () => {
    if (!mounted()) return
    if (layer) layer.style.visibility = ''
    moving(true)
    geo = measure()
    makeGhost()
    paint(p)
  }
  // Solid 효과 안에서 부르면 조금 뒤에 그려진다. 그동안 시트는 투명하게 시작한다 (NowLayer)
  if (layer) ready()
  else queueMicrotask(ready)
}

/** 열려 있던 시트를 움직일 준비 (닫기 끌기·닫기 버튼·뒤로 가기) */
function prepareClose() {
  moving(true)
  geo = measure()
  makeGhost()
  paint(1)
}

function settle(target: 0 | 1, velocity = 0) {
  run?.stop()
  state = target ? 'opening' : 'closing'
  // 경로를 옮기면 보던 화면을 통째로 내리거나(열기) 다시 그린다(닫기): 폰에선 그동안 움직임이 몇 프레임씩 멈춘다.
  // 복사본이 본문을 덮고 있으면 움직임이 끝난 뒤에 옮긴다. 복사본이 없으면(주소로 바로 연 크게 보기) 닫을 때 진짜 화면이 바로 깔려야 해서 먼저
  const later = !!stage
  if (target === 1 && path() !== '/now' && !later) goNow()
  if (target === 0 && path() === '/now' && !later) goBack()
  const r = springTo(p, target, { ...SPRING.sheet, velocity, eps: 1e-3, onUpdate: paint })
  run = r
  void r.done.then((done) => {
    if (!done || run !== r) return
    run = null
    if (target) {
      state = 'open'
      clearPaint()
      if (path() !== '/now') goNow()
    } else {
      state = 'closed'
      setMounted(false)
      clearPaint()
      geo = null
      if (path() === '/now') {
        if (stage) skipNextPage() // 복사본이 덮고 있다: 본문이 또렷해지는 움직임은 안 보인다
        goBack()
      }
      afterPath(settleStage)
    }
  })
}

/** 주소가 /now에서 벗어난 뒤에 (뒤로 가기는 한 박자 늦게 바뀐다) */
function afterPath(fn: () => void) {
  const until = performance.now() + 500
  const check = () => (path() !== '/now' || performance.now() > until ? fn() : requestAnimationFrame(check))
  check()
}

// ---------------------------------------------------------------- 미리 그리기

/** 미니 플레이어에 손이 닿으면 시트를 미리 그려 둔다 (보이지 않게, 눌리지 않게): 끌기·누르기가 시작될 때 그리느라 첫 프레임이 늦지 않게 */
let premountTimer = 0
function premount() {
  cancelPremount()
  if (state !== 'closed' || mounted() || reduced()) return
  setMounted(true)
  if (layer) layer.style.visibility = 'hidden'
}
/** 손을 뗐는데 열리지 않았으면 조금 뒤 걷는다 (누르기의 click은 touchend 뒤에 온다) */
function armPremount() {
  clearTimeout(premountTimer)
  premountTimer = window.setTimeout(() => {
    if (state === 'closed' && mounted()) setMounted(false)
  }, 800)
}
function cancelPremount() {
  clearTimeout(premountTimer)
}

/** 열리는 중인지: 주소는 다 열린 뒤에 /now가 되니, 그 사이 닫기 키(F·Esc)는 이걸로 본다 */
export const nowOpening = () => state === 'opening'

/** 크게 보기 열기 (미니 플레이어 누르기·하단 막대 버튼·F) */
export function openNow() {
  if (state === 'open' || state === 'opening' || state === 'drag') return
  if (state === 'closed') prepareOpen(true)
  settle(1)
}

/** 크게 보기 닫기 (▾ 버튼). 연 화면으로 돌아간다 */
export function closeNow() {
  if (state === 'closed' || state === 'closing' || state === 'drag') return
  if (state === 'open') prepareClose()
  settle(0)
}

/** 주소가 바뀌면 그에 맞게 열고 닫는다 (Root에서 한 번). 시트를 연 다른 길(뒤로 가기·Esc·링크·새로 고침)도 같은 움직임으로 */
export function installNowSheet(o: { path: () => string; open: () => void; back: () => void }) {
  path = o.path
  goNow = o.open
  goBack = o.back
  createEffect(
    on(o.path, (to) =>
      queueMicrotask(() => {
        if (to === '/now') {
          if (state === 'closed') {
            prepareOpen(false)
            settle(1)
          } else if (state === 'closing') settle(1)
        } else if (state === 'open' || state === 'opening') {
          // 다른 화면으로 가면 그 화면이 이미 뒤에 그려지고 있다: 복사본은 걷는다
          if (stage && stage.path !== to) dropStage()
          if (state === 'open') prepareClose()
          settle(0)
        }
      }),
    ),
  )
  // 화면 크기가 바뀌면 복사본의 자리가 어긋난다
  addEventListener('resize', () => state === 'open' && dropStage())
}

// ---------------------------------------------------------------- 손가락

/** 시트 안에서 스크롤이 내려가 있는 목록(가사·다음 곡) 위에서 시작했는지: 그땐 목록 스크롤 */
function scrolledAbove(n: Element | null, stop: Element) {
  for (; n && n !== stop; n = n.parentElement) if (n.scrollTop > 0) return true
  return false
}

/**
 * 세로로 쥐기. 미니 플레이어 카드는 위로 밀어 열고, 시트는 아래로 끌어 닫는다 (가로는 곡 넘기기에 둔다).
 * 놓을 때 마지막 0.1초 속도가 빠르면 그 방향으로, 아니면 조금만 끌어도(15%) 마음먹은 쪽으로 간다
 */
function grab(el: HTMLElement, from: 'mini' | 'sheet') {
  let sx = 0
  let sy = 0
  let p0 = 0
  /** 손을 놓았을 때 별일 없으면 갈 쪽: 미니에서 시작 = 열기, 시트에서 = 닫기, 움직이던 걸 잡았으면 가던 쪽 */
  let aim: 0 | 1 = 1
  let mode: 'idle' | 'maybe' | 'drag' = 'idle'
  let samples: [number, number][] = []
  let swallow = false
  const span = () => (geo?.mini ? geo.mini.y : (geo?.H ?? innerHeight))

  el.addEventListener(
    'touchstart',
    (e) => {
      mode = 'idle'
      swallow = false
      const t = e.touches[0]
      if (e.touches.length !== 1 || !t) return
      const target = e.target as Element
      if (target.closest('input, [data-no-swipe]')) return
      if (from === 'mini' ? state !== 'closed' : state === 'closed' || state === 'drag') return
      if (from === 'sheet' && state === 'open' && scrolledAbove(target, el)) return
      sx = t.clientX
      sy = t.clientY
      samples = [[performance.now(), t.clientY]]
      // 카드 안의 버튼(재생·좋아요·다음 곡)을 누르는 건 열기가 아니다
      if (from === 'mini' && !(target.closest('button, a') && target.closest('button, a') !== el)) premount()
      if (state === 'opening' || state === 'closing') {
        // 움직이는 중에 잡았다: 그 자리에서 멈추고 바로 쥔다
        aim = state === 'opening' ? 1 : 0
        run?.stop()
        run = null
        state = 'drag'
        mode = 'drag'
        p0 = p
        return
      }
      mode = 'maybe'
    },
    { passive: true },
  )
  el.addEventListener(
    'touchmove',
    (e) => {
      if (mode === 'idle') return
      const t = e.touches[0]
      if (!t) return
      if (mode === 'maybe') {
        const dx = t.clientX - sx
        const dy = t.clientY - sy
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
        if (Math.abs(dx) >= Math.abs(dy) || (from === 'mini' ? dy > 0 : dy < 0)) return void (mode = 'idle')
        if (from === 'mini') {
          aim = 1
          prepareOpen(true)
        } else {
          aim = 0
          prepareClose()
        }
        state = 'drag'
        mode = 'drag'
        p0 = p
        // 처음 닿은 자리부터 센다 (움직임이 몰려서 한 번에 오면 판정할 때 이미 많이 가 있다)
      }
      if (e.cancelable) e.preventDefault()
      swallow = true
      const now = performance.now()
      samples.push([now, t.clientY])
      while (samples.length > 2 && now - samples[0]![0] > 100) samples.shift()
      paint(clamp01(p0 - (t.clientY - sy) / span()))
    },
    { passive: false },
  )
  const end = (cancelled: boolean) => {
    if (from === 'mini' && state === 'closed') armPremount()
    if (mode !== 'drag') return void (mode = 'idle')
    mode = 'idle'
    let v = 0 // px/ms, + = 아래로
    const a = samples[0]
    const b = samples.at(-1)
    if (!cancelled && a && b && b[0] - a[0] > 0 && performance.now() - b[0] < 120) v = (b[1] - a[1]) / (b[0] - a[0])
    const target: 0 | 1 = Math.abs(v) > 0.3 ? (v < 0 ? 1 : 0) : aim === 1 ? (p > 0.15 ? 1 : 0) : p < 0.85 ? 0 : 1
    settle(target, (-v * 1000) / span())
  }
  el.addEventListener(
    'touchend',
    (e) => {
      const dragged = mode === 'drag' && swallow
      end(false)
      if (dragged) e.preventDefault() // 끌었으면 뒤따르는 click(열기·버튼)은 없던 걸로
    },
    { passive: false },
  )
  el.addEventListener('touchcancel', () => end(true), { passive: true })
  el.addEventListener('click', (e) => swallow && (e.preventDefault(), e.stopPropagation(), (swallow = false)), true)
}

export const grabMini = (el: HTMLElement) => grab(el, 'mini')
export const grabSheet = (el: HTMLElement) => grab(el, 'sheet')

/** 개발용: 진행도를 손으로 맞춰 본다 (window.__now(0.5)). 열려 있지 않으면 미니 플레이어에서 시작 */
if (import.meta.env.DEV) {
  ;(window as unknown as { __now: (v: number | 'open' | 'close') => void }).__now = (v) => {
    if (v === 'open') return state === 'drag' ? settle(1) : openNow()
    if (v === 'close') return state === 'drag' ? settle(0) : closeNow()
    if (state === 'closed') prepareOpen(true)
    else if (state === 'open') prepareClose()
    run?.stop()
    state = 'drag'
    queueMicrotask(() => paint(v))
  }
}

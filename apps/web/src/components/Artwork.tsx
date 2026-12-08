import Disc3 from 'lucide-solid/icons/disc-3'
import { batch, createEffect, createSignal, For, on, Show } from 'solid-js'
import { EASE, fadeAway, play, revealOnLoad, swapMotion } from '../lib/motion.ts'
import { offline } from '../lib/net.ts'

/** YouTube 곡의 아트 = 영상 썸네일 (서버 sources/youtube-song.ts). 작은 자리엔 320x180(mqdefault)이면 충분 */
const YT_THUMB = /^(https:\/\/i\.ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\/)[a-z0-9_]+\.jpg$/

/** 앨범 아트. 이미지가 없거나 실패하면 차분한 자리표시 */
/**
 * iTunes CDN은 경로의 크기만 바꾸면 작은 이미지를 준다 → 목록에선 작게.
 * 오프라인이면 원래 주소 그대로: 저장한 곡의 아트는 그 주소로 받아 뒀다 (lib/offline/sync.ts, 서비스 워커가 캐시에서 준다)
 */
export const artUrl = (u: string, size?: number) =>
  !size || offline() ? u : YT_THUMB.test(u) ? (size <= 200 ? u.replace(YT_THUMB, '$1mqdefault.jpg') : u) : u.replace(/\/\d+x\d+bb\.jpg$/, `/${size}x${size}bb.jpg`)

const warmed = new Set<string>()
/** 곧 보일 아트를 미리 받아 둔다 (옆 탭 미리 받기: 넘어갔을 때 그림이 뒤늦게 뜨지 않게) */
export function warmArt(urls: (string | null | undefined)[], size: number) {
  for (const u of urls) {
    if (!u) continue
    const src = artUrl(u, size)
    if (warmed.has(src)) continue
    warmed.add(src)
    const img = new Image()
    img.decoding = 'async'
    img.src = src
  }
}

/**
 * fade: 그림이 바뀌면(곡이 바뀜) 새 그림을 다 받아 풀어 둔 뒤 옛 그림 한 장을 위에 겹쳐 투명하게 한다.
 * 움직이는 건 그 한 장의 opacity뿐이고 새 그림은 밑에 이미 다 그려져 있다 (둘 다 반투명해지는 순간 어두워지지 않게)
 */
export function Artwork(p: { url: string | null | undefined; class?: string; rounded?: string; size?: number; fade?: boolean }) {
  const [failed, setFailed] = createSignal(false)
  const want = () => {
    const u = p.url
    if (!u) return null
    return artUrl(u, p.size)
  }
  const [shown, setShown] = createSignal(want())
  let box: HTMLDivElement | undefined
  let img: HTMLImageElement | undefined
  let seq = 0

  const swapTo = (next: string | null) => {
    const cur = img
    if (box && cur?.isConnected && cur.complete && cur.naturalWidth > 0 && swapMotion()) {
      box.querySelector('[data-art-ghost]')?.remove()
      const g = cur.cloneNode() as HTMLImageElement
      g.dataset.artGhost = ''
      g.removeAttribute('loading')
      g.removeAttribute('decoding') // 이미 풀어 둔 옛 그림: 한 프레임도 늦지 않게 바로 그린다
      g.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none'
      box.appendChild(g)
      fadeAway(g, { opacity: [1, 0] }, { duration: 0.45, easing: EASE.move })
    }
    batch(() => {
      setFailed(false)
      setShown(next)
    })
    // 기다리다 그냥 바꾼 경우(느린 망): 새 그림이 오면 살짝 또렷해지게
    const el = img
    if (el && next && !el.complete) {
      el.style.opacity = '0'
      el.addEventListener('load', () => (play(el, { opacity: [0, 1] }) ? undefined : (el.style.opacity = '')), { once: true })
    }
  }

  createEffect(
    on(
      want,
      (next) => {
        const n = ++seq
        if (!p.fade) {
          return batch(() => {
            setFailed(false)
            setShown(next)
          })
        }
        if (!next) return swapTo(null) // 새 곡엔 아트가 없음: 옛 그림만 걷어 낸다
        const pre = new Image()
        pre.decoding = 'async'
        pre.src = next
        // 늦어도 이만큼만 기다린다: 느린 망에서 옛 곡 아트가 오래 남지 않게
        const go = () => n === seq && swapTo(next)
        void Promise.race([pre.decode(), new Promise((r) => setTimeout(r, 1500))]).then(go, go)
      },
      { defer: true },
    ),
  )

  return (
    <div ref={box} class={`relative shrink-0 overflow-hidden bg-raise ${p.rounded ?? 'rounded-md'} ${p.class ?? 'size-12'}`}>
      <Show
        when={shown() && !failed()}
        fallback={
          <div class="flex size-full items-center justify-center text-faint">
            <Disc3 class="size-1/2 max-h-10 max-w-10" stroke-width={1.5} />
          </div>
        }
      >
        <img
          ref={(el) => {
            img = el
            revealOnLoad(el)
          }}
          src={shown()!}
          alt=""
          class="size-full object-cover"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      </Show>
    </div>
  )
}

/** 플레이리스트 커버: 아트워크 4개 모자이크 (1~3개면 첫 장) */
export function Mosaic(p: { urls: string[]; class?: string; rounded?: string }) {
  return (
    <Show when={p.urls.length >= 4} fallback={<Artwork url={p.urls[0]} class={p.class} rounded={p.rounded} />}>
      <div class={`grid shrink-0 grid-cols-2 overflow-hidden bg-raise ${p.rounded ?? 'rounded-md'} ${p.class ?? 'size-12'}`}>
        <For each={p.urls.slice(0, 4)}>{(u) => <img ref={revealOnLoad} src={offline() ? u : u.replace(/\/\d+x\d+bb\.jpg$/, '/300x300bb.jpg')} alt="" class="size-full object-cover" loading="lazy" decoding="async" />}</For>
      </div>
    </Show>
  )
}

/**
 * 흐린 앨범 아트 배경 (크게 보기). 작은 아트를 48px 캔버스에 한 번 흐리게 그려 두고 CSS로 늘린다 (늘리면 저절로 부드럽게 번진다).
 * 화면 가득한 큰 아트에 CSS blur를 걸면 폰에선 시트가 움직이는 매 프레임 다시 흐리게 계산해 끊겼다 (2026-12)
 */
const BLUR_PX = 48
const blurred = new Map<string, HTMLCanvasElement>()

function blurredOf(url: string, done: (c: HTMLCanvasElement) => void) {
  const hit = blurred.get(url)
  if (hit) return done(hit)
  const img = new Image()
  img.decoding = 'async'
  img.onload = () => {
    // 가운데 정사각형만 (YouTube 썸네일은 16:9)
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    const sx = (img.naturalWidth - side) / 2
    const sy = (img.naturalHeight - side) / 2
    // 반씩 줄여 가며 평균을 내 8px까지 (한 번에 줄이면 몇 점만 집어 와 자글거린다). 캔버스 blur 필터는 쓰지 않는다:
    // iOS 시뮬레이터의 Safari에선 filter 속성을 받아 주고도 흐려지지 않아 줄무늬가 남았다 (지원 여부를 믿을 수 없다)
    let size = 128
    let cur = document.createElement('canvas')
    cur.width = cur.height = size
    cur.getContext('2d')?.drawImage(img, sx, sy, side, side, 0, 0, size, size)
    while (size > 8) {
      size /= 2
      const next = document.createElement('canvas')
      next.width = next.height = size
      next.getContext('2d')?.drawImage(cur, 0, 0, size, size)
      cur = next
    }
    // 8px → 48px로 늘리면 부드럽게 번진다 (화면에선 CSS가 한 번 더 늘린다).
    // 색은 예전(CSS blur + saturate)처럼 조금 짙고 밝게: 필터가 되는 브라우저만, 안 되면 그대로
    const c = document.createElement('canvas')
    c.width = c.height = BLUR_PX
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.filter = 'saturate(1.6) brightness(1.2)'
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(cur, 0, 0, BLUR_PX, BLUR_PX)
    if (blurred.size >= 8) blurred.delete(blurred.keys().next().value!)
    blurred.set(url, c)
    done(c)
  }
  img.src = artUrl(url, 120) // 미니 플레이어가 이미 받아 둔 크기
}

/** 곡이 바뀌면 미리 만들어 둔다: 크게 보기를 열 때 배경이 늦게 뜨지 않게 */
export function warmBlurredArt(url: string | null | undefined) {
  if (url) blurredOf(url, () => {})
}

/**
 * 곡이 바뀌면 두 장을 번갈아 쓴다: 뒤 장에 새 그림을 그리고 위로 올려 또렷해지게 (opacity만). class는 감싸는 상자에
 */
export function BlurredArt(p: { url: string | null | undefined; class?: string }) {
  const layers: HTMLCanvasElement[] = []
  let front: HTMLCanvasElement | null = null
  createEffect(() => {
    const u = p.url
    if (!u) return
    blurredOf(u, (src) => {
      if (p.url !== u || layers.length < 2) return
      const back = front === layers[0] ? layers[1]! : layers[0]!
      back.getContext('2d')?.drawImage(src, 0, 0)
      const old = front
      front = back
      back.style.zIndex = '1'
      if (old) old.style.zIndex = '0'
      const show = () => {
        back.style.opacity = '1'
        if (old && front === back) old.style.opacity = '0'
      }
      if (!old || !swapMotion()) return show()
      const a = play(back, { opacity: [0, 1] }, { duration: 0.6, easing: EASE.move })
      if (!a) return show()
      void a.finished.then(() => front === back && show(), () => {})
    })
  })
  const canvas = () => (
    <canvas ref={(el) => layers.push(el)} width={BLUR_PX} height={BLUR_PX} class="absolute inset-0 size-full object-cover" style={{ opacity: 0 }} />
  )
  return (
    <div aria-hidden="true" class={p.class}>
      {canvas()}
      {canvas()}
    </div>
  )
}

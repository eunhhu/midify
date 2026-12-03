import Disc3 from 'lucide-solid/icons/disc-3'
import { createSignal, For, Show } from 'solid-js'
import { revealOnLoad } from '../lib/motion.ts'

/** 앨범 아트. 이미지가 없거나 실패하면 차분한 자리표시 */
/** iTunes CDN은 경로의 크기만 바꾸면 작은 이미지를 준다 → 목록에선 작게 */
export const artUrl = (u: string, size?: number) => (size ? u.replace(/\/\d+x\d+bb\.jpg$/, `/${size}x${size}bb.jpg`) : u)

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

export function Artwork(p: { url: string | null | undefined; class?: string; rounded?: string; size?: number }) {
  const [failed, setFailed] = createSignal(false)
  const src = () => {
    const u = p.url
    if (!u) return null
    return artUrl(u, p.size)
  }
  return (
    <div class={`relative shrink-0 overflow-hidden bg-raise ${p.rounded ?? 'rounded-md'} ${p.class ?? 'size-12'}`}>
      <Show
        when={src() && !failed()}
        fallback={
          <div class="flex size-full items-center justify-center text-faint">
            <Disc3 class="size-1/2 max-h-10 max-w-10" stroke-width={1.5} />
          </div>
        }
      >
        <img ref={revealOnLoad} src={src()!} alt="" class="size-full object-cover" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      </Show>
    </div>
  )
}

/** 플레이리스트 커버: 아트워크 4개 모자이크 (1~3개면 첫 장) */
export function Mosaic(p: { urls: string[]; class?: string; rounded?: string }) {
  return (
    <Show when={p.urls.length >= 4} fallback={<Artwork url={p.urls[0]} class={p.class} rounded={p.rounded} />}>
      <div class={`grid shrink-0 grid-cols-2 overflow-hidden bg-raise ${p.rounded ?? 'rounded-md'} ${p.class ?? 'size-12'}`}>
        <For each={p.urls.slice(0, 4)}>{(u) => <img ref={revealOnLoad} src={u.replace(/\/\d+x\d+bb\.jpg$/, '/300x300bb.jpg')} alt="" class="size-full object-cover" loading="lazy" />}</For>
      </div>
    </Show>
  )
}

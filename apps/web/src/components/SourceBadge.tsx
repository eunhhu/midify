/**
 * YouTube에서 가져온 곡 표시 (설정 '유튜브 소스 사용'으로 검색에 섞여 나온 곡).
 * iTunes 곡과 똑같이 큐·좋아요·플레이리스트에 쓰지만, 이름·아트가 영상 제목·썸네일에서 왔고 아티스트·앨범 화면이 없다.
 * 곡 키(itunesId 칸)가 음수면 YouTube 곡이거나 회원이 올린 곡이다 (서버 library/tracks.ts) — 둘 다 아티스트·앨범 화면이 없다
 */
import { tr } from '../lib/i18n.ts'
type T = { source?: string | null; itunesId: number }
export const fromUpload = (t: T) => t.source === 'upload'
export const fromYoutube = (t: T) => t.source === 'youtube' || (t.itunesId < 0 && !fromUpload(t))
/** iTunes 카탈로그에 없는 곡: 아티스트·앨범 화면으로 갈 수 없다 */
export const noCatalog = (t: T) => t.itunesId < 0

/** 출처 뱃지: YouTube 곡이면 YouTube, 올린 곡이면 '올린 곡'. iTunes 곡은 없음 */
export function SourceBadge(p: { track: T; class?: string }) {
  return fromUpload(p.track) ? <UploadBadge class={p.class} /> : fromYoutube(p.track) ? <YoutubeBadge class={p.class} /> : null
}

export function UploadBadge(p: { class?: string }) {
  return (
    <span
      class={`inline-flex shrink-0 items-center rounded-[4px] px-1 py-[2px] align-middle text-[10px] leading-none font-semibold text-accent ring-1 ring-accent/40 ring-inset ${p.class ?? ''}`}
      title={tr('upload.badgeTitle')}
      data-testid="upload-badge"
    >
      {tr('upload.badge')}
    </span>
  )
}

export function YoutubeBadge(p: { class?: string }) {
  return (
    <span
      class={`inline-flex shrink-0 items-center rounded-[4px] px-1 py-[2px] align-middle text-[10px] leading-none font-semibold text-dim ring-1 ring-white/20 ring-inset ${p.class ?? ''}`}
      title={tr('track.youtube')}
      data-testid="youtube-badge"
    >
      YouTube
    </span>
  )
}

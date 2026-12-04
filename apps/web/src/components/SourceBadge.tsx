/**
 * YouTube에서 가져온 곡 표시 (설정 '유튜브 소스 사용'으로 검색에 섞여 나온 곡).
 * iTunes 곡과 똑같이 큐·좋아요·플레이리스트에 쓰지만, 이름·아트가 영상 제목·썸네일에서 왔고 아티스트·앨범 화면이 없다.
 * 곡 키(itunesId 칸)가 음수면 YouTube 곡이다 (서버 library/tracks.ts)
 */
export const fromYoutube = (t: { source?: string | null; itunesId: number }) => t.source === 'youtube' || t.itunesId < 0

export function YoutubeBadge(p: { class?: string }) {
  return (
    <span
      class={`inline-flex shrink-0 items-center rounded-[4px] px-1 py-[2px] align-middle text-[10px] leading-none font-semibold text-dim ring-1 ring-white/20 ring-inset ${p.class ?? ''}`}
      title="YouTube에서 가져온 곡 (이름은 영상 제목에서)"
      data-testid="youtube-badge"
    >
      YouTube
    </span>
  )
}

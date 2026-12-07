/**
 * YouTube Music '관련 항목'의 비슷한 아티스트 (키·로그인 없음, youtubei.js).
 *
 * 로그아웃 상태의 YouTube Music은 라디오(다음 곡 목록)를 지금 곡 하나만 주지만(2026-12 확인),
 * 곡의 '관련 항목' 탭(getRelated)은 준다: 추천 재생목록 · 비슷한 아티스트 · 그 아티스트의 앨범.
 * 그중 비슷한 아티스트만 추천(discover/recommend.ts)에 쓴다 — 장르·분위기가 가까운 가수들이다
 * (아이유 '라일락' → AKMU · 태연 · 볼빨간사춘기 …).
 *
 * youtube.ts와 따로 둔 건 테스트가 youtube.ts를 모듈째 가짜로 바꾸기 때문이다 (여기선 yt()만 빌려 쓴다).
 */
import { TtlCache } from './http.ts'
import { yt } from './youtube.ts'

/** 비슷한 아티스트는 잘 안 바뀐다: 영상마다 일주일 */
const cache = new TtlCache<string[]>(7 * 24 * 60 * 60_000, 3000)
const inflight = new Map<string, Promise<string[]>>()

/** 영상(곡) → 비슷한 아티스트 이름들 (관련도 순). 막히거나 형식이 바뀌면 빈 목록 */
export function relatedArtists(videoId: string): Promise<string[]> {
  const hit = cache.get(videoId)
  if (hit) return Promise.resolve(hit)
  const running = inflight.get(videoId)
  if (running) return running
  const p = (async () => {
    try {
      const names = artistsOf(await (await yt()).music.getRelated(videoId))
      cache.set(videoId, names)
      return names
    } catch (e) {
      // 잠깐만 기억한다: 막혀 있는 동안 추천할 때마다 기다리지 않게
      cache.set(videoId, [], 30 * 60_000)
      console.warn('[ytmusic] related failed:', e instanceof Error ? e.message : e)
      return []
    }
  })().finally(() => inflight.delete(videoId))
  inflight.set(videoId, p)
  return p
}

/** 관련 항목 → 아티스트 이름. 선반 제목('비슷한 아티스트')은 언어마다 달라서 항목 종류로 고른다 */
export function artistsOf(related: unknown): string[] {
  const out: string[] = []
  // biome-ignore lint: 라이브러리 타입보다 응답이 앞서 바뀌는 부분이라 any로 읽는다
  for (const shelf of (related as any)?.contents ?? []) {
    for (const item of shelf?.contents ?? []) {
      if (item?.item_type !== 'artist') continue
      const name: string | undefined = item.title?.toString?.()?.trim()
      if (name && !out.includes(name)) out.push(name)
    }
  }
  return out.slice(0, 10)
}

/** 'AKMU (악뮤)' → ['AKMU', '악뮤'], '태연' → ['태연']. YouTube Music은 두 표기를 괄호로 같이 쓴다 */
export function nameVariants(name: string): string[] {
  const m = name.match(/^(.+?)\s*\(([^)]+)\)\s*$/)
  return [...new Set((m ? [m[1]!, m[2]!] : [name]).map((s) => s.trim()).filter(Boolean))]
}

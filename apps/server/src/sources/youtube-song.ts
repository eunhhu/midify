/**
 * YouTube 검색 결과 → 곡 (설정 '유튜브 소스 사용'). 외부 요청 없는 순수 함수만 둔다
 * (테스트는 youtube.ts를 모듈째 가짜로 바꾸므로, 여기 둬야 진짜 규칙으로 돈다).
 *
 * 영상 제목은 제각각이라 최선을 다해 다듬기만 한다: '[MV] IU(아이유)_LILAC(라일락)', 'IU - Lilac (Official Audio)',
 * '라일락 (LILAC) - 아이유 (IU) [뮤직뱅크/Music Bank] | KBS 210326 방송' …
 * 그래서 화면에선 YouTube 곡에 뱃지를 붙여 iTunes(정본) 곡과 구분한다.
 */
import type { Candidate } from '../match/score.ts'
import { normalize } from '../match/score.ts'

export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/

/** 검색 결과 한 건: 매칭 후보 + 썸네일 (YouTube 곡의 아트워크) */
export interface VideoResult extends Candidate {
  thumbnail?: string | null
}

/** 곡으로 쓸 YouTube 영상 (tracks.source = 'youtube') */
export interface YoutubeSong {
  videoId: string
  title: string
  artist: string
  durationMs: number
  artworkUrl: string
}

/** "BIBI - Topic" → "BIBI" */
export const channelArtist = (name: string) => name.replace(/\s*-\s*Topic$/i, '').replace(/\s*(VEVO|Official)$/i, '').trim()

/** 띠 없는 16:9 썸네일 (320x180, 어느 영상에나 있다). 정사각으로 잘라 아트워크로 쓴다 */
export const fallbackThumbnail = (videoId: string) => `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`
/** 4:3 썸네일은 16:9 영상 위아래에 검은 띠가 있어 정사각으로 자르면 띠가 보인다 */
const LETTERBOXED = new Set(['default', 'hqdefault', 'sddefault'])

/**
 * 썸네일 주소 → 원본 크기 ('…/hq720.jpg?sqp=…&rs=…'는 크기를 줄인 서명 주소, 쿼리를 떼면 원본 1280x720).
 * 그 영상의 i.ytimg.com 주소가 아니면 버린다
 */
export function thumbnailOf(videoId: string, url: string | undefined | null): string | null {
  const m = url?.match(/^https:\/\/i\d?\.ytimg\.com\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\/([a-z0-9_]+)\.(?:jpg|webp)/)
  if (!m || m[1] !== videoId) return null
  return LETTERBOXED.has(m[2]!) ? fallbackThumbnail(videoId) : `https://i.ytimg.com/vi/${videoId}/${m[2]}.jpg`
}

/** 곡으로 볼 길이: 쇼츠·짧은 조각, 모음집(풀 앨범·1시간 반복), 길이 없는 라이브 방송은 뺀다 */
export const MIN_SONG_SEC = 30
export const MAX_SONG_SEC = 15 * 60

/** 괄호 안이 이 낱말들로만 되어 있으면 꾸밈이다: '(Official Music Video)', '(Lyrics)', '(가사)' */
const NOISE = new Set([
  'official', 'audio', 'video', 'music', 'lyric', 'lyrics', 'mv', 'm', 'v', 'visualizer', 'visualiser', 'color', 'colour', 'coded',
  'eng', 'han', 'rom', 'sub', 'subs', 'kor', 'english', 'korean', '4k', 'hd', 'hq', '1080p', 'mp3', 'with', 'and',
  '가사', '뮤비', '뮤직비디오', '공식', '음원', '자막', '한글', '번역',
])
const isNoise = (inner: string) => {
  const words = inner.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return words.length > 0 && words.every((w) => NOISE.has(w))
}

/** 제목 꾸밈 걷어내기: 방송 정보(' | KBS …', ' @인기가요 …'), [태그], (Official Video) 같은 괄호, 끝에 붙은 '가사' */
export function cleanTitle(raw: string): string {
  // [태그]를 먼저 걷어야 '…[TEAM BABY]ㅣ가사' 같은 세로줄이 드러난다
  let t = raw.normalize('NFKC').replace(/\s*[[【][^\]】]*[\]】]\s*/g, ' ')
  // 세로줄 뒤는 채널·방송 정보. 'ᅵ'·'ㅣ'(한글 모음)를 세로줄처럼 쓰기도 한다
  const bar = t.split(/\s*\|\s*|\s+[\u1175\u3163]\s*/)[0]!
  if (bar.trim()) t = bar
  t = t
    .replace(/\s*[(]([^()]*)[)]/g, (all, inner: string) => (isNoise(inner) ? ' ' : all))
    .replace(/\s+@\S.*$/, '')
    .replace(/\s+\/\s+([^/]*)$/, (all, tail: string) => (isNoise(tail) ? '' : all))
    .replace(/\s+(?:가사|lyrics?|m\/v|mv)$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—_:]+|[\s\-–—_:]+$/g, '')
  return t || raw.trim()
}

/** '아티스트 - 제목' (사이에 빈칸이 있는 줄표만. 'Love-Shot' 같은 제목은 안 자른다) */
const SEPARATOR = /\s+[-–—―]\s+|\s+_\s+/

const words = (s: string) => normalize(s).split(' ').filter(Boolean)
/** 괄호 뺀 부분이 다 채널 이름의 낱말이면 그쪽이 아티스트다: '이지금 (IU)' ↔ 채널 '이지금 [IU Official]' */
const isChannelName = (side: string, channel: Set<string>) => {
  const w = words(side.replace(/\s*[([][^)\]]*[)\]]/g, ' '))
  return w.length > 0 && w.every((x) => channel.has(x))
}

/** 영상 → 곡. 곡으로 보기 어려운 영상(길이)은 null */
export function songOf(v: VideoResult): YoutubeSong | null {
  if (!VIDEO_ID.test(v.videoId)) return null
  const sec = v.durationSec ?? 0
  if (sec < MIN_SONG_SEC || sec > MAX_SONG_SEC) return null
  const channel = v.channel?.trim() ?? ''
  const byChannel = channelArtist(channel) || v.artists[0] || ''
  const title = cleanTitle(v.title)

  let artist = byChannel
  let name = title
  // 'Topic' 채널(YouTube가 만든 공식 음원)은 제목이 곧 곡 이름, 채널이 곧 아티스트
  if (!/-\s*Topic$/i.test(channel)) {
    const parts = title.split(SEPARATOR)
    if (parts.length >= 2 && parts[0] && parts.slice(1).join(' - ')) {
      let [left, right] = [parts[0]!, parts.slice(1).join(' - ')]
      // '라일락 - 아이유'처럼 거꾸로 쓴 제목: 뒤쪽만 채널 이름이면 바꾼다 ('Hype Boy (Cover by Jay)'는 괄호 밖이 곡 이름이라 그대로)
      const ch = new Set(words(channel))
      if (isChannelName(right, ch) && !isChannelName(left, ch)) [left, right] = [right, left]
      artist = left
      name = right
    }
  }
  return {
    videoId: v.videoId,
    title: name,
    artist: artist || channel || 'YouTube',
    durationMs: Math.round(sec * 1000),
    artworkUrl: thumbnailOf(v.videoId, v.thumbnail) ?? fallbackThumbnail(v.videoId),
  }
}

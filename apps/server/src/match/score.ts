/**
 * iTunes 메타데이터(정본) ↔ YouTube Music 후보 점수 (0~100).
 * 가장 강한 신호는 재생 시간. 그다음 제목·아티스트, 올린 채널(공식인가), 감점 키워드.
 */

export interface MatchTarget {
  titles: string[]
  artists: string[]
  album?: string | null
  durationSec?: number | null
}

export interface Candidate {
  videoId: string
  title: string
  artists: string[]
  /** 업로드 채널명. "아티스트 - Topic"이면 YouTube가 자동 생성한 공식 음원(Art Track) */
  channel?: string | null
  album?: string | null
  durationSec?: number | null
}

export interface Scored {
  candidate: Candidate
  score: number
  reasons: string[]
}

export const ACCEPT_SCORE = 60

/**
 * 레이블·유통사 공식 채널 (아티스트명이 채널명에 없어도 공식 업로드).
 * 채널명의 'Official'만으로는 믿지 않는다: 재업로드 채널이 이름에 붙이는 경우가 많다 (예: "JXS_BP Official")
 */
const LABEL_CHANNEL =
  /(\bvevo$|\blabels?$|entertainment$|\brecords?$|^smtown$|^1thek|원더케이|stone music entertainment|genie ?music|^kakao ?m$|warner music|sony music|universal music|^avex)/i
/** 원곡을 올리지 않는 채널: 노래방·커버·편곡·속도 변경 */
const BAD_CHANNEL = /(karaoke|노래방|\btj\b|금영|sing ?king|cover|커버|nightcore|sped ?up|slowed|8d|piano|피아노|instrumental|1 ?hour|1시간|playlist|플레이리스트)/i

/** 원곡이 아닐 가능성이 높은 표식. 타깃 제목에 없는데 후보에만 있으면 감점. */
const PENALTY = [
  'live', 'cover', 'karaoke', 'instrumental', 'inst', 'remix', 'sped up', 'speed up', 'slowed', 'nightcore',
  '8d', 'acoustic', 'mr', 'piano ver', 'reverb', 'orchestra', 'band', 'reaction', 'teaser', 'shorts',
  'practice', 'fancam', 'stage', 'performance', 'concert', 'open mic', 'hidden singer', 'tutorial', 'lesson',
  'english version', 'english ver', 'eng ver', 'japanese version', 'japanese ver', 'jpn ver', 'jp ver', 'chinese version',
  'chinese ver', 'korean version', 'korean ver', 'kor ver', 'spanish version', 'remake',
  '라이브', '커버', '반주', '노래방', '밴드', '무대', '직캠', '히든싱어', '비긴어게인', '불후의 명곡', '복면가왕',
  '오픈마이크', '교차편집', '연습',
]

export function normalize(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s*[([{].*?(feat|ft\.|with|prod|remaster|from|ost|op\.|ed\.)[^)\]}]*[)\]}]/g, ' ')
    .replace(/\s+-\s+(.*remaster.*|single version|radio edit)$/g, ' ')
    .replace(/\b(feat|ft)\.?\s.*$/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const tokens = (s: string) => new Set(normalize(s).split(' ').filter(Boolean))

function jaccard(a: string, b: string): number {
  const A = tokens(a)
  const B = tokens(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const t of A) if (B.has(t)) inter++
  return inter / (A.size + B.size - inter)
}

/** "A & B", "A, B", "A feat. B" → [A, B] */
export function splitArtists(s: string): string[] {
  return s
    .split(/\s*(?:,|&|\bx\b|\band\b|\bfeat\.?|\bft\.?|\bwith\b|、)\s*/i)
    .map((a) => normalize(a))
    .filter(Boolean)
}

function hasWord(haystack: string, word: string): boolean {
  return new RegExp(`(^|\\s)${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|\\s)`).test(haystack)
}

// 한글은 조사·숫자가 붙어 띄어쓰기 단위가 안 맞으므로(예: '히든싱어2') 부분 문자열로 본다
const has = (text: string, w: string) => (/[^\x00-\x7f]/.test(w) ? text.includes(w) : hasWord(text, w))

const SCRIPTS = [/\p{Script=Hangul}/u, /\p{Script=Latin}/u, /\p{Script=Han}/u, /[\p{Script=Hiragana}\p{Script=Katakana}]/u]
const sharesScript = (a: string, b: string) => SCRIPTS.some((re) => re.test(a) && re.test(b))

export function scoreCandidate(target: MatchTarget, c: Candidate): Scored {
  let score = 0
  const reasons: string[] = []

  // 1) 재생 시간 (최대 40)
  if (target.durationSec && c.durationSec) {
    const diff = Math.abs(target.durationSec - c.durationSec)
    const pts = diff <= 2 ? 40 : diff <= 5 ? 25 : diff <= 10 ? 5 : -30
    score += pts
    reasons.push(`duration Δ${diff.toFixed(1)}s ${pts >= 0 ? '+' : ''}${pts}`)
  }

  // 2) 제목 (최대 30)
  const ct = normalize(c.title)
  const tArtists = target.artists.flatMap(splitArtists)
  let titlePts = 0
  for (const t of target.titles) {
    const nt = normalize(t)
    if (!nt) continue
    if (nt === ct) titlePts = Math.max(titlePts, 30)
    else if (ct.includes(nt) || nt.includes(ct)) titlePts = Math.max(titlePts, 18)
    else titlePts = Math.max(titlePts, Math.round(jaccard(t, c.title) * 20))
  }
  // 제목이 하나도 안 겹치면 같은 가수의 다른 곡이다 (재생 시간이 우연히 같아도).
  // 단 표기 문자가 다르면(한글 제목 ↔ 로마자 제목) 안 겹치는 게 당연하니 깎지 않는다
  if (titlePts === 0) {
    const rest = tArtists.reduce((s, a) => (a ? s.replaceAll(a, ' ') : s), ct)
    if (target.titles.some((t) => sharesScript(normalize(t), rest))) titlePts = -30
  }
  score += titlePts
  reasons.push(`title ${titlePts >= 0 ? '+' : ''}${titlePts}`)

  // 3) 아티스트 (최대 25)
  const cArtists = c.artists.flatMap(splitArtists)
  let artistPts = 0
  for (const ta of tArtists) {
    for (const ca of cArtists) {
      if (ta === ca) artistPts = 25
      else if (ta.includes(ca) || ca.includes(ta)) artistPts = Math.max(artistPts, 12)
    }
  }
  // 업로더가 아티스트 채널이 아니어도(가사 영상 등) 제목에 아티스트명이 있으면 인정
  if (artistPts === 0) {
    for (const ta of tArtists) {
      if (ta.length >= 2 && (hasWord(ct, ta) || (/[^\x00-\x7f]/.test(ta) && ct.includes(ta)))) artistPts = 20
    }
  }
  score += artistPts
  reasons.push(`artist +${artistPts}`)

  // 4) 앨범 (최대 5)
  if (target.album && c.album && normalize(target.album) === normalize(c.album)) {
    score += 5
    reasons.push('album +5')
  }

  // 5) 원음일 가능성: 'Official Audio' 표기
  if (hasWord(ct, 'audio')) {
    score += 5
    reasons.push('audio +5')
  }
  if (/(^|\s)(m ?v|music video|뮤직비디오)($|\s)/.test(ct) && !/(^|\s)(m ?v|music video)($|\s)/.test(target.titles.map(normalize).join(' '))) {
    score -= 5 // 뮤비는 인트로·효과음이 섞이기 쉽다. 같은 곡이면 음원 쪽을 고른다
    reasons.push('music video -5')
  }

  // 6) 채널 관련도: 누가 올렸나. 공식 음원(Topic) > 아티스트 채널 > 레이블·유통사 > 무관한 채널(가사·팬 업로드)
  const chName = c.channel ?? ''
  const ch = normalize(chName.replace(/\s*-\s*Topic$/i, ''))
  const relates = !!ch && tArtists.some((ta) => ta.length >= 2 && (ch === ta || has(ch, ta) || (ch.length >= 2 && has(ta, ch))))
  if (chName && BAD_CHANNEL.test(chName)) {
    score -= 25
    reasons.push('karaoke/cover channel -25')
  } else if (relates && /\s-\s*Topic$/i.test(chName)) {
    score += 15
    reasons.push('topic channel +15')
  } else if (relates) {
    score += 8
    reasons.push('artist channel +8')
  } else if (chName && LABEL_CHANNEL.test(chName)) {
    score += 4
    reasons.push('label channel +4')
  } else if (chName) {
    score -= 10
    reasons.push('unrelated channel -10')
  }
  // 아티스트 근거가 전혀 없으면(채널도 제목도) 제목만 같은 다른 가수 곡일 가능성이 크다
  if (artistPts === 0) {
    score -= 15
    reasons.push('no artist -15')
  }

  // 7) 감점
  const targetTitles = target.titles.map(normalize).join(' ')
  for (const w of PENALTY) {
    if (has(ct, w) && !has(targetTitles, w)) {
      score -= 30 // 무관한 채널(-10)의 원곡 재업로드보다 공식 채널의 라이브·리믹스가 앞서지 않게
      reasons.push(`"${w}" -30`)
    }
  }

  return { candidate: c, score: Math.max(0, Math.min(100, score)), reasons }
}

export function pickBest(target: MatchTarget, candidates: Candidate[]): Scored | null {
  const seen = new Set<string>()
  let best: Scored | null = null
  for (const c of candidates) {
    if (seen.has(c.videoId)) continue
    seen.add(c.videoId)
    const s = scoreCandidate(target, c)
    if (!best || s.score > best.score) best = s
  }
  return best
}

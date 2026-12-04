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
  /** 검색 결과의 설명란 앞부분. YouTube가 만든 음원이면 'Provided to YouTube by 레이블 · 제목 · 연주자 · 앨범 …' */
  snippet?: string | null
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
/** 방송사 음악 채널: 무대 영상만 올린다 (원곡 음원이 아니다) */
const BROADCAST_CHANNEL = /^(mnet k-?pop|m2|kbs kpop|kbs world tv|mbckpop|mbc kpop|sbs kpop( x inkigayo)?|the k-?pop|kocowa|arirang)$/i

/** 원곡이 아닐 가능성이 높은 표식. 타깃 제목에 없는데 후보에만 있으면 감점. ('… ver.'는 아래 versionTags) */
const PENALTY = [
  'live', 'cover', 'karaoke', 'instrumental', 'inst', 'remix', 'sped up', 'speed up', 'slowed', 'nightcore',
  '8d', 'acoustic', 'mr', 'reverb', 'orchestra', 'band', 'reaction', 'teaser', 'shorts',
  'practice', 'fancam', 'stage', 'performance', 'concert', 'showcase', 'festival', 'open mic', 'hidden singer', 'tutorial', 'lesson',
  'remake', 'live clip', 'killing voice', 'relay dance', 'originally', 'in the style of', 'tribute', 'studio choom',
  // 음악 방송 무대 (공식 채널이 올려도 현장 음향이라 원곡이 아니다)
  'm countdown', 'music bank', 'inkigayo', 'music core', 'show champion', 'the show',
  // 리듬 게임 플레이 영상 (원곡에 타격음·편집이 섞인다)
  'beat saber', 'osu', 'gameplay', 'full combo', 'expert', 'sdvx', 'chunithm', 'maimai', 'arcaea', 'phigros',
  '라이브', '커버', '반주', '노래방', '밴드', '무대', '직캠', '히든싱어', '비긴어게인', '불후의 명곡', '복면가왕',
  '오픈마이크', '교차편집', '연습', '쇼케이스', '페스티벌', '콘서트', '킬링보이스', '릴레이댄스',
  '엠카운트다운', '뮤직뱅크', '인기가요', '음악중심', '쇼챔피언', '더쇼', '미방분', '방송', '譜面',
  // 공연 실황 ('DOME TOUR 2009 … IN TOKYO DOME': 팬이 올린 공연 영상이 원곡 없는 곡에서 68점으로 통과했다).
  // 'ライブ'는 안 넣는다: 비ASCII는 부분 문자열로 봐서 'ドライブ'(Drive)에도 걸린다
  'tour',
]

/**
 * 원곡 가수의 목소리가 아닌 녹음. 감점이 아니라 기준 아래로 묶는다(NOT_ORIGINAL_CAP): 원곡 영상이 검색에 안 걸린 곡에선
 * 길이·제목이 똑같은 반주·노래방 음원이 가사 영상(68점)보다 높게 나와 반주가 재생됐다 (2026-12).
 * 묶음마다, 타깃 제목에 같은 묶음의 표식이 있으면(반주·커버 곡을 찾는 중) 보지 않는다
 */
/** 목소리 없는(또는 목소리만 있는) 녹음: 반주·노래방·MR·Off Vocal·カラオケ */
const VOICELESS = [
  'inst', 'instr', 'instrumental', 'instrumentals', 'karaoke', 'off vocal', 'offvocal', 'backing track', 'minus one',
  'no vocal', 'no vocals', 'without vocal', 'without vocals', 'vocal removed', 'vocals removed', 'vocal only', 'vocals only',
  'acapella', 'acappella', 'a cappella',
  '반주', '노래방', '伴奏', 'カラオケ', 'インスト', 'オフボーカル', '卡拉ok',
]
/** 다른 사람이 부른 녹음: 커버·노래방 업체 음원('Originally Performed By', '原曲歌手')·'○○가 부르는'·歌ってみた */
const OTHER_SINGER = [
  'cover', 'covered', 'originally', 'made famous', 'in the style of', 'tribute',
  '커버', '부르는', '歌ってみた', '弾いてみた', '原曲歌手', '翻唱',
]
/** 노래방 업체 음원의 제목: 'Supernova (By aespa)'. '(Prod. by …)'는 아니다 */
const BY_SINGER = /[([（]\s*by\s/i
/** 반주를 뜻하는 대문자 MR ('밤양갱 MR', 'MR 제거'). 'Mr.Children'·'MR. TAXI'처럼 점이 붙은 건 호칭 */
const MR = /(?<![A-Za-z])MR(?![A-Za-z.])/
export const NOT_ORIGINAL_CAP = ACCEPT_SCORE - 20

/** '(HUENINGKAI Ver.)', '(English Version)', '(한국어 버전)' → 'hueningkai', 'english', '한국어'. 원곡과 같은 뜻인 표기는 뺀다 */
const SAME_AS_ORIGINAL = new Set(['original', 'album', 'full', 'single', 'mv', 'official', 'normal'])
function versionTags(normalized: string): Set<string> {
  const out = new Set<string>()
  for (const m of normalized.matchAll(/([\p{L}\p{N}]+) (?:ver|version|버전)(?=$|\s|\d)/gu)) {
    if (!SAME_AS_ORIGINAL.has(m[1]!)) out.add(m[1]!)
  }
  return out
}

/** 꾸밈 글자: 'UmbЯal'처럼 로마자 낱말에 섞어 쓴 키릴·그리스 문자를 생긴 대로 로마자로 */
const LOOKALIKE: Record<string, string> = {
  я: 'r', и: 'n', д: 'a', ш: 'w', ё: 'e', е: 'e', а: 'a', о: 'o', с: 'c', р: 'p', х: 'x', у: 'y', к: 'k', м: 'm', т: 't', в: 'b', н: 'h',
  λ: 'a', σ: 'e', ε: 'e', ο: 'o', α: 'a', ρ: 'p', τ: 't', υ: 'u', ν: 'v', ω: 'w', κ: 'k', ι: 'i', χ: 'x', δ: 'd',
}
const foldLookalikes = (word: string) =>
  /[a-z]/.test(word) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(word) ? [...word].map((ch) => LOOKALIKE[ch] ?? ch).join('') : word

export function normalize(s: string): string {
  return (
    s
      .normalize('NFKC')
      .toLowerCase()
      // 괄호 하나 안에서만: '(Inst.) (Prod. GRAY)'를 통째로 지우면 반주 버전이 원곡으로 통과한다 (2026-12 비오).
      // 낱말 단위로: 'Without', 'Ghost' 속의 with·ost는 아니다
      .replace(/\s*[([{][^)\]}]*?\b(?:feat|ft\.|with\b|prod\b|remaster|from\b|ost\b|op\.|ed\.)[^)\]}]*[)\]}]/g, ' ')
      .replace(/\s+-\s+(.*remaster.*|single version|radio edit)$/g, ' ')
      // 괄호 없는 feat는 다음 괄호 전까지만: 끝까지 지우면 뒤의 '(MEGA SUMMER FESTIVAL)' 같은 표식도 사라진다
      .replace(/\b(feat|ft)\.?\s[^([{]*/g, ' ')
      .replace(/\p{L}+/gu, foldLookalikes)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
  )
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

/** 괄호를 지우지 않는 정규화 (표식 찾기용). normalize는 '(Inst. ver. from OST)'처럼 from·with가 든 괄호를 통째로 지운다 */
const loose = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('インストール', ' install ') // 'インスト'(반주) 표식이 'インストール'(설치)에 걸리지 않게
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** 아티스트 이름 속 낱말은 빼고 본다 ('Rematch Band'의 band, 'Live'라는 밴드, 'Mr.Children'의 mr) */
const withoutArtists = (text: string, artists: string[]) => artists.reduce((s, a) => (a.length >= 2 ? ` ${s} `.replaceAll(` ${a} `, ' ').trim() : s), text)

/** 원곡 가수의 목소리가 아닌 녹음이면 그 표식 (위 VOICELESS·OTHER_SINGER) */
function notOriginal(target: MatchTarget, c: Candidate, tArtists: string[]): string | null {
  const wanted = target.titles.map(loose).join(' ')
  const title = withoutArtists(loose(c.title), tArtists)
  // YouTube가 만든 음원 설명란만 본다 (다른 영상의 설명란엔 수록곡 목록 '… (Inst.)' 같은 게 섞인다)
  const auto = c.snippet && /^provided to youtube by\s/i.test(c.snippet.trim()) ? withoutArtists(loose(c.snippet.slice(0, 200)), tArtists) : ''
  if (!VOICELESS.some((w) => has(wanted, w)) && !hasWord(wanted, 'mr')) {
    const w = VOICELESS.find((x) => has(title, x) || (auto && has(auto, x)))
    if (w) return w
    const raw = target.artists.reduce((s, a) => (a ? s.replaceAll(a, ' ') : s), c.title.normalize('NFKC'))
    if (MR.test(raw)) return 'MR'
  }
  if (!OTHER_SINGER.some((w) => has(wanted, w)) && !target.titles.some((t) => BY_SINGER.test(t))) {
    const w = OTHER_SINGER.find((x) => has(title, x))
    if (w) return w
    if (BY_SINGER.test(c.title)) return '(By …)'
  }
  return null
}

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
  } else if (BROADCAST_CHANNEL.test(chName.trim())) {
    score -= 25
    reasons.push('broadcast channel -25')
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
  const ctTitleOnly = withoutArtists(ct, tArtists)
  for (const w of PENALTY) {
    if (has(ctTitleOnly, w) && !has(targetTitles, w)) {
      // 다른 녹음(반주·라이브·리믹스…)이다. 공식 채널이 올렸어도 그것만 있으면 기준 아래로, 무관한 채널의 원곡 재업로드보다 뒤로
      score -= 40
      reasons.push(`"${w}" -40`)
    }
  }
  // '… @ 인기가요', '@ PRESS START' 처럼 장소·행사를 붙인 제목은 무대 영상
  if (/\s@\s?\S/.test(c.title) && !target.titles.some((t) => t.includes('@'))) {
    score -= 40
    reasons.push('"@ venue" -40')
  }
  // 리듬 게임 점수 표기 ('451.32pp')
  if (/(^|\s)\d+pp($|\s)/.test(ct)) {
    score -= 40
    reasons.push('"pp" -40')
  }
  // 다른 버전: 후보에만 있는 '○○ ver.'(멤버 솔로·다른 언어·편곡)는 크게, 타깃에만 있는 건(영어 버전을 찾는데 원래 버전) 조금 감점
  const tTags = new Set(target.titles.flatMap((t) => [...versionTags(normalize(t))]))
  const cTags = versionTags(ct)
  const extra = [...cTags].filter((v) => !tTags.has(v))
  if (extra.length) {
    score -= 40
    reasons.push(`"${extra[0]} ver" -40`)
  }
  // 타깃의 다른 표기(한글·영문)에 같은 버전이 다른 말로 있을 수 있어, 표기 중 하나라도 버전 표기가 다 들어 있으면 감점하지 않는다
  const missing = target.titles.length > 0 && target.titles.every((t) => [...versionTags(normalize(t))].some((v) => !cTags.has(v)))
  if (missing) {
    score -= 20
    reasons.push('missing version -20')
  }

  score = Math.max(0, Math.min(100, score))
  // 8) 원곡 가수의 목소리가 아닌 녹음은 다른 점수가 아무리 높아도 기준 아래
  const not = notOriginal(target, c, tArtists)
  if (not) {
    reasons.push(`not original "${not}" ≤${NOT_ORIGINAL_CAP}`)
    score = Math.min(score, NOT_ORIGINAL_CAP)
  }
  return { candidate: c, score, reasons }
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

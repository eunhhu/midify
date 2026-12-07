export const fmtTime = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

export const fmtMs = (ms: number | null | undefined) => (ms ? fmtTime(ms / 1000) : '')

export const fmtTotal = (sec: number) => {
  const m = Math.round(sec / 60)
  return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`
}

const DAY = 86_400_000
/** 그 날 0시까지 며칠 (오늘 0, 어제 1). 시간대는 이 기기 기준 */
const daysAgo = (d: Date, now: Date) =>
  Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / DAY)

/** 들은 때 짧게: '방금' · '12분 전' · '3시간 전' · '어제' · '4일 전' · '11월 3일' · '2025년 11월 3일' */
export function fmtAgo(iso: string, now = new Date()) {
  const d = new Date(iso)
  const min = Math.floor((now.getTime() - d.getTime()) / 60_000)
  if (min < 1) return '방금'
  if (min < 60) return `${min}분 전`
  const days = daysAgo(d, now)
  if (days === 0) return `${Math.floor(min / 60)}시간 전`
  if (days === 1) return '어제'
  if (days < 7) return `${days}일 전`
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1}월 ${d.getDate()}일` : `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`
}

/** 재생 기록의 날짜 묶음 제목: '오늘' · '어제' · '수요일'(이번 주) · '11월 3일 (월)' · '2025년 11월 3일' */
export function dayLabel(iso: string, now = new Date()) {
  const d = new Date(iso)
  const days = daysAgo(d, now)
  if (days === 0) return '오늘'
  if (days === 1) return '어제'
  const weekday = d.toLocaleDateString('ko-KR', { weekday: 'short' })
  if (days < 7) return d.toLocaleDateString('ko-KR', { weekday: 'long' })
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1}월 ${d.getDate()}일 (${weekday})` : `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`
}

/** '오후 3:07' */
export const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })

export function greeting(d = new Date()) {
  const h = d.getHours()
  if (h < 5) return '늦은 밤이에요'
  if (h < 11) return '좋은 아침이에요'
  if (h < 17) return '좋은 오후예요'
  if (h < 22) return '좋은 저녁이에요'
  return '편안한 밤 되세요'
}

export const COUNTRIES: Record<string, { name: string; flag: string }> = {
  kr: { name: '한국', flag: '🇰🇷' },
  us: { name: '미국', flag: '🇺🇸' },
  jp: { name: '일본', flag: '🇯🇵' },
  gb: { name: '영국', flag: '🇬🇧' },
  tw: { name: '대만', flag: '🇹🇼' },
  de: { name: '독일', flag: '🇩🇪' },
  fr: { name: '프랑스', flag: '🇫🇷' },
  br: { name: '브라질', flag: '🇧🇷' },
  in: { name: '인도', flag: '🇮🇳' },
  au: { name: '호주', flag: '🇦🇺' },
  ca: { name: '캐나다', flag: '🇨🇦' },
  mx: { name: '멕시코', flag: '🇲🇽' },
}

export const STATUS_LABEL: Record<string, string> = {
  pending: '대기 중',
  matching: '음원 찾는 중',
  downloading: '받는 중',
  processing: '변환 중',
  failed: '못 가져옴',
}

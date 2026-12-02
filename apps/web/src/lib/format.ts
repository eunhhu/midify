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

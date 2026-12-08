/**
 * HTTP Range (바이트 하나의 구간만). 맥 앱이 곡 파일(m4a)을 AVPlayer로 스트리밍할 때 쓴다:
 * AVFoundation은 HTTP mp4를 바이트 범위 요청으로만 튼다 (범위를 무시하는 서버면 아예 못 연다).
 *
 * null = 범위 없이 전체 (헤더 없음 · 모양이 틀림 · 여러 구간 → RFC 9110대로 무시하고 200)
 * 'unsatisfiable' = 파일 밖 구간 (416)
 */
export function byteRange(header: string | null | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  const [, a, b] = m
  if (a === '' && b === '') return null
  if (a === '') {
    // 끝에서 n바이트
    const n = Number(b)
    if (n === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(a)
  if (start >= size) return 'unsatisfiable'
  const end = b === '' ? size - 1 : Number(b)
  if (end < start) return null
  return { start, end: Math.min(end, size - 1) }
}

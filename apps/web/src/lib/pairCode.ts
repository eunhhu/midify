/**
 * QR 로그인 코드 (서버 qrLogin.ts): Crockford base32 8글자. QR엔 `${origin}/pair/코드`로 실린다.
 * 서버에 붙는 모듈을 부르지 않는다 (로그인 전 화면도 쓴다)
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** 사람이 입력한 코드 → 표준형 (대문자, 하이픈·공백 없이, O는 0, I·L은 1). 모양이 틀리면 null */
export function normalizePairCode(input: string): string | null {
  const c = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return c.length === 8 && [...c].every((ch) => ALPHABET.includes(ch)) ? c : null
}

/** 보여 줄 모양: ABCD-EFGH */
export const formatPairCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`

export const pairUrl = (code: string) => `${location.origin}/pair/${code}`

/**
 * 카메라로 읽은 글 → 코드. 우리 서버의 /pair/코드 주소이거나 코드만 있을 때. 다른 서버의 QR이면 'elsewhere'
 */
export function pairCodeOf(text: string): string | 'elsewhere' | null {
  const v = text.trim()
  let url: URL | null = null
  try {
    url = new URL(v)
  } catch {}
  if (url) {
    const m = url.pathname.match(/^\/pair\/([0-9A-Za-z]{8})$/)
    if (!m) return null
    return url.origin === location.origin ? normalizePairCode(m[1]!) : 'elsewhere'
  }
  return normalizePairCode(v)
}

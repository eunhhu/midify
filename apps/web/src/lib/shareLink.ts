/**
 * 공유 링크 주소만 (서버에 붙는 모듈을 부르지 않는다: 로그인 전 설치 안내 화면도 쓴다).
 * 링크는 /s/토큰, 앱 안에선 /library/shared/토큰 (lib/nav.ts)
 */

/** 공유 링크 (서버 주소 그대로: 데스크톱 앱 안에서도 웹이 서버에서 떠 있다) */
export const shareUrl = (token: string) => `${location.origin}/s/${token}`

/** 링크·주소·토큰 어느 것이든 → 토큰. 아니면 null */
export function tokenOf(text: string): string | null {
  const v = text.trim()
  const m = v.match(/\/(?:s|library\/shared)\/([A-Za-z0-9_-]{16,64})(?:[/?#]|$)/) ?? v.match(/^([A-Za-z0-9_-]{16,64})$/)
  return m ? m[1]! : null
}

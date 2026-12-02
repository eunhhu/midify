/**
 * 브랜드 워드마크 "midify." — Instrument Serif Italic + 형광 라임 점. 앱 아이콘("m.", scripts/make-icons.ts)과 같은 짝.
 * 의존성 없음: 로그인 전 첫 화면(routes/Login.tsx)에서도 쓴다. 이 파일에 앱 모듈(서버에 붙는 것)을 import하지 말 것.
 */
export function Wordmark(p: { class?: string }) {
  return (
    <span class={`font-display italic leading-none tracking-[-0.01em] ${p.class ?? ''}`} role="img" aria-label="midify">
      midify
      <span class="brand-dot" aria-hidden="true" />
    </span>
  )
}

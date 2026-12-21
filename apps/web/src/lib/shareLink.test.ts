import { expect, test } from 'bun:test'
import { tokenOf } from './shareLink.ts'

test('붙여 넣은 공유 링크에서 열쇠 꺼내기', () => {
  const t = 'AbCdEfGhIjKlMnOpQrStUv'
  expect(tokenOf(`https://example.com/s/${t}`)).toBe(t)
  expect(tokenOf(`  https://example.com/s/${t}?x=1 `)).toBe(t)
  expect(tokenOf(`http://localhost:5173/library/shared/${t}`)).toBe(t)
  expect(tokenOf(`/s/${t}`)).toBe(t)
  expect(tokenOf(t)).toBe(t)
  expect(tokenOf('midify에서 같이 들어요 https://example.com/s/' + t)).toBe(t) // 메신저가 붙인 말까지 같이 복사했을 때
  expect(tokenOf('https://example.com/library/playlist/3')).toBeNull()
  expect(tokenOf('https://example.com/s/짧은')).toBeNull()
  expect(tokenOf('')).toBeNull()
})

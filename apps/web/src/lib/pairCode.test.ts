import { expect, test } from 'bun:test'
import { formatPairCode, normalizePairCode, pairCodeOf } from './pairCode.ts'

// 테스트는 브라우저가 아니라 location이 없다
;(globalThis as { location?: unknown }).location = { origin: 'https://midify.example' }

test('입력한 코드: 소문자·하이픈·공백·헷갈리는 글자도 받는다', () => {
  expect(normalizePairCode('ab12-cd34')).toBe('AB12CD34')
  expect(normalizePairCode(' AB12 CD34 ')).toBe('AB12CD34')
  expect(normalizePairCode('ABOO-IL12')).toBe('AB00-1112'.replace('-', ''))
  expect(normalizePairCode('AB12CD3')).toBeNull()
  expect(normalizePairCode('AB12CD3U')).toBeNull() // U는 쓰지 않는 글자
  expect(formatPairCode('AB12CD34')).toBe('AB12-CD34')
})

test('카메라로 읽은 글: 우리 서버의 /pair/코드만, 다른 서버면 따로 알린다', () => {
  expect(pairCodeOf('https://midify.example/pair/AB12CD34')).toBe('AB12CD34')
  expect(pairCodeOf('AB12CD34')).toBe('AB12CD34')
  expect(pairCodeOf('https://evil.example/pair/AB12CD34')).toBe('elsewhere')
  expect(pairCodeOf('https://midify.example/s/AbCdEfGhIjKlMnOpQrStUv')).toBeNull()
  expect(pairCodeOf('hello')).toBeNull()
})

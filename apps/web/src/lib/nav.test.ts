import { expect, test } from 'bun:test'
import { catalogHref, chainOf, historyHref, legacyPath, MAX_CATALOG, nodesOf, parentOf, tabOf, titleOf } from './nav.ts'
import { setLang } from './i18n.ts'

test('주소가 곧 트리: 부모는 마지막 마디를 뗀 주소', () => {
  expect(parentOf('/')).toBeNull()
  expect(parentOf('/search')).toBe('/')
  expect(parentOf('/trending')).toBe('/')
  expect(parentOf('/library')).toBe('/')
  expect(parentOf('/settings')).toBe('/')
  expect(parentOf('/settings/admin')).toBe('/settings')
  expect(parentOf('/queue')).toBe('/')
  expect(parentOf('/library/liked')).toBe('/library')
  expect(parentOf('/library/playlist/3')).toBe('/library')
  expect(parentOf('/library/history')).toBe('/library')
  expect(parentOf('/search/history')).toBe('/search')
  expect(parentOf('/artist/1')).toBe('/')
  expect(parentOf('/search/artist/1')).toBe('/search')
  expect(parentOf('/search/artist/1/album/2')).toBe('/search/artist/1')
  expect(parentOf('/library/playlist/3/album/2')).toBe('/library/playlist/3')
  expect(parentOf('/now')).toBe('back') // 덮개: 연 화면으로
})

test('뿌리부터의 사슬', () => {
  expect(chainOf('/')).toEqual(['/'])
  expect(chainOf('/search/history')).toEqual(['/', '/search', '/search/history'])
  expect(chainOf('/library/playlist/3/artist/9/album/2')).toEqual([
    '/',
    '/library',
    '/library/playlist/3',
    '/library/playlist/3/artist/9',
    '/library/playlist/3/artist/9/album/2',
  ])
})

test('트리 밖 주소는 null (탭에 맞지 않는 화면, 깨진 id, 크게 보기 아래)', () => {
  expect(nodesOf('/search/liked')).toBeNull()
  expect(nodesOf('/trending/history')).toBeNull()
  expect(nodesOf('/library/playlist/x')).toBeNull()
  expect(nodesOf('/artist')).toBeNull()
  expect(nodesOf('/now/artist/1')).toBeNull()
  expect(nodesOf('/liked')).toBeNull() // 예전 주소는 legacyPath가 고친다
})

test('탭: 주소의 첫 마디. 홈 아래 화면(재생 목록·홈에서 연 아티스트)은 홈', () => {
  expect(tabOf('/search/artist/1/album/2')).toBe('/search')
  expect(tabOf('/library/history')).toBe('/library')
  expect(tabOf('/search/history')).toBe('/search')
  expect(tabOf('/settings/admin')).toBe('/settings')
  expect(tabOf('/settings')).toBe('/settings')
  expect(tabOf('/queue')).toBe('/')
  expect(tabOf('/artist/1')).toBe('/')
  expect(tabOf('/now')).toBeNull()
})

test('재생 기록은 연 탭 아래', () => {
  expect(historyHref('/search')).toBe('/search/history')
  expect(historyHref('/library')).toBe('/library/history')
  expect(historyHref('/')).toBe('/library/history')
})

test('아티스트·앨범은 연 화면 아래에 붙고, 지나온 화면이면 그 칸으로, 너무 깊으면 아래 화면에서 새로', () => {
  expect(catalogHref('artist', 1, '/')).toBe('/artist/1')
  expect(catalogHref('artist', 1, '/search')).toBe('/search/artist/1')
  expect(catalogHref('album', 2, '/search/artist/1')).toBe('/search/artist/1/album/2')
  // 앨범에서 그 앨범의 아티스트(이미 지나옴) → 위로
  expect(catalogHref('artist', 1, '/search/artist/1/album/2')).toBe('/search/artist/1')
  // 다른 아티스트 → 아래로
  expect(catalogHref('artist', 7, '/search/artist/1/album/2')).toBe('/search/artist/1/album/2/artist/7')
  let p = '/library/playlist/3'
  for (let i = 0; i < MAX_CATALOG; i++) p = catalogHref(i % 2 ? 'album' : 'artist', 100 + i, p)
  expect(chainOf(p)).toHaveLength(3 + MAX_CATALOG)
  expect(catalogHref('artist', 999, p)).toBe('/library/playlist/3/artist/999')
})

test('예전(평평한) 주소 → 새 주소', () => {
  expect(legacyPath('/liked')).toBe('/library/liked')
  expect(legacyPath('/history')).toBe('/library/history')
  expect(legacyPath('/playlist/12')).toBe('/library/playlist/12')
  expect(legacyPath('/admin')).toBe('/settings/admin')
  expect(legacyPath('/artist/1')).toBeNull() // 그대로 유효 (홈에서 연 아티스트)
  expect(legacyPath('/search')).toBeNull()
})

test('공유 링크: /s/토큰 → 보관함 아래 공유받은 플레이리스트', () => {
  const token = 'AbCdEfGhIjKlMnOpQrStUv'
  expect(legacyPath(`/s/${token}`)).toBe(`/library/shared/${token}`)
  expect(legacyPath('/s/짧음')).toBeNull()
  expect(nodesOf(`/library/shared/${token}`)?.at(-1)).toEqual({ kind: 'shared', path: `/library/shared/${token}`, token })
  expect(parentOf(`/library/shared/${token}`)).toBe('/library')
  expect(parentOf(`/library/shared/${token}/artist/3`)).toBe(`/library/shared/${token}`)
  expect(nodesOf('/library/shared/short')).toBeNull()
})

test('PC 로그인 승인: /pair/코드 → 나 탭 아래', () => {
  expect(legacyPath('/pair/AB12CD34')).toBe('/settings/pair/AB12CD34')
  expect(legacyPath('/pair/ab12cd34')).toBeNull() // 소문자는 QR에 실리지 않는다
  expect(nodesOf('/settings/pair')?.at(-1)).toEqual({ kind: 'pair', path: '/settings/pair' })
  expect(nodesOf('/settings/pair/AB12CD34')?.at(-1)).toEqual({ kind: 'pair', path: '/settings/pair/AB12CD34', token: 'AB12CD34' })
  expect(parentOf('/settings/pair/AB12CD34')).toBe('/settings')
  expect(tabOf('/settings/pair')).toBe('/settings')
})

test('화면 이름', () => {
  setLang('ko')
  expect(titleOf('/')).toBe('홈')
  expect(titleOf('/search/history')).toBe('재생 기록')
  expect(titleOf('/search/artist/1')).toBe('아티스트')
  expect(titleOf('/library')).toBe('보관함')
  expect(titleOf('/settings/admin')).toBe('관리')
})

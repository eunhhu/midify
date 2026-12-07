import { describe, expect, test } from 'bun:test'
import { artistsOf, nameVariants } from '../../src/sources/ytmusic.ts'

describe('YouTube Music 관련 항목', () => {
  test('아티스트 항목만, 순서대로, 겹치지 않게 (선반 제목이 아니라 항목 종류로)', () => {
    const text = (s: string) => ({ toString: () => s })
    const related = {
      contents: [
        { contents: [{ item_type: 'playlist', title: text('위로가 되는 한국 음악') }] },
        { contents: [{ item_type: 'artist', title: text('AKMU (악뮤)') }, { item_type: 'artist', title: text(' 태연 ') }, { item_type: 'artist', title: text('AKMU (악뮤)') }] },
        { contents: [{ item_type: 'album', title: text('LILAC') }] },
      ],
    }
    expect(artistsOf(related)).toEqual(['AKMU (악뮤)', '태연'])
    expect(artistsOf(null)).toEqual([])
    expect(artistsOf({ contents: [{}] })).toEqual([])
  })

  test('괄호로 같이 쓴 두 표기를 나눈다', () => {
    expect(nameVariants('AKMU (악뮤)')).toEqual(['AKMU', '악뮤'])
    expect(nameVariants('오마이걸 (OH MY GIRL)')).toEqual(['오마이걸', 'OH MY GIRL'])
    expect(nameVariants('태연')).toEqual(['태연'])
  })
})

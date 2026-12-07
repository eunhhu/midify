/** 곡에서 그 곡의 아티스트·앨범 화면으로 (곡 메뉴, 재생 화면의 아티스트 이름) */
import { api, unwrap } from './api.ts'
import { catalogHref, currentPage, go } from './nav.ts'
import { toast, toastError } from './ui.ts'

type Links = { artistId: number | null; collectionId: number | null }
const cache = new Map<number, Promise<Links>>()

function linksOf(itunesId: number): Promise<Links> {
  let p = cache.get(itunesId)
  if (!p) {
    p = unwrap(api.links({ itunesId }).get())
    cache.set(itunesId, p)
    p.catch(() => cache.delete(itunesId))
  }
  return p
}

export async function openArtist(itunesId: number) {
  try {
    const l = await linksOf(itunesId)
    if (l.artistId) go(catalogHref('artist', l.artistId, currentPage()))
    else toast('아티스트 정보를 찾지 못했어요')
  } catch (e) {
    toastError(e)
  }
}

export async function openAlbum(itunesId: number) {
  try {
    const l = await linksOf(itunesId)
    if (l.collectionId) go(catalogHref('album', l.collectionId, currentPage()))
    else toast('앨범 정보를 찾지 못했어요')
  } catch (e) {
    toastError(e)
  }
}

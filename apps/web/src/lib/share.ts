/**
 * 플레이리스트 공유 (서버 library/library.ts의 '공유 · 팔로우').
 * 링크는 /s/토큰 (lib/nav.ts가 /library/shared/토큰으로 연다). 링크를 가진 회원이면 보고 듣고 팔로우할 수 있다.
 * 로그인은 늘 필요하다: 회원이 아니면 로그인 화면이 뜬다.
 */
import type { PlaylistInfo, SharedPlaylistInfo } from '@midify/server'
import { api, unwrap } from './api.ts'
import { tr } from './i18n.ts'
import { isMobile } from './platform.ts'
import { observeGlobal, queryClient } from './query.ts'
import { shareUrl, tokenOf } from './shareLink.ts'
import { askConfirm, askText, toast, toastError } from './ui.ts'


export const followedQuery = observeGlobal<SharedPlaylistInfo[]>({
  queryKey: ['followed'],
  queryFn: () => unwrap(api.followed.get()),
  staleTime: 60_000,
})
/** 팔로우한 플레이리스트 (오프라인이면 비어 있다: 이 기기에 따로 저장하지 않는다) */
export const followed = (): SharedPlaylistInfo[] => followedQuery.data ?? []

const refresh = (token?: string) => {
  void queryClient.invalidateQueries({ queryKey: ['playlists'] })
  void queryClient.invalidateQueries({ queryKey: ['followed'] })
  if (token) void queryClient.invalidateQueries({ queryKey: ['shared', token] })
}

/**
 * 링크 보내기: 휴대폰은 시스템 공유창(카카오톡 등), 아니면 복사. 공유창을 닫은 건 실패가 아니다
 */
async function send(name: string, token: string) {
  const url = shareUrl(token)
  if (isMobile() && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: name, text: tr('share.message', name), url })
      return
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      // 공유창을 못 띄우면 복사로
    }
  }
  try {
    await navigator.clipboard.writeText(url)
    toast(tr('share.copied'))
  } catch {
    // 복사도 막혔으면 링크를 보여 주고 직접 고르게
    await askText({ title: tr('share.linkTitle'), initial: url, confirm: tr('common.ok') })
  }
}

/** 공유하기: 링크가 없으면 만들고 보낸다 */
export async function sharePlaylist(pl: Pick<PlaylistInfo, 'id' | 'name' | 'shareToken'>) {
  try {
    const token = pl.shareToken ?? (await unwrap(api.playlists({ id: pl.id }).share.post())).shareToken
    if (!pl.shareToken) {
      refresh()
      void queryClient.invalidateQueries({ queryKey: ['playlist', pl.id] })
    }
    await send(pl.name, token)
  } catch (e) {
    toastError(e, tr('share.failed'))
  }
}

/** 공유 끊기: 링크가 더는 안 열리고 팔로우한 사람들 보관함에서도 빠진다 */
export async function unsharePlaylist(pl: Pick<PlaylistInfo, 'id' | 'name'>) {
  const ok = await askConfirm({ title: tr('share.stopTitle', pl.name), body: tr('share.stopBody'), confirm: tr('share.stop'), danger: true })
  if (!ok) return
  try {
    await unwrap(api.playlists({ id: pl.id }).share.delete())
    refresh()
    void queryClient.invalidateQueries({ queryKey: ['playlist', pl.id] })
    toast(tr('share.stopped'))
  } catch (e) {
    toastError(e, tr('share.stopFailed'))
  }
}

export async function setFollow(token: string, on: boolean) {
  try {
    if (on) await unwrap(api.shared({ token }).follow.put())
    else await unwrap(api.shared({ token }).follow.delete())
    refresh(token)
    toast(tr(on ? 'share.followed' : 'share.unfollowed'))
  } catch (e) {
    toastError(e, tr(on ? 'share.followFailed' : 'share.unfollowFailed'))
  }
}

export async function copyShared(token: string) {
  try {
    const pl = await unwrap(api.shared({ token }).copy.post())
    refresh()
    toast(tr('playlist.created', pl.name, pl.count))
    return pl
  } catch (e) {
    toastError(e, tr('share.copyFailed'))
    return null
  }
}

/** 받은 링크를 붙여 넣어 열기 (휴대폰 앱: 메신저에서 누른 링크는 앱이 아니라 브라우저로 열린다). 열 주소 또는 null */
export async function askShareLink(): Promise<string | null> {
  // 클립보드를 몰래 읽지 않는다 (아이폰은 읽을 때마다 붙여넣기 허락을 묻는다): 직접 붙여 넣게
  const text = await askText({ title: tr('share.openTitle'), placeholder: tr('share.openPlaceholder'), confirm: tr('common.open') })
  if (text === null) return null
  const token = tokenOf(text)
  if (!token) {
    toast(tr('share.badLink'), { tone: 'error' })
    return null
  }
  return `/library/shared/${token}`
}

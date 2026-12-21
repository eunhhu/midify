import { describe, expect, test } from 'bun:test'
import {
  copyShared,
  createPlaylist,
  deletePlaylist,
  followShared,
  getPlaylist,
  getShared,
  listFollowed,
  listPlaylists,
  sharedTrackIds,
  sharePlaylist,
  unsharePlaylist,
} from '../../src/library/library.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { freshUser } from './helpers.ts'

describe('플레이리스트 공유', () => {
  test('링크를 만들면 다른 회원이 열고, 팔로우하고, 복사할 수 있다', async () => {
    const owner = await freshUser('share-owner')
    const friend = await freshUser('share-friend')
    const ids = await ensureTracks([1001, 2001])
    const pl = await createPlaylist(owner, '드라이브', ids)
    expect(pl.shareToken).toBeNull()

    const token = await sharePlaylist(owner, pl.id)
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/)
    // 다시 눌러도 같은 링크
    expect(await sharePlaylist(owner, pl.id)).toBe(token)
    // 남의 플레이리스트는 공유할 수 없다
    expect(await sharePlaylist(friend, pl.id)).toBeNull()

    const seen = await getShared(friend, token!)
    expect(seen).toMatchObject({ name: '드라이브', owner: owner.name, mine: false, following: false, count: 2, shareToken: token })
    expect(seen!.tracks.map((t) => t.itunesId)).toEqual([1001, 2001])
    expect((await getShared(owner, token!))!.mine).toBe(true)

    expect(await followShared(friend, token!, true)).toBe(true)
    expect(await followShared(friend, token!, true)).toBe(true) // 두 번 눌러도 하나
    expect((await getShared(friend, token!))!.following).toBe(true)
    const followed = await listFollowed(friend)
    expect(followed.map((f) => [f.name, f.owner, f.shareToken, f.count])).toEqual([['드라이브', owner.name, token!, 2]])
    // 팔로우한 건 내 플레이리스트가 아니다
    expect((await listPlaylists(friend)).map((p) => p.id)).not.toContain(pl.id)
    expect(await getPlaylist(friend, pl.id)).toBeNull()

    // 내 것은 팔로우하지 않는다
    expect(await followShared(owner, token!, true)).toBe(false)
    expect(await listFollowed(owner)).toEqual([])

    const copy = await copyShared(friend, token!)
    expect(copy).toMatchObject({ name: '드라이브', count: 2, shareToken: null })
    expect((await listPlaylists(friend)).map((p) => p.id)).toContain(copy!.id)

    expect(await sharedTrackIds(friend, token!)).toEqual(ids)

    expect(await followShared(friend, token!, false)).toBe(true)
    expect(await listFollowed(friend)).toEqual([])
  })

  test('공유를 끊으면 링크가 안 열리고 팔로우도 사라진다. 다시 공유하면 새 링크', async () => {
    const owner = await freshUser('unshare-owner')
    const friend = await freshUser('unshare-friend')
    const pl = await createPlaylist(owner, '끊을 것', await ensureTracks([1001]))
    const token = (await sharePlaylist(owner, pl.id))!
    await followShared(friend, token, true)

    expect(await unsharePlaylist(friend, pl.id)).toBe(false) // 남이 끊을 수 없다
    expect(await unsharePlaylist(owner, pl.id)).toBe(true)
    expect(await getShared(friend, token)).toBeNull()
    expect(await followShared(friend, token, true)).toBeNull()
    expect(await listFollowed(friend)).toEqual([])
    expect(await sharedTrackIds(friend, token)).toBeNull()

    const again = await sharePlaylist(owner, pl.id)
    expect(again).not.toBe(token)
    expect(await listFollowed(friend)).toEqual([]) // 예전 팔로우는 되살아나지 않는다
  })

  test('지우면 팔로우한 사람의 보관함에서도 빠진다', async () => {
    const owner = await freshUser('delshare-owner')
    const friend = await freshUser('delshare-friend')
    const pl = await createPlaylist(owner, '지울 것', [])
    const token = (await sharePlaylist(owner, pl.id))!
    await followShared(friend, token, true)
    expect(await deletePlaylist(owner, pl.id)).toBe(true)
    expect(await listFollowed(friend)).toEqual([])
    expect(await getShared(friend, token)).toBeNull()
  })
})

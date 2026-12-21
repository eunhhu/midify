import { identity } from '../identity.ts'
import { Elysia, t } from 'elysia'
import {
  addToPlaylist,
  copyShared,
  createPlaylist,
  deletePlaylist,
  followShared,
  getPlaylist,
  getShared,
  listFollowed,
  likedItunesIds,
  likedTracks,
  listPlaylists,
  HISTORY_CURSOR,
  moveInPlaylist,
  playHistory,
  recentTracks,
  recordPlay,
  removeFromPlaylist,
  setLike,
  sharedTrackIds,
  sharePlaylist,
  unsharePlaylist,
  updatePlaylist,
} from '../library/library.ts'
import { ensureTracks } from '../library/tracks.ts'
import { queueFor, setTracks } from '../queue/service.ts'
import { Id, ItunesIds, Key, num, denyAnonymous, ShareToken } from './common.ts'

export const libraryRoutes = new Elysia({ prefix: '/api' }).use(identity).onBeforeHandle(denyAnonymous)
  // ---- 좋아요
  .get('/likes', ({ user }) => likedTracks(user!))
  .get('/likes/ids', ({ user }) => likedItunesIds(user!))
  .put('/likes/:itunesId', async ({ user, params }) => ({ ok: await setLike(user!, num(params.itunesId), true) }), {
    params: t.Object({ itunesId: Key }),
  })
  .delete('/likes/:itunesId', async ({ user, params }) => ({ ok: await setLike(user!, num(params.itunesId), false) }), {
    params: t.Object({ itunesId: Key }),
  })

  // ---- 플레이리스트
  .get('/playlists', ({ user }) => listPlaylists(user!))
  .post(
    '/playlists',
    async ({ user, body }) => {
      const ids = body.fromQueue
        ? (await queueFor(user!)).trackIds
        : body.itunesIds
          ? await ensureTracks(body.itunesIds, user!)
          : []
      return createPlaylist(user!, body.name, ids)
    },
    {
      body: t.Object({
        name: t.String({ minLength: 1, maxLength: 80 }),
        /** 지금 큐를 그대로 저장 */
        fromQueue: t.Optional(t.Boolean()),
        itunesIds: t.Optional(ItunesIds),
      }),
    },
  )
  .get('/playlists/:id', async ({ user, params, status }) => (await getPlaylist(user!, num(params.id))) ?? status(404, 'not found'), {
    params: t.Object({ id: Id }),
  })
  .patch(
    '/playlists/:id',
    async ({ user, params, body, status }) => ((await updatePlaylist(user!, num(params.id), body)) ? { ok: true } : status(404, 'not found')),
    { params: t.Object({ id: Id }), body: t.Object({ name: t.Optional(t.String({ minLength: 1, maxLength: 80 })) }) },
  )
  .delete('/playlists/:id', async ({ user, params, status }) => ((await deletePlaylist(user!, num(params.id))) ? { ok: true } : status(404, 'not found')), {
    params: t.Object({ id: Id }),
  })
  .post(
    '/playlists/:id/tracks',
    async ({ user, params, body, status }) => {
      const added = await addToPlaylist(user!, num(params.id), body.itunesIds, body.at)
      return added === null ? status(404, 'not found') : { added }
    },
    { params: t.Object({ id: Id }), body: t.Object({ itunesIds: ItunesIds, at: t.Optional(t.Integer({ minimum: 0 })) }) },
  )
  /** 끌어서 순서 바꾸기 */
  .post(
    '/playlists/:id/move',
    async ({ user, params, body, status }) => {
      const r = await moveInPlaylist(user!, num(params.id), body.from, body.to)
      return r === null ? status(404, 'not found') : r ? { ok: true } : status(400, 'bad index')
    },
    { params: t.Object({ id: Id }), body: t.Object({ from: t.Integer({ minimum: 0 }), to: t.Integer({ minimum: 0 }) }) },
  )
  .delete(
    '/playlists/:id/tracks/:index',
    async ({ user, params, status }) => ((await removeFromPlaylist(user!, num(params.id), num(params.index))) ? { ok: true } : status(404, 'not found')),
    { params: t.Object({ id: Id, index: Id }) },
  )
  .post(
    '/playlists/:id/play',
    async ({ user, params, body, status }) => {
      const pl = await getPlaylist(user!, num(params.id))
      if (!pl || pl.trackIds.length === 0) return status(404, 'empty playlist')
      // 셔플 재생 = 셔플을 켜고 재생 (끄면 원래 순서로 돌아갈 수 있게). 그냥 재생은 지금 셔플 상태대로
      return setTracks(user!, pl.trackIds, 'replace', body.shuffle ? { shuffle: true } : { startAt: body.startAt })
    },
    { params: t.Object({ id: Id }), body: t.Object({ startAt: t.Optional(t.Integer({ minimum: 0 })), shuffle: t.Optional(t.Boolean()) }) },
  )

  // ---- 공유: 링크(/s/토큰)를 가진 회원은 보고 듣고 팔로우할 수 있다. 로그인은 늘 필요하다 (음원이 밖으로 새지 않게)
  .post(
    '/playlists/:id/share',
    async ({ user, params, status }) => {
      const token = await sharePlaylist(user!, num(params.id))
      return token ? { shareToken: token } : status(404, 'not found')
    },
    { params: t.Object({ id: Id }) },
  )
  .delete(
    '/playlists/:id/share',
    async ({ user, params, status }) => ((await unsharePlaylist(user!, num(params.id))) ? { ok: true } : status(404, 'not found')),
    { params: t.Object({ id: Id }) },
  )
  .get('/followed', ({ user }) => listFollowed(user!))
  .get('/shared/:token', async ({ user, params, status }) => (await getShared(user!, params.token)) ?? status(404, 'not found'), {
    params: t.Object({ token: ShareToken }),
  })
  .put(
    '/shared/:token/follow',
    async ({ user, params, status }) => {
      const r = await followShared(user!, params.token, true)
      return r === null ? status(404, 'not found') : r ? { ok: true } : status(400, 'own playlist')
    },
    { params: t.Object({ token: ShareToken }) },
  )
  .delete(
    '/shared/:token/follow',
    async ({ user, params, status }) => ((await followShared(user!, params.token, false)) === null ? status(404, 'not found') : { ok: true }),
    { params: t.Object({ token: ShareToken }) },
  )
  .post('/shared/:token/copy', async ({ user, params, status }) => (await copyShared(user!, params.token)) ?? status(404, 'not found'), {
    params: t.Object({ token: ShareToken }),
  })
  .post(
    '/shared/:token/play',
    async ({ user, params, body, status }) => {
      const ids = await sharedTrackIds(user!, params.token)
      if (!ids?.length) return status(404, 'empty playlist')
      return setTracks(user!, ids, 'replace', body.shuffle ? { shuffle: true } : { startAt: body.startAt })
    },
    {
      params: t.Object({ token: ShareToken }),
      body: t.Object({ startAt: t.Optional(t.Integer({ minimum: 0 })), shuffle: t.Optional(t.Boolean()) }),
    },
  )

  // ---- 재생 기록
  .post('/plays', async ({ user, body }) => ({ recorded: await recordPlay(user!, body) }), {
    body: t.Object({
      trackId: t.Integer({ minimum: 1 }),
      prevTrackId: t.Optional(t.Nullable(t.Integer({ minimum: 1 }))),
      listenedSec: t.Number({ minimum: 0 }),
      completed: t.Boolean(),
      /** 들은 때 (ISO). 오프라인에서 들은 기록을 나중에 보낼 때. 없으면 지금 */
      playedAt: t.Optional(t.String({ format: 'date-time', maxLength: 40 })),
    }),
  })
  .get('/recent', ({ user }) => recentTracks(user!))
  /** 재생 기록 (곡마다 한 줄, 마지막으로 들은 순). 다음 쪽은 앞 응답의 next를 before로 */
  .get('/history', ({ user, query }) => playHistory(user!, { before: query.before, limit: query.limit ? Number(query.limit) : undefined }), {
    query: t.Object({
      before: t.Optional(t.String({ pattern: HISTORY_CURSOR, maxLength: 40 })),
      limit: t.Optional(t.String({ pattern: '^[0-9]{1,3}$' })),
    }),
  })

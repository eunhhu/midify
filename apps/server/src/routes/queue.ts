import { identity } from '../identity.ts'
import { Elysia, t } from 'elysia'
import { autofill } from '../queue/autofill.ts'
import { addToQueue, clearQueue, moveInQueue, removeFromQueue, setCursor, setShuffle, stateFor } from '../queue/service.ts'
import { Id, ItunesIds, num, denyAnonymous } from './common.ts'

export const queueRoutes = new Elysia({ prefix: '/api/queue' }).use(identity).onBeforeHandle(denyAnonymous)
  .get('/', ({ user }) => stateFor(user!))
  .post('/items', ({ user, body }) => addToQueue(user!, body.itunesIds, body.mode, { after: body.after, startAt: body.startAt, shuffle: body.shuffle }), {
    body: t.Object({
      itunesIds: ItunesIds,
      mode: t.Union([t.Literal('replace'), t.Literal('append'), t.Literal('next')]),
      /** mode=next: 이 인덱스 뒤에 (기본: 지금 곡 뒤) */
      after: t.Optional(t.Integer({ minimum: -1 })),
      /** mode=replace: 이 인덱스부터 재생 (목록에서 특정 곡을 눌렀을 때) */
      startAt: t.Optional(t.Integer({ minimum: 0 })),
      /** mode=replace: 셔플을 켜고(true)/끄고(false) 재생. 없으면 지금 셔플 상태대로 */
      shuffle: t.Optional(t.Boolean()),
    }),
  })
  /** 셔플 켜기/끄기 (지금 곡은 끊지 않고 나머지 순서만) */
  .post('/shuffle', ({ user, body }) => setShuffle(user!, body.on), { body: t.Object({ on: t.Boolean() }) })
  .delete(
    '/items/:index',
    async ({ user, params, query, status }) =>
      (await removeFromQueue(user!, num(params.index), query.version)) ?? status(409, 'queue changed'),
    { params: t.Object({ index: Id }), query: t.Object({ version: t.Numeric() }) },
  )
  /** 끌어서 순서 바꾸기 */
  .post(
    '/move',
    async ({ user, body, status }) => (await moveInQueue(user!, body.from, body.to, body.version)) ?? status(409, 'queue changed'),
    { body: t.Object({ version: t.Integer(), from: t.Integer({ minimum: 0 }), to: t.Integer({ minimum: 0 }) }) },
  )
  .post('/clear', ({ user }) => clearQueue(user!))
  .put('/cursor', async ({ user, body }) => ({ ok: await setCursor(user!, body) }), {
    body: t.Object({ version: t.Integer(), index: t.Integer({ minimum: 0 }), positionSec: t.Number({ minimum: 0 }) }),
  })
  .post('/autofill', ({ user }) => autofill(user!))

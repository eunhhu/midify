/** 음원 올리기 (library/uploads.ts). 로그인해야 하고, 고치기·지우기는 올린 사람만 */
import { Elysia, t } from 'elysia'
import { identity } from '../identity.ts'
import { createUpload, deleteUpload, myUploads, UPLOAD_MAX_BYTES, UPLOAD_MAX_SEC, UploadError, updateUpload, uploadQuotaBytes, uploadsEnabled, usedBytes } from '../library/uploads.ts'
import { denyAnonymous, Id, num } from './common.ts'

export const uploadRoutes = new Elysia({ prefix: '/api' })
  .use(identity)
  .onBeforeHandle(denyAnonymous)
  /** 올리기 화면이 먼저 본다: 이 서버에서 되는지(ffmpeg), 한도, 쓴 양 */
  .get('/uploads/config', async ({ user }) => ({
    enabled: uploadsEnabled(),
    maxBytes: UPLOAD_MAX_BYTES,
    maxSec: UPLOAD_MAX_SEC,
    quotaBytes: uploadQuotaBytes(),
    usedBytes: await usedBytes(user!),
  }))
  .get('/uploads', ({ user }) => myUploads(user!))
  .post(
    '/uploads',
    async ({ user, body, status }) => {
      try {
        return await createUpload(user!, body.file, body.file.name || 'upload', body.public === 'true')
      } catch (e) {
        if (!(e instanceof UploadError)) throw e
        const code = e.code === 'too_big' ? 413 : e.code === 'busy' ? 429 : e.code === 'disabled' ? 503 : 400
        return status(code, { error: `upload_${e.code}`, message: e.message })
      }
    },
    {
      // 크기는 createUpload가 본다 (Cloudflare 한도에 맞춘 값으로, 알아듣게)
      body: t.Object({ file: t.File(), public: t.Optional(t.Union([t.Literal('true'), t.Literal('false')])) }),
    },
  )
  .patch(
    '/uploads/:id',
    async ({ user, params, body, status }) => (await updateUpload(user!, num(params.id), body)) ?? status(404, 'not found'),
    {
      params: t.Object({ id: Id }),
      body: t.Object({
        title: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
        artist: t.Optional(t.String({ minLength: 1, maxLength: 200 })),
        album: t.Optional(t.Nullable(t.String({ maxLength: 200 }))),
        isPublic: t.Optional(t.Boolean()),
      }),
    },
  )
  .delete('/uploads/:id', async ({ user, params, status }) => ((await deleteUpload(user!, num(params.id))) ? { ok: true } : status(404, 'not found')), {
    params: t.Object({ id: Id }),
  })

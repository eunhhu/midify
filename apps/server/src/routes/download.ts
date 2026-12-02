/**
 * 맥 앱 받기. 로그인 전 첫 화면에서 받으므로 공개다 → 정해진 파일만 내보내고 경로를 입력으로 받지 않는다.
 * 파일은 deploy/mac.sh가 DOWNLOADS_DIR(기본 data/downloads)에 올린다. 없으면 404 (첫 화면은 버튼을 숨김).
 *
 * 자동 업데이트: 맥 앱이 GET /api/app/mac의 build를 제 빌드 번호와 비교해, 더 새로우면 update.url의 앱 묶음(Apple Archive)을
 * 받아 sha256과 서명을 확인한 뒤 스스로 바꿔 끼운다. 서명 키는 배포하는 맥에만 있고 앱엔 공개 키가 들어 있어서,
 * 이 서버(공유 Pi)의 파일이 바뀌어도 서명이 맞지 않으면 설치하지 않는다.
 */
import { join } from 'node:path'
import { Elysia } from 'elysia'
import { env } from '../env.ts'

/** 디스크 이미지: 열면 midify를 응용 프로그램 폴더로 끌어다 놓는 창이 뜬다 */
const MAC_DMG = 'midify-mac.dmg'
/** 자동 업데이트용 앱 묶음 (aa archive, midify.app 통째로) */
const MAC_UPDATE = 'midify-mac.aar'
/** { version, build, sha256, signature } — deploy/mac.sh가 dmg와 같이 올린다 */
const MAC_META = 'midify-mac.json'
const INFO = '/api/app/mac'
const FILE = '/api/download/mac'
const UPDATE_FILE = '/api/download/mac-update'
export const PUBLIC_DOWNLOADS = [INFO, FILE, UPDATE_FILE]

const download = (name: string) => Bun.file(join(env.downloadsDir, name))

type Meta = { version?: unknown; build?: unknown; sha256?: unknown; signature?: unknown }
const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null)

export const downloadRoutes = new Elysia()
  .get(INFO, async ({ status }) => {
    const dmg = download(MAC_DMG)
    if (!(await dmg.exists())) return status(404, { error: 'not_found', message: '아직 올린 맥 앱이 없어요' })
    const meta = (await download(MAC_META)
      .json()
      .catch(() => ({}))) as Meta
    const build = typeof meta.build === 'number' && Number.isSafeInteger(meta.build) && meta.build > 0 ? meta.build : null
    const sha256 = str(meta.sha256)
    const signature = str(meta.signature)
    const archive = download(MAC_UPDATE)
    // 빌드 번호·해시·서명이 다 있어야 자동 업데이트를 알린다 (하나라도 없으면 앱은 dmg로 받으라고만 한다)
    const update = build && sha256 && signature && (await archive.exists()) ? { url: UPDATE_FILE, size: archive.size, sha256, signature } : null
    return {
      url: FILE,
      size: dmg.size,
      version: str(meta.version),
      build,
      updatedAt: new Date(dmg.lastModified).toISOString(),
      update,
    }
  })
  .get(FILE, async ({ set, status }) => {
    const f = download(MAC_DMG)
    if (!(await f.exists())) return status(404, 'not found')
    set.headers['content-type'] = 'application/x-apple-diskimage'
    set.headers['content-disposition'] = `attachment; filename="${MAC_DMG}"`
    set.headers['cache-control'] = 'no-cache'
    return f
  })
  .get(UPDATE_FILE, async ({ set, status }) => {
    const f = download(MAC_UPDATE)
    if (!(await f.exists())) return status(404, 'not found')
    set.headers['content-type'] = 'application/octet-stream'
    set.headers['content-disposition'] = `attachment; filename="${MAC_UPDATE}"`
    set.headers['cache-control'] = 'no-cache'
    return f
  })

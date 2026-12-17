/**
 * 데스크톱 앱 받기 (맥·Windows·Linux). 로그인 전 첫 화면에서 받으므로 공개다 → 정해진 파일만 내보내고 경로를 입력으로 받지 않는다.
 * 파일은 deploy/mac.sh · deploy/windows.sh · deploy/linux-app.sh가 DOWNLOADS_DIR(기본 data/downloads)에 올린다. 없으면 404 (첫 화면은 버튼을 숨김).
 *
 * 자동 업데이트: 앱이 GET /api/app/{mac,windows}의 build를 제 빌드 번호와 비교해, 더 새로우면 update.url의 파일을
 * 받아 sha256과 서명을 확인한 뒤 스스로 바꿔 끼운다. 서명 키는 배포하는 맥에만 있고 앱엔 공개 키가 들어 있어서,
 * 이 서버(공유 Pi)의 파일이 바뀌어도 서명이 맞지 않으면 설치하지 않는다.
 *   맥: 디스크 이미지(dmg)는 처음 설치용, 업데이트는 앱 묶음(midify-mac.aar, Apple Archive)
 *   Windows: 설치 파일(NSIS setup.exe) 하나로 처음 설치도 업데이트도 (앱이 조용히 실행: /S /UPDATE)
 *   Linux: 패키지(.deb) 설치엔 관리자 권한이 필요해 스스로 바꾸지 않는다 → 해시·서명 없이 올리고, 앱은 새 빌드를 알리기만 한다
 */
import { join } from 'node:path'
import { Elysia } from 'elysia'
import { env } from '../env.ts'

type Platform = {
  /** 처음 설치용 */
  file: string
  contentType: string
  /** 자동 업데이트용 (없으면 처음 설치 파일을 그대로) */
  update: string | null
  /** { version, build, sha256, signature } — 배포 스크립트가 같이 올린다. sha256은 업데이트 파일의 해시 */
  meta: string
  noun: string
}

const PLATFORMS = {
  mac: {
    file: 'midify-mac.dmg',
    contentType: 'application/x-apple-diskimage',
    update: 'midify-mac.aar',
    meta: 'midify-mac.json',
    noun: '맥 앱',
  },
  windows: {
    file: 'midify-windows-setup.exe',
    contentType: 'application/vnd.microsoft.portable-executable',
    update: null,
    meta: 'midify-windows.json',
    noun: 'Windows 앱',
  },
  linux: {
    file: 'midify-linux.deb',
    contentType: 'application/vnd.debian.binary-package',
    update: null,
    meta: 'midify-linux.json',
    noun: 'Linux 앱',
  },
} satisfies Record<string, Platform>

const info = (os: string) => `/api/app/${os}`
const fileUrl = (os: string) => `/api/download/${os}`
const updateUrl = (os: string) => `/api/download/${os}-update`

export const PUBLIC_DOWNLOADS = Object.entries(PLATFORMS).flatMap(([os, p]) =>
  p.update ? [info(os), fileUrl(os), updateUrl(os)] : [info(os), fileUrl(os)],
)

const download = (name: string) => Bun.file(join(env.downloadsDir, name))

type Meta = { version?: unknown; build?: unknown; sha256?: unknown; signature?: unknown }
const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null)

function serve(name: string, contentType: string, set: { headers: Record<string, string | number> }) {
  set.headers['content-type'] = contentType
  set.headers['content-disposition'] = `attachment; filename="${name}"`
  set.headers['cache-control'] = 'no-cache'
  return download(name)
}

export const downloadRoutes = new Elysia()
for (const [os, p] of Object.entries(PLATFORMS) as [string, Platform][]) {
  downloadRoutes
    .get(info(os), async ({ status }) => {
      const main = download(p.file)
      if (!(await main.exists())) return status(404, { error: 'not_found', message: `아직 올린 ${p.noun}이 없어요` })
      const meta = (await download(p.meta)
        .json()
        .catch(() => ({}))) as Meta
      const build = typeof meta.build === 'number' && Number.isSafeInteger(meta.build) && meta.build > 0 ? meta.build : null
      const sha256 = str(meta.sha256)
      const signature = str(meta.signature)
      const archive = p.update ? download(p.update) : main
      // 빌드 번호·해시·서명이 다 있어야 자동 업데이트를 알린다 (하나라도 없으면 앱은 처음 설치 파일을 받으라고만 한다)
      const update =
        build && sha256 && signature && (await archive.exists())
          ? { url: p.update ? updateUrl(os) : fileUrl(os), size: archive.size, sha256, signature }
          : null
      return {
        url: fileUrl(os),
        size: main.size,
        version: str(meta.version),
        build,
        updatedAt: new Date(main.lastModified).toISOString(),
        update,
      }
    })
    .get(fileUrl(os), async ({ set, status }) => {
      if (!(await download(p.file).exists())) return status(404, 'not found')
      return serve(p.file, p.contentType, set)
    })
  const update = p.update
  if (update) {
    downloadRoutes.get(updateUrl(os), async ({ set, status }) => {
      if (!(await download(update).exists())) return status(404, 'not found')
      return serve(update, 'application/octet-stream', set)
    })
  }
}

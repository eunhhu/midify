/**
 * 음원 올리기 (서버 library/uploads.ts). 파일을 고르면 하나씩 올리고(진행률), 서버가 뒤에서 바꾸는 동안 목록을 다시 받아 본다.
 * 공개: 회원 누구나 · 검색·홈에 나온다. 나만: 나, 그리고 내가 공유 중인 플레이리스트로 받은 사람
 */
import type { UploadInfo } from '@midify/server'
import { createSignal } from 'solid-js'
import { api, unwrap } from './api.ts'
import { serverMessage, tr } from './i18n.ts'
import { observeGlobal, queryClient } from './query.ts'
import { askConfirm, askText, toast, toastError } from './ui.ts'

export type { UploadInfo }

export const uploadConfigQuery = observeGlobal({
  queryKey: ['uploads', 'config'],
  queryFn: () => unwrap(api.uploads.config.get()),
  staleTime: 5 * 60_000,
})

/** 지금 올리는 중인 파일들 (화면 위에 진행률로) */
export interface Sending {
  id: number
  name: string
  /** 0~1. 1이면 다 보냈고 서버가 확인하는 중 */
  progress: number
}
const [sending, setSending] = createSignal<Sending[]>([])
export { sending }

const ACCEPT = 'audio/*,.mp3,.m4a,.aac,.flac,.wav,.aif,.aiff,.ogg,.opus,.wma'

/** 파일 고르기 (사용자가 누른 그 자리에서 불러야 열린다) */
export function pickFiles(onPicked: (files: File[]) => void) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = ACCEPT
  input.multiple = true
  input.onchange = () => {
    const files = [...(input.files ?? [])]
    if (files.length) onPicked(files)
  }
  input.click()
}

let nextId = 1

/** 하나 올리기: fetch는 올라가는 진행률을 못 줘서 XHR */
function send(file: File, isPublic: boolean, onProgress: (p: number) => void): Promise<UploadInfo> {
  return new Promise((resolve, reject) => {
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('public', String(isPublic))
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/uploads')
    xhr.withCredentials = true
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    xhr.onload = () => {
      let body: unknown = xhr.responseText
      try {
        body = JSON.parse(xhr.responseText)
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as UploadInfo)
      else reject(new Error(serverMessage(body) ?? (xhr.status === 413 ? tr('upload.tooBig') : `HTTP ${xhr.status}`)))
    }
    xhr.onerror = () => reject(new Error(tr('upload.network')))
    xhr.send(form)
  })
}

/** 고른 파일들을 차례로 올린다. 크기는 먼저 여기서 본다 (터널이 큰 요청을 그냥 끊는다) */
export async function uploadFiles(files: File[], isPublic: boolean) {
  const max = uploadConfigQuery.data?.maxBytes ?? 90 * 1024 * 1024
  let ok = 0
  for (const file of files) {
    if (file.size > max) {
      toast(tr('upload.tooBigNamed', file.name, Math.round(max / 1024 / 1024)), { tone: 'error' })
      continue
    }
    const id = nextId++
    setSending((l) => [...l, { id, name: file.name, progress: 0 }])
    try {
      await send(file, isPublic, (p) => setSending((l) => l.map((s) => (s.id === id ? { ...s, progress: p } : s))))
      ok++
      void queryClient.invalidateQueries({ queryKey: ['uploads'] })
    } catch (e) {
      toastError(e, tr('upload.failedNamed', file.name))
    } finally {
      setSending((l) => l.filter((s) => s.id !== id))
    }
  }
  if (ok) toast(tr('upload.sent', ok))
}

const refresh = () => {
  void queryClient.invalidateQueries({ queryKey: ['uploads'] })
  void queryClient.invalidateQueries({ queryKey: ['home'] })
  void queryClient.invalidateQueries({ queryKey: ['queue'] })
}

export async function setUploadPublic(u: Pick<UploadInfo, 'trackId' | 'title'>, isPublic: boolean) {
  try {
    await unwrap(api.uploads({ id: u.trackId! }).patch({ isPublic }))
    refresh()
    toast(tr(isPublic ? 'upload.nowPublic' : 'upload.nowPrivate', u.title))
  } catch (e) {
    toastError(e, tr('upload.saveFailed'))
  }
}

export async function editUpload(u: Pick<UploadInfo, 'trackId' | 'title' | 'artist'>, field: 'title' | 'artist') {
  const v = await askText({ title: tr(field === 'title' ? 'upload.editTitle' : 'upload.editArtist'), initial: u[field], confirm: tr('common.save') })
  if (!v?.trim() || v.trim() === u[field]) return
  try {
    await unwrap(api.uploads({ id: u.trackId! }).patch({ [field]: v.trim() }))
    refresh()
  } catch (e) {
    toastError(e, tr('upload.saveFailed'))
  }
}

export async function deleteUpload(u: Pick<UploadInfo, 'trackId' | 'title'>) {
  const ok = await askConfirm({ title: tr('upload.deleteTitle', u.title), body: tr('upload.deleteBody'), confirm: tr('common.delete'), danger: true })
  if (!ok) return
  try {
    await unwrap(api.uploads({ id: u.trackId! }).delete())
    refresh()
    void queryClient.invalidateQueries({ queryKey: ['playlists'] })
    toast(tr('upload.deleted', u.title))
  } catch (e) {
    toastError(e, tr('upload.deleteFailed'))
  }
}

/** 1.2GB 같은 모양 */
export const fmtBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}GB` : `${Math.max(0, Math.round(n / 1e6))}MB`)

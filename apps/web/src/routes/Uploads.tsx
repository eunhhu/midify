/** 올린 곡 (보관함 → 올린 곡, /library/uploads). 올리기·공개 범위·이름 고치기·지우기 (lib/uploads.ts) */
import Globe from 'lucide-solid/icons/globe'
import Lock from 'lucide-solid/icons/lock'
import Pencil from 'lucide-solid/icons/pencil'
import Trash from 'lucide-solid/icons/trash'
import Upload from 'lucide-solid/icons/upload'
import UserRound from 'lucide-solid/icons/user-round'
import { createEffect, For, onCleanup, Show } from 'solid-js'
import { openMenu, type MenuItem } from '../components/Menu.tsx'
import { ErrorNote, PageTitle } from '../components/Shelf.tsx'
import { TrackList, TrackListSkeleton } from '../components/TrackRow.tsx'
import { api, unwrap } from '../lib/api.ts'
import { tr } from '../lib/i18n.ts'
import { createQ, queryClient } from '../lib/query.ts'
import { playTracks } from '../lib/queue.ts'
import { deleteUpload, editUpload, fmtBytes, pickFiles, sending, setUploadPublic, uploadConfigQuery, uploadFiles, type UploadInfo } from '../lib/uploads.ts'

/** 올리기 전에 공개 범위부터 (파일 고르기는 누른 그 자리에서 열어야 해서 메뉴 항목이 바로 연다) */
export function startUpload(anchor: HTMLElement) {
  openMenu(
    anchor,
    [
      { label: tr('upload.asPrivate'), hint: tr('upload.privateHint'), icon: Lock, run: () => pickFiles((f) => void uploadFiles(f, false)) },
      { label: tr('upload.asPublic'), hint: tr('upload.publicHint'), icon: Globe, run: () => pickFiles((f) => void uploadFiles(f, true)) },
    ],
    tr('upload.title'),
  )
}

function itemMenu(u: UploadInfo): MenuItem[] {
  return [
    u.isPublic
      ? { label: tr('upload.makePrivate'), hint: tr('upload.privateHint'), icon: Lock, run: () => void setUploadPublic(u, false) }
      : { label: tr('upload.makePublic'), hint: tr('upload.publicHint'), icon: Globe, run: () => void setUploadPublic(u, true) },
    { label: tr('upload.editTitle'), icon: Pencil, run: () => void editUpload(u, 'title') },
    { label: tr('upload.editArtist'), icon: UserRound, run: () => void editUpload(u, 'artist') },
    { label: tr('common.delete'), icon: Trash, danger: true, run: () => void deleteUpload(u) },
  ]
}

export function UploadsPage() {
  const q = createQ(() => ({ queryKey: ['uploads', 'mine'], queryFn: () => unwrap(api.uploads.get()) }))
  const cfg = () => uploadConfigQuery.data
  const list = () => q.data ?? []
  const playable = () => list().filter((u) => u.status === 'ready')

  // 서버가 바꾸는 중인 곡이 있으면 잠깐씩 다시 본다
  createEffect(() => {
    if (!list().some((u) => u.status === 'processing')) return
    const t = setInterval(() => void queryClient.invalidateQueries({ queryKey: ['uploads', 'mine'] }), 2000)
    onCleanup(() => clearInterval(t))
  })

  return (
    <div class="pb-10">
      <PageTitle
        sub={cfg()?.enabled ? tr('upload.usage', fmtBytes(cfg()!.usedBytes), fmtBytes(cfg()!.quotaBytes)) : undefined}
        right={
          <Show when={cfg()?.enabled}>
            <button
              class="flex shrink-0 items-center gap-1.5 rounded-full bg-accent-strong px-4 py-2 text-sm font-medium text-white hover:opacity-90"
              onClick={(e) => startUpload(e.currentTarget)}
              data-testid="upload-button"
            >
              <Upload class="size-4" /> {tr('upload.button')}
            </button>
          </Show>
        }
      >
        {tr('nav.uploads')}
      </PageTitle>

      <div class="px-4 md:px-8">
        <Show when={cfg() && !cfg()!.enabled}>
          <p class="text-dim">{tr('upload.disabled')}</p>
        </Show>
        <p class="mb-4 max-w-xl text-sm leading-relaxed text-faint">{tr('upload.explain')}</p>

        {/* 올리는 중 */}
        <For each={sending()}>
          {(s) => (
            <div class="mb-2 rounded-xl bg-white/[0.05] px-4 py-3" role="status">
              <div class="flex items-center justify-between gap-3 text-sm">
                <span class="truncate">{s.name}</span>
                <span class="shrink-0 tabular-nums text-dim">{s.progress < 1 ? `${Math.round(s.progress * 100)}%` : tr('upload.checking')}</span>
              </div>
              <div class="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
                <div class="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(s.progress * 100)}%` }} />
              </div>
            </div>
          )}
        </For>
      </div>

      <Show when={!q.isError} fallback={<ErrorNote error={q.error} />}>
        <Show when={q.data} fallback={<div class="px-2 md:px-6"><TrackListSkeleton rows={4} /></div>}>
          <Show when={list().length} fallback={<p class="px-4 pt-4 text-dim md:px-8">{tr('upload.empty')}</p>}>
            <div class="px-2 md:px-6">
              <TrackList
                tracks={list()}
                showStatus
                onPlay={(i) => {
                  const u = list()[i]!
                  if (u.status !== 'ready') return
                  void playTracks(
                    playable().map((t) => t.itunesId),
                    playable().indexOf(u),
                  )
                }}
                meta={(t) => {
                  const u = t as UploadInfo
                  return (
                    <span class="flex items-center gap-1 text-xs text-faint" title={tr(u.isPublic ? 'upload.public' : 'upload.private')}>
                      <Show when={u.isPublic} fallback={<Lock class="size-3.5" />}>
                        <Globe class="size-3.5" />
                      </Show>
                      <Show when={u.status === 'failed' && u.error}>
                        <span class="max-w-40 truncate text-danger">{u.error}</span>
                      </Show>
                    </span>
                  )
                }}
                menu={(t) => itemMenu(t as UploadInfo)}
              />
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  )
}

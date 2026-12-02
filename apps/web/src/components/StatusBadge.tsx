import LoaderCircle from 'lucide-solid/icons/loader-circle'
import { Show } from 'solid-js'
import { STATUS_LABEL } from '../lib/format.ts'

/** 서버가 아직 곡을 준비 중일 때 (찾는 중·받는 중·실패) */
export function StatusBadge(p: { status: string }) {
  const failed = () => p.status === 'failed'
  return (
    <span
      class={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-[11px] font-medium ${failed() ? 'bg-danger/15 text-danger' : 'bg-accent/15 text-accent'}`}
    >
      <Show when={!failed() && p.status !== 'pending'}>
        <LoaderCircle class="size-3 animate-spin" />
      </Show>
      {STATUS_LABEL[p.status] ?? p.status}
    </span>
  )
}

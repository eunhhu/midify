/**
 * PC 로그인 승인 (나 → PC 로그인, /settings/pair[/코드]). 서버 qrLogin.ts.
 * PC 로그인 화면의 QR을 이 화면 카메라로 찍거나(휴대폰 기본 카메라로 찍으면 아이폰에선 앱이 아니라 사파리가 열린다),
 * QR 밑의 코드를 입력 → 어떤 기기가 요청했는지 보고 승인. 승인하면 그 PC가 내 계정으로 들어간다
 */
import Camera from 'lucide-solid/icons/camera'
import Check from 'lucide-solid/icons/check'
import Monitor from 'lucide-solid/icons/monitor'
import ShieldAlert from 'lucide-solid/icons/shield-exclamation-point'
import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import { PageTitle } from '../components/Shelf.tsx'
import { api, ApiError, unwrap } from '../lib/api.ts'
import { tr } from '../lib/i18n.ts'
import { goUp } from '../lib/nav.ts'
import { formatPairCode, normalizePairCode, pairCodeOf } from '../lib/pairCode.ts'
import { isMobile } from '../lib/platform.ts'
import { canScan, startScan } from '../lib/qrScan.ts'

type Device = { os: string; app: string }
type Info = { device: Device; ageSec: number; expiresInSec: number }

const OS: Record<string, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux', chromeos: 'ChromeOS', ios: 'iPhone · iPad', android: 'Android' }
const APP: Record<string, string> = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', safari: 'Safari', whale: 'Whale', opera: 'Opera' }

/** 서버가 정해 준 말로만 기기 이름 (요청한 쪽이 적어 보낸 글은 쓰지 않는다) */
export function deviceLabel(d: Device): string {
  const os = OS[d.os] ?? tr('pair.unknownDevice')
  const app = d.app === 'mac-app' ? tr('pair.macApp') : d.app === 'desktop-app' ? tr('pair.desktopApp') : d.app === 'samsung' ? tr('pair.samsung') : (APP[d.app] ?? tr('pair.browser'))
  return `${os} · ${app}`
}

const failMessage = (e: unknown) => (e instanceof ApiError && e.status === 404 ? tr('pair.notFound') : e instanceof Error ? e.message : tr('pair.failed'))

export function PairPage(p: { code?: string }) {
  const [input, setInput] = createSignal(p.code ? formatPairCode(p.code) : '')
  const [code, setCode] = createSignal<string | null>(null)
  const [info, setInfo] = createSignal<Info | null>(null)
  const [stage, setStage] = createSignal<'enter' | 'scan' | 'confirm' | 'approved' | 'denied'>('enter')
  const [error, setError] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  let video!: HTMLVideoElement
  let stopScan: (() => void) | null = null
  onCleanup(() => stopScan?.())

  const look = async (c: string) => {
    setBusy(true)
    setError(null)
    try {
      const r = await unwrap(api.qr({ code: c }).get())
      setCode(c)
      setInfo(r as Info)
      setStage('confirm')
    } catch (e) {
      setStage('enter')
      setError(failMessage(e))
    } finally {
      setBusy(false)
    }
  }

  onMount(() => {
    if (p.code) void look(p.code)
  })

  const submit = (e: Event) => {
    e.preventDefault()
    const c = normalizePairCode(input())
    if (!c) return setError(tr('pair.badCode'))
    void look(c)
  }

  const scan = async () => {
    setError(null)
    setStage('scan')
    try {
      stopScan = await startScan(video, (text) => {
        const c = pairCodeOf(text)
        if (c === 'elsewhere') {
          setError(tr('pair.elsewhere'))
          return false
        }
        if (!c) return false
        stopScan = null
        setInput(formatPairCode(c))
        void look(c)
        return true
      })
    } catch {
      setStage('enter')
      setError(tr('pair.noCamera'))
    }
  }
  const cancelScan = () => {
    stopScan?.()
    stopScan = null
    setStage('enter')
  }

  const decide = async (approve: boolean) => {
    const c = code()
    if (!c || busy()) return
    setBusy(true)
    setError(null)
    try {
      await unwrap(approve ? api.qr({ code: c }).approve.post() : api.qr({ code: c }).deny.post())
      setStage(approve ? 'approved' : 'denied')
    } catch (e) {
      setError(failMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const btn = 'flex h-12 w-full items-center justify-center gap-2 rounded-full text-[15px] font-semibold disabled:opacity-50'

  return (
    <div class="mx-auto w-full max-w-md pb-10">
      <PageTitle sub={tr('pair.sub')}>{tr('pair.title')}</PageTitle>
      <div class="px-4 md:px-8">
        {/* 1. 코드 넣기 / 카메라 */}
        <Show when={stage() === 'enter' || stage() === 'scan'}>
          <Show when={canScan() && isMobile()}>
            <div class="relative overflow-hidden rounded-2xl bg-white/[0.05]" classList={{ 'aspect-square': stage() === 'scan' }}>
              <video ref={video} class="absolute inset-0 size-full object-cover" classList={{ hidden: stage() !== 'scan' }} playsinline muted />
              <Show
                when={stage() === 'scan'}
                fallback={
                  <button class={`${btn} bg-accent-strong text-white`} onClick={() => void scan()} data-testid="pair-scan">
                    <Camera class="size-5" /> {tr('pair.scan')}
                  </button>
                }
              >
                {/* 가운데 네모: 여기에 QR을 맞추라고 */}
                <div class="pointer-events-none absolute inset-[16%] rounded-2xl border-2 border-white/80 shadow-[0_0_0_999px_rgba(0,0,0,0.35)]" />
                <button class="absolute right-3 bottom-3 rounded-full bg-black/60 px-4 py-2 text-sm font-medium text-white" onClick={cancelScan}>
                  {tr('common.cancel')}
                </button>
              </Show>
            </div>
            <div class="my-5 flex items-center gap-3 text-xs text-faint">
              <span class="h-px flex-1 bg-line" />
              {tr('pair.or')}
              <span class="h-px flex-1 bg-line" />
            </div>
          </Show>
          <form class="flex flex-col gap-3" onSubmit={submit}>
            <label class="text-sm text-dim" for="pair-code">
              {tr('pair.codeLabel')}
            </label>
            <input
              id="pair-code"
              class="h-14 rounded-xl border border-line bg-white/[0.05] px-4 text-center font-mono text-2xl tracking-[0.2em] uppercase outline-none focus:border-accent"
              placeholder="ABCD-1234"
              autocomplete="one-time-code"
              autocapitalize="characters"
              autocorrect="off"
              spellcheck={false}
              maxLength={11}
              value={input()}
              onInput={(e) => setInput(e.currentTarget.value)}
              data-testid="pair-input"
            />
            <button class={`${btn} bg-white/[0.1] hover:bg-white/[0.14]`} disabled={busy() || !input().trim()}>
              {busy() ? tr('common.loading') : tr('pair.next')}
            </button>
          </form>
        </Show>

        {/* 2. 확인: 무엇이 들어오려는지 */}
        <Show when={stage() === 'confirm' && info()}>
          <div class="rounded-2xl bg-white/[0.05] p-5" data-testid="pair-confirm">
            <div class="flex items-center gap-4">
              <div class="grid size-12 shrink-0 place-items-center rounded-full bg-white/[0.08]">
                <Monitor class="size-6" />
              </div>
              <div class="min-w-0">
                <div class="text-lg font-semibold">{deviceLabel(info()!.device)}</div>
                <div class="text-sm text-faint">
                  {formatPairCode(code()!)} · {tr('pair.requested', info()!.ageSec)}
                </div>
              </div>
            </div>
            <p class="mt-5 text-[15px] leading-relaxed">{tr('pair.question')}</p>
            <div class="mt-4 flex gap-3 rounded-xl bg-amber-400/10 p-3 text-sm leading-relaxed text-amber-200">
              <ShieldAlert class="mt-0.5 size-4 shrink-0" />
              <span>{tr('pair.warning')}</span>
            </div>
          </div>
          <div class="mt-5 flex flex-col gap-3">
            <button class={`${btn} bg-accent-strong text-white`} disabled={busy()} onClick={() => void decide(true)} data-testid="pair-approve">
              {tr('pair.approve')}
            </button>
            <button class={`${btn} bg-white/[0.08] hover:bg-white/[0.12]`} disabled={busy()} onClick={() => void decide(false)}>
              {tr('pair.deny')}
            </button>
          </div>
        </Show>

        {/* 3. 끝 */}
        <Show when={stage() === 'approved' || stage() === 'denied'}>
          <div class="flex flex-col items-center gap-3 rounded-2xl bg-white/[0.05] px-5 py-8 text-center" role="status">
            <div class="grid size-12 place-items-center rounded-full" classList={{ 'bg-emerald-500/20 text-emerald-300': stage() === 'approved', 'bg-white/[0.08]': stage() === 'denied' }}>
              <Check class="size-6" />
            </div>
            <div class="text-lg font-semibold">{tr(stage() === 'approved' ? 'pair.approved' : 'pair.denied')}</div>
            <Show when={stage() === 'approved'}>
              <p class="text-sm text-dim">{tr('pair.approvedSub')}</p>
            </Show>
          </div>
          <button class={`${btn} mt-5 bg-white/[0.08] hover:bg-white/[0.12]`} onClick={goUp}>
            {tr('common.done')}
          </button>
        </Show>

        <Show when={error()}>
          <p class="mt-4 text-sm text-[#ff9a7a]" role="alert">
            {error()}
          </p>
        </Show>
      </div>
    </div>
  )
}

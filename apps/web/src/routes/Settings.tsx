import { RouteLink } from '../components/RouteLink.tsx'
import { adminHref, pairHref } from '../lib/nav.ts'
import { createResource, createSignal, For, Show } from 'solid-js'
import { PageTitle } from '../components/Shelf.tsx'
import { api, ApiError, unwrap } from '../lib/api.ts'
import { COUNTRIES } from '../lib/format.ts'
import { me, setYoutubeSource, updateMe } from '../lib/library.ts'
import { desktopApp, desktopInfo, desktopUpdate } from '../lib/desktop.ts'
import { fetchDesktopApp, fmtMB } from '../lib/platform.ts'
import { createQ } from '../lib/query.ts'
import { setHelpOpen, setSingleKeys, singleKeys } from '../lib/keys.ts'
import { askConfirm, toast } from '../lib/ui.ts'
import { OfflineSettings } from '../components/Offline.tsx'
import { forgetUser } from '../lib/offline/store.ts'
import { QueueView } from '../components/QueueView.tsx'
import { YoutubeBadge } from '../components/SourceBadge.tsx'
import { SoundSettings } from '../components/SoundSettings.tsx'
import { player } from '../player/store.ts'
import { LANG_NAME, LANGS, langPref, setLang, tr, type Lang } from '../lib/i18n.ts'

const DEV_COOKIE = 'midify_dev_user'

function switchUser(name: string) {
  const v = name.trim()
  if (!/^[\p{L}\p{N}@._+-]{1,64}$/u.test(v)) return
  document.cookie = `${DEV_COOKIE}=${encodeURIComponent(v)}; path=/; max-age=31536000; samesite=lax`
  location.reload() // 큐·좋아요·플레이어를 통째로 새 사용자로
}

async function logout() {
  if (!(await askConfirm({ title: tr('set.signOutTitle'), body: tr('set.signOutBody'), confirm: tr('set.signOut') }))) return
  await api.auth.logout.post().catch(() => {})
  await forgetUser().catch(() => {}) // 이 기기에 저장한 곡·기록은 다음 사람이 보지 못하게
  location.replace('/') // 새로 열면 로그인 화면
}

/** 내 비밀번호 바꾸기. 아이디 칸(숨김)은 비밀번호 관리자(iCloud 키체인 등)가 어느 계정인지 알게 */
function PasswordForm(p: { onDone: () => void }) {
  const [current, setCurrent] = createSignal('')
  const [next, setNext] = createSignal('')
  const [again, setAgain] = createSignal('')
  const [error, setError] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  const input = 'h-10 w-full rounded-lg border border-line bg-raise px-3 text-[15px] outline-none focus:border-accent'

  const submit = async (e: Event) => {
    e.preventDefault()
    if (busy()) return
    if (next().length < 8) return setError(tr('set.pw.tooShort'))
    if (next() !== again()) return setError(tr('set.pw.mismatch'))
    setBusy(true)
    setError(null)
    try {
      await unwrap(api.me.password.post({ current: current(), next: next() }))
      toast(tr('set.pw.done'))
      p.onDone()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tr('set.pw.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form class="flex flex-col gap-2 border-b border-line pt-1 pb-4" onSubmit={submit}>
      <input type="text" name="username" autocomplete="username" value={me()?.identity ?? ''} readOnly hidden />
      <input class={input} type="password" autocomplete="current-password" aria-label={tr('set.pw.current')} placeholder={tr('set.pw.current')} value={current()} onInput={(e) => setCurrent(e.currentTarget.value)} />
      <input class={input} type="password" autocomplete="new-password" aria-label={tr('set.pw.new')} placeholder={tr('set.pw.newHint')} value={next()} onInput={(e) => setNext(e.currentTarget.value)} />
      <input class={input} type="password" autocomplete="new-password" aria-label={tr('set.pw.again')} placeholder={tr('set.pw.againHint')} value={again()} onInput={(e) => setAgain(e.currentTarget.value)} />
      <Show when={error()}>
        <p class="text-sm text-red-300">{error()}</p>
      </Show>
      <div class="mt-1 flex gap-2">
        <button class="rounded-lg bg-fg px-4 py-2 text-sm font-semibold text-bg disabled:opacity-40" disabled={busy() || !current() || !next() || !again()}>
          {busy() ? tr('set.pw.changing') : tr('set.pw.change')}
        </button>
        <button type="button" class="rounded-lg px-3 py-2 text-sm text-dim hover:text-fg" onClick={() => p.onDone()}>
          {tr('common.cancel')}
        </button>
      </div>
    </form>
  )
}

export function SettingsPage() {
  const [name, setName] = createSignal<string | null>(null)
  const [changingPw, setChangingPw] = createSignal(false)
  const devUsers = createQ(() => ({
    queryKey: ['dev', 'users'],
    queryFn: () => unwrap(api.dev.users.get()),
    enabled: !!me()?.dev,
  }))
  const row = 'flex items-center justify-between gap-4 border-b border-line py-4'
  // 맥·Windows·Linux 브라우저에서 열었으면 데스크톱 앱 받기 (로그인 전 첫 화면에도 있다). 앱 안에선 앱 버전·업데이트
  const [getApp] = createResource(() => fetchDesktopApp())
  const [howto, setHowto] = createSignal(false)

  return (
    <div class="mx-auto w-full max-w-2xl pb-10" data-tab="/settings">
      <PageTitle>{tr('nav.settings')}</PageTitle>
      <div class="px-4 md:px-8">
        {/* 누구로 들어와 있는지: 휴대폰에선 탭 바의 '나'가 이 화면이다 */}
        <Show when={me()}>
          <div class="flex items-center gap-4 border-b border-line pb-5" data-testid="me-card">
            <div class="grid size-14 shrink-0 place-items-center rounded-full bg-gradient-to-br from-violet-500 to-sky-400 text-xl font-semibold text-white">
              {(me()!.name || '?').slice(0, 1).toUpperCase()}
            </div>
            <div class="min-w-0">
              <div class="truncate text-lg font-semibold">{me()!.name}</div>
              <div class="truncate text-sm text-faint">{me()!.identity}</div>
            </div>
          </div>
        </Show>
        {/* 개발 모드는 로그인 없이 들어오므로 로그아웃할 게 없다 */}
        <Show when={me() && !me()!.dev}>
          <div class={row}>
            <div>
              <div class="font-medium">{tr('set.account')}</div>
              <div class="text-sm text-faint">{tr('set.signedInAs', me()?.identity ?? '')}</div>
            </div>
            <button class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]" onClick={() => void logout()}>
              {tr('set.signOut')}
            </button>
          </div>
          <div class={changingPw() ? row.replace('border-b border-line', '') : row}>
            <div>
              <div class="font-medium">{tr('common.password')}</div>
              <div class="text-sm text-faint">{tr('set.passwordSub')}</div>
            </div>
            <Show when={!changingPw()}>
              <button class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]" onClick={() => setChangingPw(true)}>
                {tr('common.change')}
              </button>
            </Show>
          </div>
          <Show when={changingPw()}>
            <PasswordForm onDone={() => setChangingPw(false)} />
          </Show>
        </Show>

        {/* QR로 PC 로그인 승인 (Steam처럼): 이 기기는 이미 로그인돼 있으니 다른 PC를 들여보낸다 */}
        <div class={row}>
          <div>
            <div class="font-medium">{tr('pair.title')}</div>
            <div class="text-sm text-faint">{tr('pair.rowSub')}</div>
          </div>
          <RouteLink href={pairHref()} class="shrink-0 rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]" data-testid="pair-open">
            {tr('common.open')}
          </RouteLink>
        </div>

        <Show when={me()?.admin}>
          <div class={row}>
            <div>
              <div class="font-medium">{tr('set.admin')}</div>
              <div class="text-sm text-faint">{tr('set.adminSub')}</div>
            </div>
            <RouteLink href={adminHref} class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]">
              {tr('common.open')}
            </RouteLink>
          </div>
        </Show>

        <div class={row}>
          <div>
            <div class="font-medium">{tr('common.name')}</div>
            <div class="text-sm text-faint">{me()?.identity}</div>
          </div>
          <form
            class="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const n = name()?.trim()
              if (!n) return
              void updateMe({ name: n }).then((ok) => {
                if (!ok) return // 적던 이름은 그대로 둔다
                setName(null)
                toast(tr('common.renamed', n))
              })
            }}
          >
            <input
              class="w-40 rounded-lg border border-line bg-raise px-3 py-1.5 text-sm outline-none focus:border-accent"
              value={me()?.name ?? ''}
              onInput={(e) => setName(e.currentTarget.value)}
              aria-label={tr('common.name')}
              maxLength={40}
            />
            <Show when={name() !== null && name() !== me()?.name}>
              <button class="rounded-lg bg-fg px-3 text-sm font-semibold text-bg">{tr('common.save')}</button>
            </Show>
          </form>
        </div>

        <div class={row}>
          <div>
            <div class="font-medium">{tr('set.language')}</div>
            <div class="text-sm text-faint">{tr('set.languageSub')}</div>
          </div>
          <select
            class="rounded-lg border border-line bg-raise px-3 py-1.5 text-sm outline-none"
            aria-label={tr('set.language')}
            onChange={(e) => setLang((e.currentTarget.value || null) as Lang | null)}
            data-testid="language-select"
          >
            <option value="" selected={!langPref()}>
              {tr('set.languageAuto')}
            </option>
            <For each={LANGS}>
              {(l) => (
                <option value={l} lang={l} selected={langPref() === l}>
                  {LANG_NAME[l]}
                </option>
              )}
            </For>
          </select>
        </div>

        <div class="border-b border-line py-4">
          <OfflineSettings />
        </div>

        <label class={row}>
          <div>
            <div class="font-medium">{tr('queue.autoplay')}</div>
            <div class="text-sm text-faint">{tr('set.autoplaySub')}</div>
          </div>
          <input
            type="checkbox"
            class="size-5 accent-[var(--color-accent-strong)]"
            checked={me()?.settings.autoplay ?? true}
            onChange={(e) => void updateMe({ settings: { autoplay: e.currentTarget.checked } })}
          />
        </label>

        <label class={row}>
          <div>
            <div class="flex items-center gap-2 font-medium">
              {tr('set.youtube')} <YoutubeBadge />
            </div>
            <div class="text-sm text-faint">{tr('set.youtubeSub')}</div>
          </div>
          <input
            type="checkbox"
            class="size-5 shrink-0 accent-[var(--color-accent-strong)]"
            checked={me()?.settings.youtube ?? false}
            onChange={(e) => void setYoutubeSource(e.currentTarget.checked)}
            data-testid="youtube-source-toggle"
          />
        </label>

        <SoundSettings row={row} />

        <div class={row}>
          <div>
            <div class="font-medium">{tr('set.chartCountry')}</div>
            <div class="text-sm text-faint">{tr('set.chartCountrySub')}</div>
          </div>
          <select
            class="rounded-lg border border-line bg-raise px-3 py-1.5 text-sm outline-none"
            value={me()?.settings.chartCountry ?? 'kr'}
            aria-label={tr('set.chartCountry')}
            onChange={(e) => void updateMe({ settings: { chartCountry: e.currentTarget.value as never } })}
          >
            <For each={Object.entries(COUNTRIES)}>{([c, v]) => <option value={c}>{`${v.flag} ${v.name}`}</option>}</For>
          </select>
        </div>

        {/* 키보드가 있는 화면에서만 (휴대폰엔 단축키가 없다) */}
        <div class={`${row.replace(/^flex /, '')} hidden md:flex`}>
          <label class="flex min-w-0 flex-1 items-center justify-between gap-4">
            <div>
              <div class="font-medium">{tr('set.singleKeys')}</div>
              <div class="text-sm text-faint">{tr('set.singleKeysSub')}</div>
            </div>
            <input
              type="checkbox"
              class="size-5 shrink-0 accent-[var(--color-accent-strong)]"
              checked={singleKeys()}
              onChange={(e) => setSingleKeys(e.currentTarget.checked)}
            />
          </label>
          <button class="shrink-0 rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]" onClick={() => setHelpOpen(true)}>
            {tr('keys.help')}
          </button>
        </div>

        <Show when={desktopInfo()}>
          <DesktopAppRow row={row} />
        </Show>
        <Show when={desktopUpdate()?.island !== undefined}>
          <label class={row}>
            <div>
              <div class="font-medium">{tr('set.overlay')}</div>
              <div class="text-sm text-faint">{tr('set.overlaySub')}</div>
            </div>
            <input
              type="checkbox"
              class="size-5 shrink-0 accent-[var(--color-accent-strong)]"
              checked={desktopUpdate()?.island ?? true}
              onChange={(e) => desktopApp(e.currentTarget.checked ? 'island:on' : 'island:off')}
            />
          </label>
        </Show>
        <Show when={getApp()}>
          {(m) => (
            <div class={howto() ? row.replace('border-b border-line', '') : row}>
              <div class="min-w-0">
                <div class="font-medium">{tr(APP_NAME[m().os])}</div>
                <div class="text-sm text-faint">
                  {tr(({ mac: 'set.macAppSub', windows: 'set.windowsAppSub', linux: 'set.linuxAppSub' } as const)[m().os])} ·{' '}
                  {m().version ? `v${m().version} · ` : ''}
                  {fmtMB(m().size)}
                </div>
              </div>
              <a
                href={m().url}
                download={m().file}
                class="shrink-0 rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]"
                onClick={() => setHowto(true)}
              >
                {tr('set.getApp')}
              </a>
            </div>
          )}
        </Show>
        <Show when={howto() && getApp()}>
          {(m) => (
            <p class="border-b border-line pb-4 text-sm leading-relaxed text-dim" role="status">
              {tr(({ mac: 'set.macHowto', windows: 'set.windowsHowto', linux: 'set.linuxHowto' } as const)[m().os])}
            </p>
          )}
        </Show>

        <Show when={me()?.dev}>
          <div class="mt-8 rounded-xl border border-dashed border-line p-4">
            <div class="font-medium">{tr('set.dev')}</div>
            <p class="mt-1 text-sm text-faint">{tr('set.devSub')}</p>
            <div class="mt-3 flex flex-wrap gap-2">
              <For each={devUsers.data ?? []}>
                {(u) => (
                  <button
                    class={`rounded-full px-3 py-1.5 text-sm ${u.identity === me()?.identity ? 'bg-fg text-bg' : 'bg-white/[0.07] hover:bg-white/[0.12]'}`}
                    onClick={() => switchUser(u.identity)}
                  >
                    {u.name}
                  </button>
                )}
              </For>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  switchUser((e.currentTarget.elements.namedItem('u') as HTMLInputElement).value)
                }}
              >
                <input name="u" placeholder={tr('set.devNew')} class="w-32 rounded-full border border-line bg-raise px-3 py-1.5 text-sm outline-none focus:border-accent" />
              </form>
            </div>
            <div class="mt-3 text-xs text-faint">{tr('set.devMode', player.mode ?? '–')}</div>
          </div>
        </Show>
      </div>
    </div>
  )
}

/** 모바일에서 큐만 크게 보는 화면 */
export function QueuePage() {
  return (
    <div class="pb-10">
      <PageTitle>{tr('nav.queue')}</PageTitle>
      <div class="px-2 md:px-6">
        <QueueView />
      </div>
    </div>
  )
}

const APP_NAME = { mac: 'set.macApp', windows: 'set.windowsApp', linux: 'set.linuxApp' } as const

/**
 * Windows·Linux 앱 안: 앱 버전 · 업데이트 (앱이 6시간마다 스스로 확인한다).
 * Windows는 받아 두었다가 끌 때 설치하고, Linux(.deb)는 관리자 권한이 필요해 새 버전을 알리고 받게만 한다
 */
function DesktopAppRow(p: { row: string }) {
  const u = desktopUpdate
  const linux = () => desktopInfo()?.platform === 'linux'
  const line = () => {
    const s = u()
    const info = desktopInfo()
    // 빌드 번호도: 버전 글자가 같아도 업데이트됐는지 보이게
    const cur = tr('update.build', info?.version ?? '?', info?.build)
    switch (s?.phase) {
      case 'checking':
        return `${cur} · ${tr('update.checking')}`
      case 'downloading':
        return `${cur} · ${tr('update.downloading', Math.round((s.progress ?? 0) * 100))}`
      case 'ready':
        return `${cur} · ${tr('update.ready', s.version ?? '?')}`
      case 'manual':
        return `${cur} · ${tr('update.manual', s.version ?? '?', linux() ? undefined : s.message)}`
      case 'installing':
        return `${cur} · ${tr('update.installing')}`
      case 'upToDate':
        return `${cur} · ${tr('update.latest')}`
      case 'failed':
        return `${cur} · ${s.message ?? tr('update.failed')}`
      case 'disabled':
        return `${cur} · ${tr('update.disabled')}`
      default:
        return `${cur} · ${linux() ? tr('update.autoManual') : tr('update.auto')}`
    }
  }
  const busy = () => ['checking', 'downloading', 'installing', 'disabled'].includes(u()?.phase ?? '')
  /** 새 버전을 브라우저로 받게 한다 (이미 깔린 Windows 앱은 'download'를 모른다 → 예전처럼 다시 확인) */
  const toGet = () => linux() && u()?.phase === 'manual'
  return (
    <div class={p.row}>
      <div class="min-w-0">
        <div class="font-medium">{tr(APP_NAME[desktopInfo()?.platform ?? 'windows'])}</div>
        <div class="text-sm text-faint">{line()}</div>
      </div>
      <button
        class="shrink-0 rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12] disabled:opacity-40"
        disabled={busy()}
        onClick={() => desktopApp(u()?.phase === 'ready' ? 'install' : toGet() ? 'download' : 'check')}
      >
        {u()?.phase === 'ready' ? tr('update.restart') : toGet() ? tr('set.getApp') : tr('update.check')}
      </button>
    </div>
  )
}

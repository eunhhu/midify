import { RouteLink } from '../components/RouteLink.tsx'
import { adminHref } from '../lib/nav.ts'
import { createResource, createSignal, For, Show } from 'solid-js'
import { PageTitle } from '../components/Shelf.tsx'
import { api, ApiError, unwrap } from '../lib/api.ts'
import { COUNTRIES } from '../lib/format.ts'
import { me, setYoutubeSource, updateMe } from '../lib/library.ts'
import { desktopApp, desktopInfo, desktopUpdate } from '../lib/desktop.ts'
import { fetchDesktopApp, fmtMB, WINDOWS_HOWTO } from '../lib/platform.ts'
import { createQ } from '../lib/query.ts'
import { setHelpOpen, setSingleKeys, singleKeys } from '../lib/keys.ts'
import { askConfirm, toast } from '../lib/ui.ts'
import { OfflineSettings } from '../components/Offline.tsx'
import { forgetUser } from '../lib/offline/store.ts'
import { QueueView } from '../components/QueueView.tsx'
import { YoutubeBadge } from '../components/SourceBadge.tsx'
import { SoundSettings } from '../components/SoundSettings.tsx'
import { player } from '../player/store.ts'

const DEV_COOKIE = 'midify_dev_user'

function switchUser(name: string) {
  const v = name.trim()
  if (!/^[\p{L}\p{N}@._+-]{1,64}$/u.test(v)) return
  document.cookie = `${DEV_COOKIE}=${encodeURIComponent(v)}; path=/; max-age=31536000; samesite=lax`
  location.reload() // 큐·좋아요·플레이어를 통째로 새 사용자로
}

async function logout() {
  if (!(await askConfirm({ title: '로그아웃할까요?', body: '다시 들어오려면 아이디와 비밀번호가 필요해요. 이 기기에 저장한 곡도 지워져요.', confirm: '로그아웃' }))) return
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
    if (next().length < 8) return setError('새 비밀번호는 8자 이상으로 정해 주세요')
    if (next() !== again()) return setError('새 비밀번호가 서로 달라요')
    setBusy(true)
    setError(null)
    try {
      await unwrap(api.me.password.post({ current: current(), next: next() }))
      toast('비밀번호를 바꿨어요. 다른 기기는 로그아웃됐어요')
      p.onDone()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '바꾸지 못했어요. 잠시 후 다시 해 주세요')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form class="flex flex-col gap-2 border-b border-line pt-1 pb-4" onSubmit={submit}>
      <input type="text" name="username" autocomplete="username" value={me()?.identity ?? ''} readOnly hidden />
      <input class={input} type="password" autocomplete="current-password" aria-label="지금 비밀번호" placeholder="지금 비밀번호" value={current()} onInput={(e) => setCurrent(e.currentTarget.value)} />
      <input class={input} type="password" autocomplete="new-password" aria-label="새 비밀번호" placeholder="새 비밀번호 (8자 이상)" value={next()} onInput={(e) => setNext(e.currentTarget.value)} />
      <input class={input} type="password" autocomplete="new-password" aria-label="새 비밀번호 확인" placeholder="새 비밀번호 한 번 더" value={again()} onInput={(e) => setAgain(e.currentTarget.value)} />
      <Show when={error()}>
        <p class="text-sm text-red-300">{error()}</p>
      </Show>
      <div class="mt-1 flex gap-2">
        <button class="rounded-lg bg-fg px-4 py-2 text-sm font-semibold text-bg disabled:opacity-40" disabled={busy() || !current() || !next() || !again()}>
          {busy() ? '바꾸는 중…' : '바꾸기'}
        </button>
        <button type="button" class="rounded-lg px-3 py-2 text-sm text-dim hover:text-fg" onClick={() => p.onDone()}>
          취소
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
  // 맥·Windows 브라우저에서 열었으면 데스크톱 앱 받기 (로그인 전 첫 화면에도 있다). Windows 앱 안에선 앱 버전·업데이트
  const [macApp] = createResource(() => fetchDesktopApp())
  const [macHint, setMacHint] = createSignal(false)

  return (
    <div class="mx-auto w-full max-w-2xl pb-10">
      <PageTitle>설정</PageTitle>
      <div class="px-4 md:px-8">
        {/* 개발 모드는 로그인 없이 들어오므로 로그아웃할 게 없다 */}
        <Show when={me() && !me()!.dev}>
          <div class={row}>
            <div>
              <div class="font-medium">계정</div>
              <div class="text-sm text-faint">{me()?.identity}로 로그인함</div>
            </div>
            <button class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]" onClick={() => void logout()}>
              로그아웃
            </button>
          </div>
          <div class={changingPw() ? row.replace('border-b border-line', '') : row}>
            <div>
              <div class="font-medium">비밀번호</div>
              <div class="text-sm text-faint">바꾸면 다른 기기는 모두 로그아웃돼요</div>
            </div>
            <Show when={!changingPw()}>
              <button class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]" onClick={() => setChangingPw(true)}>
                변경
              </button>
            </Show>
          </div>
          <Show when={changingPw()}>
            <PasswordForm onDone={() => setChangingPw(false)} />
          </Show>
        </Show>

        <Show when={me()?.admin}>
          <div class={row}>
            <div>
              <div class="font-medium">계정 관리</div>
              <div class="text-sm text-faint">친구에게 아이디·비밀번호 발급, 재발급, 삭제</div>
            </div>
            <RouteLink href={adminHref} class="rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]">
              열기
            </RouteLink>
          </div>
        </Show>

        <div class={row}>
          <div>
            <div class="font-medium">이름</div>
            <div class="text-sm text-faint">{me()?.identity}</div>
          </div>
          <form
            class="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const n = name()?.trim()
              if (n) void updateMe({ name: n }).then(() => setName(null))
            }}
          >
            <input
              class="w-40 rounded-lg border border-line bg-raise px-3 py-1.5 text-sm outline-none focus:border-accent"
              value={me()?.name ?? ''}
              onInput={(e) => setName(e.currentTarget.value)}
              aria-label="이름"
              maxLength={40}
            />
            <Show when={name() !== null && name() !== me()?.name}>
              <button class="rounded-lg bg-fg px-3 text-sm font-semibold text-bg">저장</button>
            </Show>
          </form>
        </div>

        <div class="border-b border-line py-4">
          <OfflineSettings />
        </div>

        <label class={row}>
          <div>
            <div class="font-medium">자동 재생</div>
            <div class="text-sm text-faint">큐가 끝나갈 때 어울리는 곡을 이어서 틀어요</div>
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
              YouTube 소스 사용 <YoutubeBadge />
            </div>
            <div class="text-sm text-faint">검색에 YouTube 영상도 곡으로 섞어 보여줘요. iTunes에 없는 곡도 듣고 담을 수 있어요 (이름은 영상 제목에서 와요)</div>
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
            <div class="font-medium">홈 차트 국가</div>
            <div class="text-sm text-faint">홈과 추천에 쓰는 인기 차트</div>
          </div>
          <select
            class="rounded-lg border border-line bg-raise px-3 py-1.5 text-sm outline-none"
            value={me()?.settings.chartCountry ?? 'kr'}
            aria-label="홈 차트 국가"
            onChange={(e) => void updateMe({ settings: { chartCountry: e.currentTarget.value as never } })}
          >
            <For each={Object.entries(COUNTRIES)}>{([c, v]) => <option value={c}>{`${v.flag} ${v.name}`}</option>}</For>
          </select>
        </div>

        {/* 키보드가 있는 화면에서만 (휴대폰엔 단축키가 없다) */}
        <div class={`${row.replace(/^flex /, '')} hidden md:flex`}>
          <label class="flex min-w-0 flex-1 items-center justify-between gap-4">
            <div>
              <div class="font-medium">한 글자 단축키</div>
              <div class="text-sm text-faint">K·L·F·Q·Y·/ 같은 키 하나로 조작해요. 끄면 스페이스·방향키만 남아요</div>
            </div>
            <input
              type="checkbox"
              class="size-5 shrink-0 accent-[var(--color-accent-strong)]"
              checked={singleKeys()}
              onChange={(e) => setSingleKeys(e.currentTarget.checked)}
            />
          </label>
          <button class="shrink-0 rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]" onClick={() => setHelpOpen(true)}>
            단축키 보기
          </button>
        </div>

        <Show when={desktopInfo()}>
          <DesktopAppRow row={row} />
        </Show>
        <Show when={desktopUpdate()?.island !== undefined}>
          <label class={row}>
            <div>
              <div class="font-medium">화면 위 오버레이</div>
              <div class="text-sm text-faint">지금 곡을 화면 위 가운데에 작게 띄워요. 마우스를 올리면 커지고, 전체 화면 앱 위에선 숨어요</div>
            </div>
            <input
              type="checkbox"
              class="size-5 shrink-0 accent-[var(--color-accent-strong)]"
              checked={desktopUpdate()?.island ?? true}
              onChange={(e) => desktopApp(e.currentTarget.checked ? 'island:on' : 'island:off')}
            />
          </label>
        </Show>
        <Show when={macApp()}>
          {(m) => (
            <div class={macHint() ? row.replace('border-b border-line', '') : row}>
              <div class="min-w-0">
                <div class="font-medium">{m().os === 'mac' ? 'Mac 앱' : 'Windows 앱'}</div>
                <div class="text-sm text-faint">
                  {m().os === 'mac' ? '메뉴바·노치에서 바로 보는 맥 전용 앱' : '창을 닫아도 트레이에서 계속 듣는 Windows 앱'} ·{' '}
                  {m().version ? `v${m().version} · ` : ''}
                  {fmtMB(m().size)}
                </div>
              </div>
              <a
                href={m().url}
                download={m().os === 'mac' ? 'midify-mac.dmg' : 'midify-windows-setup.exe'}
                class="shrink-0 rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12]"
                onClick={() => setMacHint(true)}
              >
                받기
              </a>
            </div>
          )}
        </Show>
        <Show when={macHint()}>
          <p class="border-b border-line pb-4 text-sm leading-relaxed text-dim" role="status">
            {macApp()?.os === 'windows'
              ? WINDOWS_HOWTO
              : '받은 dmg를 열고 midify를 응용 프로그램 폴더로 끌어다 놓으세요. 처음 열 때 막히면 시스템 설정 › 개인정보 보호 및 보안에서 ‘그래도 열기’. 서버 주소는 들어가 있어서 아이디·비밀번호만 넣으면 돼요.'}
          </p>
        </Show>

        <Show when={me()?.dev}>
          <div class="mt-8 rounded-xl border border-dashed border-line p-4">
            <div class="font-medium">개발: 사용자 바꾸기</div>
            <p class="mt-1 text-sm text-faint">운영 서버에선 관리자가 발급한 아이디로 로그인해요. 개발 서버에선 쿠키로 친구 흉내.</p>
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
                <input name="u" placeholder="새 사용자" class="w-32 rounded-full border border-line bg-raise px-3 py-1.5 text-sm outline-none focus:border-accent" />
              </form>
            </div>
            <div class="mt-3 text-xs text-faint">재생 방식: {player.mode}</div>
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
      <PageTitle>재생 목록</PageTitle>
      <div class="px-2 md:px-6">
        <QueueView />
      </div>
    </div>
  )
}

/** Windows 앱 안: 앱 버전 · 업데이트 (앱이 6시간마다 스스로 확인하고, 받아 두면 끌 때 설치한다) */
function DesktopAppRow(p: { row: string }) {
  const u = desktopUpdate
  const line = () => {
    const s = u()
    const info = desktopInfo()
    // 빌드 번호도: 버전 글자가 같아도 업데이트됐는지 보이게
    const cur = `v${info?.version ?? '?'}${info?.build ? ` (빌드 ${info.build})` : ''}`
    switch (s?.phase) {
      case 'checking':
        return `${cur} · 확인하는 중…`
      case 'downloading':
        return `${cur} · 새 버전 받는 중 ${Math.round((s.progress ?? 0) * 100)}%`
      case 'ready':
        return `${cur} · 새 버전 v${s.version} 준비됨 — 다시 시작하면 바뀌어요`
      case 'manual':
        return `${cur} · 새 버전 v${s.version}: ${s.message ?? '설치 파일을 받아 주세요'}`
      case 'installing':
        return `${cur} · 설치하는 중…`
      case 'upToDate':
        return `${cur} · 최신 버전이에요`
      case 'failed':
        return `${cur} · ${s.message ?? '업데이트하지 못했어요'}`
      case 'disabled':
        return `${cur} · 개발 빌드 (자동 업데이트 꺼짐)`
      default:
        return `${cur} · 새 버전이 나오면 스스로 받아서 끌 때 바꿔요`
    }
  }
  const busy = () => ['checking', 'downloading', 'installing', 'disabled'].includes(u()?.phase ?? '')
  return (
    <div class={p.row}>
      <div class="min-w-0">
        <div class="font-medium">Windows 앱</div>
        <div class="text-sm text-faint">{line()}</div>
      </div>
      <button
        class="shrink-0 rounded-full bg-white/[0.07] px-3 py-1.5 text-sm hover:bg-white/[0.12] disabled:opacity-40"
        disabled={busy()}
        onClick={() => desktopApp(u()?.phase === 'ready' ? 'install' : 'check')}
      >
        {u()?.phase === 'ready' ? '다시 시작' : '업데이트 확인'}
      </button>
    </div>
  )
}

/**
 * 첫 화면 (로그인 전에만. 로그인돼 있으면 main.tsx가 바로 앱을 띄운다).
 * 시네마틱 랜딩 + 로그인 + (맥에서 열었으면) 맥 앱 받기. 아이디·비밀번호는 관리자가 발급한다 (가입 없음).
 *
 * 앱과 따로 그린다: 로그인 전엔 앱 모듈(큐 동기화·플레이어 — import되는 순간 서버에 붙음)을 불러오지 않는다.
 * 그래서 여기선 lib/api.ts와 의존성 없는 components/Brand.tsx만 쓴다.
 */
import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { Wordmark } from '../components/Brand.tsx'
import { api } from '../lib/api.ts'
import { fetchDesktopApp, fmtMB, type DesktopDownload } from '../lib/platform.ts'
import './landing.css'
import { byLang, serverMessage, tr } from '../lib/i18n.ts'

const INTRO_KEY = 'midify.introSeen'
/** 쓰고 싶은 사람은 메일로 계정을 요청한다 (가입 없음). 주소는 빌드할 때 VITE_CONTACT_EMAIL (deploy/mini.sh가 MIDIFY_CONTACT로 넘긴다). 없으면 관리자에게 받으라고만 */
const CONTACT = (import.meta.env.VITE_CONTACT_EMAIL ?? '').trim()
const contactHref = () => `mailto:${CONTACT}?subject=${encodeURIComponent(tr('login.subject'))}`
/** 아래 흐르는 띠. 영어만: 한글은 Instrument Serif에 글자가 없어 다른 글꼴로 섞여 보인다 */
const MOODS = ['late-night drive', '2 a.m.', 'on repeat', 'rainy window', 'after hours', 'morning commute', 'side A', 'listen together', 'slow dance', 'river walk', 'sunday afternoon']

/** 오른쪽 위 시계: 보는 사람의 시간대와 그 도시 이름 ('Asia/Seoul' → 'Seoul') */
const CITY = (Intl.DateTimeFormat().resolvedOptions().timeZone ?? '').split('/').pop()?.replace(/_/g, ' ') || 'Local'
const localTime = () => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())

function firstVisit() {
  try {
    if (sessionStorage.getItem(INTRO_KEY)) return false
    sessionStorage.setItem(INTRO_KEY, '1')
  } catch {}
  return true
}

const ContactLink = () => (
  <a href={contactHref()} class="mail">
    {CONTACT}
  </a>
)

/** notice: 처음부터 보여 줄 말 (로그인 링크가 만료됐을 때 등, main.tsx) */
function LoginPage(props: { notice?: string }) {
  const [username, setUsername] = createSignal('')
  const [password, setPassword] = createSignal('')
  const [error, setError] = createSignal<string | null>(props.notice ?? null)
  const [busy, setBusy] = createSignal(false)
  const [shake, setShake] = createSignal(false)
  const [leaving, setLeaving] = createSignal(false)
  const [clock, setClock] = createSignal(localTime())
  const [desktop, setDesktop] = createSignal<DesktopDownload | null>(null)
  const play = firstVisit()
  let root!: HTMLDivElement
  let dot: HTMLElement | null = null
  let passwordInput!: HTMLInputElement
  let label: HTMLDivElement | undefined

  onMount(() => {
    dot = root.querySelector('.wordmark .brand-dot')
    const t = setInterval(() => setClock(localTime()), 15_000)
    onCleanup(() => clearInterval(t))

    // 마우스를 따라 빛과 판이 살짝 움직인다 (터치 기기는 없음)
    if (matchMedia('(pointer: fine)').matches) {
      let raf = 0
      const move = (e: PointerEvent) => {
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(() => {
          root.style.setProperty('--mx', ((e.clientX / innerWidth) * 2 - 1).toFixed(3))
          root.style.setProperty('--my', ((e.clientY / innerHeight) * 2 - 1).toFixed(3))
        })
      }
      addEventListener('pointermove', move)
      onCleanup(() => removeEventListener('pointermove', move))
      root.querySelector<HTMLInputElement>('input[name=username]')?.focus({ preventScroll: true })
    }

    void fetchDesktopApp().then(setDesktop)
  })

  /** 타자 칠 때마다 레코드가 잠깐 빨리 돈다 */
  let slow: ReturnType<typeof setTimeout> | undefined
  const rev = () => {
    const a = label?.getAnimations()[0]
    if (!a) return
    a.updatePlaybackRate(3.2)
    clearTimeout(slow)
    slow = setTimeout(() => a.updatePlaybackRate(1), 380)
  }

  const fail = (message: string) => {
    setBusy(false)
    setPassword('')
    setError(message)
    setShake(false)
    requestAnimationFrame(() => setShake(true))
    passwordInput.focus()
  }

  const submit = async (e: Event) => {
    e.preventDefault()
    if (busy() || !username().trim() || !password()) return
    setBusy(true)
    setError(null)
    const { error: err } = await api.auth.login.post({ username: username().trim(), password: password() }).catch(() => ({ error: { status: 0 } as never }))
    if (err) {
      const e2 = err as { status?: number; value?: unknown }
      return fail(e2.status === 0 ? tr('login.noServer') : (serverMessage(e2.value) ?? tr('login.failed')))
    }
    // 라임 점에서 어둠이 번진 뒤 같은 주소로 다시 연다 → 이번엔 앱이 뜬다
    const r = dot?.getBoundingClientRect()
    if (r) {
      root.style.setProperty('--ix', `${r.left + r.width / 2}px`)
      root.style.setProperty('--iy', `${r.top + r.height / 2}px`)
    }
    setLeaving(true)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    setTimeout(() => location.replace(location.pathname + location.search), reduced ? 0 : 820)
  }

  return (
    <div ref={root} class="landing h-app" classList={{ play, leaving: leaving() }}>
      {/* 배경: 오로라 · 레코드판 · 그레인 · 비네팅. 카메라(들어갈 때 점으로 다가감) > 장면(천천히 다가가는 돌리) */}
      <div class="camera" aria-hidden="true">
      <div class="scene">
      <div class="aura">
        <div class="orb orb-t" />
        <div class="orb orb-v" />
        <div class="orb orb-a" />
        <div class="orb orb-e" />
      </div>
      <div class="vinyl-wrap max-md:!top-[-10%] max-md:!right-[-62vw] max-md:!w-[128vw]">
        <div class="vinyl">
          <div class="label" ref={label}>
            <svg viewBox="0 0 200 200">
              <defs>
                <path id="label-ring" d="M100 100m-74 0a74 74 0 1 1 148 0a74 74 0 1 1-148 0" />
              </defs>
              <text font-size="12.5" font-family="ui-monospace, SF Mono, Menlo, monospace" letter-spacing="3.2" fill="#09090b">
                <textPath href="#label-ring">MIDIFY. · PRIVATE LISTENING CLUB · SIDE A · 33⅓ RPM ·</textPath>
              </text>
              <text x="100" y="72" text-anchor="middle" font-size="30" font-style="italic" font-family="Instrument Serif, serif" fill="#09090b">
                m.
              </text>
            </svg>
          </div>
        </div>
      </div>
      </div>
      </div>
      <div class="grain" aria-hidden="true" />
      <div class="vignette" aria-hidden="true" />

      <div class="relative z-10 flex h-full flex-col overflow-x-clip overflow-y-auto overscroll-contain">
        {/* 위 띠 */}
        <header class="r-fade flex items-center justify-between px-5 pt-[calc(env(safe-area-inset-top)+18px)] md:px-10 md:pt-8" style={{ '--d': '0.1s' }}>
          <span class="mono flex items-center gap-2.5 text-cream/80">
            <span class="live" />
            Private listening club
          </span>
          <span class="mono text-cream/55">
            {CITY} <span class="tabular text-cream/85">{clock()}</span>
          </span>
        </header>

        <main class="flex flex-1 flex-col justify-between gap-10 px-5 pt-[9vh] pb-6 md:flex-row md:items-end md:px-10 md:pt-0 md:pb-12">
          {/* 큰 제목 */}
          <section class="title md:mb-2 md:self-center md:pt-[6vh]">
            <p class="r-fade mono mb-5 text-cream/55 md:mb-7" style={{ '--d': '0.2s' }}>
              No.01 — invite only
            </p>
            <h1 class="wordmark font-display italic tracking-[-0.02em] text-cream" aria-label="midify">
              <For each={[...'midify']}>
                {(ch, i) => (
                  <span class="letter" style={{ '--i': i() }}>
                    {ch}
                  </span>
                )}
              </For>
              <span class="brand-dot" aria-hidden="true" />
            </h1>
            <p class="r-rise mt-7 text-[22px] font-semibold tracking-[-0.02em] md:mt-9 md:text-[28px]" style={{ '--d': '1.05s' }}>
              {tr('login.tagline')}
            </p>
            <p class="r-rise mt-2 max-w-[22rem] text-[14px] leading-relaxed text-cream/55 md:text-[15px]" style={{ '--d': '1.15s' }}>
              {tr('login.sub')}
            </p>
          </section>

          {/* 로그인 */}
          <section class="w-full md:w-[380px] md:shrink-0">
            <form
              onSubmit={submit}
              method="post"
              class="r-rise glass rounded-[28px] p-6 md:p-7"
              classList={{ shake: shake() }}
              style={{ '--d': '1.25s' }}
              onAnimationEnd={(e) => e.animationName === 'shake' && setShake(false)}
            >
              <div class="mb-5 flex items-baseline justify-between">
                <span class="font-display text-[30px] italic leading-none">Sign in</span>
                <span class="mono text-cream/40">ID · PW</span>
              </div>
              <label class="block">
                <span class="mono text-cream/50">{tr('common.username')}</span>
                <input
                  class="field"
                  name="username"
                  inputmode="email" /* 아이디는 영문 소문자·숫자: 한글 자판 대신 영문 자판으로 */
                  autocomplete="username"
                  autocapitalize="none"
                  autocorrect="off"
                  spellcheck={false}
                  enterkeyhint="next"
                  value={username()}
                  onInput={(e) => {
                    setUsername(e.currentTarget.value)
                    rev()
                  }}
                />
              </label>
              <label class="mt-4 block">
                <span class="mono text-cream/50">{tr('common.password')}</span>
                <input
                  ref={passwordInput}
                  class="field"
                  name="password"
                  type="password"
                  autocomplete="current-password"
                  enterkeyhint="go"
                  value={password()}
                  onInput={(e) => {
                    setPassword(e.currentTarget.value)
                    rev()
                  }}
                />
              </label>
              <Show when={error()}>
                <p class="mt-4 text-sm text-[#ff9a7a]" role="alert">
                  {error()}
                </p>
              </Show>
              <button class="go mt-6 flex h-12 w-full items-center justify-between rounded-full px-6 text-[15px] font-semibold" disabled={busy() || !username().trim() || !password()}>
                {busy() ? tr('login.checking') : tr('login.enter')}
                <span class="arrow text-lg" aria-hidden="true">
                  →
                </span>
              </button>
              <p class="mt-4 text-[12.5px] leading-relaxed text-cream/50">
                <Show when={CONTACT} fallback={tr('login.askAdmin')}>
                  {byLang({
                    ko: () => <>쓰고 싶다면 <ContactLink />으로 메일 주세요. 계정을 만들어 드려요.</>,
                    en: () => <>Want in? Email <ContactLink /> and we'll set up an account for you.</>,
                    ja: () => <>使ってみたい方は <ContactLink /> までメールしてください。アカウントを作成します。</>,
                  })}
                </Show>
              </p>
            </form>

            <Show when={desktop()}>
              {(m) => (
                <div class="r-rise mt-4 flex flex-col gap-2 px-1" style={{ '--d': '1.45s' }}>
                  <a
                    href={m().url}
                    download={m().file}
                    class="pill flex h-12 items-center gap-3 rounded-full px-5 text-[14px] font-semibold"
                  >
                    <svg viewBox="0 0 24 24" class="size-[18px]" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                      <rect x="4" y="5" width="16" height="11" rx="1.5" />
                      <path d="M2 19h20" />
                    </svg>
                    {tr(({ mac: 'login.getMac', windows: 'login.getWindows', linux: 'login.getLinux' } as const)[m().os])}
                    <span class="mono ml-auto !tracking-[0.08em] !normal-case opacity-60">
                      {m().version ? `v${m().version} · ` : ''}
                      {fmtMB(m().size)}
                    </span>
                  </a>
                  <p class="px-1 text-[11.5px] leading-relaxed text-cream/40">
                    {tr(({ mac: 'login.macHowto', windows: 'set.windowsHowto', linux: 'set.linuxHowto' } as const)[m().os])}
                  </p>
                </div>
              )}
            </Show>
          </section>
        </main>

        {/* 흐르는 띠 */}
        <footer class="r-fade border-t border-cream/10 pb-[calc(env(safe-area-inset-bottom)+10px)]" style={{ '--d': '1.6s' }} aria-hidden="true">
          <div class="marquee py-3 md:py-4">
            <div class="marquee-track">
              <For each={[0, 1]}>
                {() => (
                  <For each={MOODS}>
                    {(w) => (
                      <span class="flex items-center gap-6 pr-6 font-display text-[22px] whitespace-nowrap text-cream/45 italic md:text-[28px]">
                        {w}
                        <span class="inline-block size-[6px] rounded-full bg-[#d7ff3a]" />
                      </span>
                    )}
                  </For>
                )}
              </For>
            </div>
          </div>
        </footer>
      </div>

      {/* 여는 장면 (처음 한 번): 검은 막이 가운데서 갈라져 시네마스코프 띠로 멈췄다가 걷힌다. 갈라질 때 틈으로 빛줄기 */}
      <div class="letterbox" aria-hidden="true">
        <i class="bar bar-t" />
        <i class="bar bar-b" />
        <i class="flare" />
      </div>
      <div class="iris" aria-hidden="true" />
    </div>
  )
}

export function showLogin(notice?: string) {
  const root = document.getElementById('app')!
  root.textContent = ''
  render(() => <LoginPage notice={notice} />, root)
}

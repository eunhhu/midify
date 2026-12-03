/**
 * 모바일 브라우저 탭에서 열었을 때: 앱 대신 '홈 화면에 설치' 안내만 보여 준다 (midify는 모바일에선 홈 화면 앱으로만).
 * 기기(아이폰·아이패드 / 안드로이드)와 브라우저(Safari · Chrome · 삼성 인터넷 · 카카오톡 안 브라우저 …)를 알아보고 그에 맞는 순서를 보여 준다.
 * 크롬 계열에서 '앱 설치' 창을 띄울 수 있으면 버튼 하나로 끝낸다.
 *
 * 로그인 화면처럼 앱과 따로 그린다 (앱 모듈은 import되는 순간 서버에 붙는다). 첫 화면과 같은 그림(landing.css).
 */
import Check from 'lucide-solid/icons/check'
import Copy from 'lucide-solid/icons/copy'
import Download from 'lucide-solid/icons/download'
import Ellipsis from 'lucide-solid/icons/ellipsis'
import EllipsisVertical from 'lucide-solid/icons/ellipsis-vertical'
import ExternalLink from 'lucide-solid/icons/external-link'
import Menu from 'lucide-solid/icons/menu'
import Share from 'lucide-solid/icons/share'
import SquarePlus from 'lucide-solid/icons/square-plus'
import { createSignal, For, type JSX, onCleanup, Show } from 'solid-js'
import { render } from 'solid-js/web'
import { Wordmark } from '../components/Brand.tsx'
import { type Browser, detectBrowser, detectOS, IN_APP, type InstallPrompt, onInstallPrompt, type OS } from '../lib/platform.ts'
import { linkToken, loginLinkUrl } from '../lib/loginLink.ts'
import './landing.css'

type Icon = (p: { class?: string }) => JSX.Element

/** 화면 속 버튼 이름 (아이콘 + 글자) */
function K(p: { icon?: Icon; children?: JSX.Element }) {
  return (
    <span class="mx-0.5 inline-flex translate-y-[-1px] items-center gap-1 rounded-md border border-cream/15 bg-cream/10 px-1.5 py-px align-middle text-[14px] font-semibold whitespace-nowrap text-cream">
      <Show when={p.icon}>{(I) => I()({ class: 'size-[15px]' })}</Show>
      {p.children}
    </span>
  )
}

type GuideId =
  | 'ios-safari'
  | 'ios-chrome'
  | 'ios-firefox'
  | 'ios-edge'
  | 'ios-other'
  | 'android-chrome'
  | 'android-samsung'
  | 'android-firefox'
  | 'android-edge'
  | 'android-whale'
  | 'android-other'
  | 'inapp'

interface Guide {
  title: string
  steps: () => JSX.Element[]
}

const OPEN_APP = () => (
  <>
    홈 화면에 생긴 <b class="font-semibold text-cream">midify</b> 아이콘으로 열고 로그인해요.
  </>
)

const GUIDES: Record<GuideId, Guide> = {
  'ios-safari': {
    title: 'iPhone · iPad — Safari',
    steps: () => [
      <>
        주소창 옆 <K icon={Ellipsis} /> 버튼을 누르고 <K icon={Share}>공유</K>를 눌러요.
        <span class="mt-1 block text-[13px] text-cream/45">예전 iOS는 아래 가운데(아이패드는 위 오른쪽) <K icon={Share} /> 버튼이에요.</span>
      </>,
      <>
        목록을 위로 밀어 <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.
      </>,
      <>
        <K>웹 앱으로 열기</K>가 켜져 있는지 보고, 오른쪽 위 <K>추가</K>를 눌러요.
      </>,
      OPEN_APP(),
    ],
  },
  'ios-chrome': {
    title: 'iPhone · iPad — Chrome',
    steps: () => [
      <>
        주소창 오른쪽의 <K icon={Share} /> 공유 버튼을 눌러요.
        <span class="mt-1 block text-[13px] text-cream/45">안 보이면 아래 <K icon={Ellipsis} /> → <K>공유</K>.</span>
      </>,
      <>
        <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.
        <span class="mt-1 block text-[13px] text-cream/45">목록에 없으면 맨 아래 <K>편집…</K>에서 꺼내 와요.</span>
      </>,
      <>
        오른쪽 위 <K>추가</K>를 눌러요.
      </>,
      OPEN_APP(),
    ],
  },
  'ios-firefox': {
    title: 'iPhone · iPad — Firefox',
    steps: () => [
      <>
        아래 오른쪽 <K icon={Menu} /> 메뉴에서 <K icon={Share}>공유</K>를 눌러요.
      </>,
      <>
        <K icon={SquarePlus}>홈 화면에 추가</K> → <K>추가</K>.
      </>,
      OPEN_APP(),
    ],
  },
  'ios-edge': {
    title: 'iPhone · iPad — Edge',
    steps: () => [
      <>
        아래 <K icon={Menu} /> 메뉴에서 <K icon={Share}>공유</K>를 눌러요.
      </>,
      <>
        <K icon={SquarePlus}>홈 화면에 추가</K> → <K>추가</K>.
      </>,
      OPEN_APP(),
    ],
  },
  'ios-other': {
    title: 'iPhone · iPad — 다른 브라우저',
    steps: () => [
      <>
        브라우저 메뉴에서 <K icon={Share}>공유</K>를 찾아 <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.
      </>,
      <>
        없으면 아래 <K icon={Copy}>주소 복사</K>를 눌러 <b class="font-semibold text-cream">Safari</b>에 붙여 넣고, Safari 안내대로 해요.
      </>,
      OPEN_APP(),
    ],
  },
  'android-chrome': {
    title: 'Android — Chrome',
    steps: () => [
      <>
        오른쪽 위 <K icon={EllipsisVertical} /> 메뉴를 눌러요.
      </>,
      <>
        <K icon={Download}>앱 설치</K> 또는 <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.
      </>,
      <>
        <K>설치</K>를 눌러요.
      </>,
      <>
        홈 화면(또는 앱 목록)의 <b class="font-semibold text-cream">midify</b>로 열고 로그인해요.
      </>,
    ],
  },
  'android-samsung': {
    title: 'Android — 삼성 인터넷',
    steps: () => [
      <>
        주소창에 <K icon={Download} /> 설치 아이콘이 보이면 눌러요. 끝!
      </>,
      <>
        안 보이면 아래 오른쪽 <K icon={Menu} /> → <K icon={SquarePlus}>현재 페이지 추가</K> → <K>홈 화면</K>.
      </>,
      <>
        홈 화면의 <b class="font-semibold text-cream">midify</b>로 열고 로그인해요.
      </>,
    ],
  },
  'android-firefox': {
    title: 'Android — Firefox',
    steps: () => [
      <>
        <K icon={EllipsisVertical} /> 메뉴에서 <K icon={Download}>설치</K>(또는 <K>홈 화면에 추가</K>)를 눌러요.
      </>,
      <>
        <K>추가</K>를 눌러요.
      </>,
      <>
        홈 화면의 <b class="font-semibold text-cream">midify</b>로 열고 로그인해요.
      </>,
    ],
  },
  'android-edge': {
    title: 'Android — Edge',
    steps: () => [
      <>
        아래 <K icon={Menu} /> 메뉴에서 <K icon={SquarePlus}>휴대폰에 추가</K>를 눌러요.
      </>,
      <>
        <K>설치</K>를 눌러요.
      </>,
      <>
        홈 화면의 <b class="font-semibold text-cream">midify</b>로 열고 로그인해요.
      </>,
    ],
  },
  'android-whale': {
    title: 'Android — 웨일',
    steps: () => [
      <>
        아래 <K icon={Ellipsis} /> 메뉴에서 <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.
      </>,
      <>
        <K>추가</K>를 눌러요.
      </>,
      <>
        홈 화면의 <b class="font-semibold text-cream">midify</b>로 열고 로그인해요.
      </>,
    ],
  },
  'android-other': {
    title: 'Android — 다른 브라우저',
    steps: () => [
      <>
        브라우저 메뉴(<K icon={EllipsisVertical} /> 또는 <K icon={Menu} />)에서 <K icon={SquarePlus}>홈 화면에 추가</K>나 <K icon={Download}>앱 설치</K>를 찾아요.
      </>,
      <>
        없으면 <K icon={Copy}>주소 복사</K>로 <b class="font-semibold text-cream">Chrome</b>에서 열어요.
      </>,
      <>
        홈 화면의 <b class="font-semibold text-cream">midify</b>로 열고 로그인해요.
      </>,
    ],
  },
  inapp: {
    title: '앱 안 브라우저',
    steps: () => [
      <>
        여기(카카오톡·인스타그램 같은 앱 안 화면)에선 설치가 안 돼요. 아래 버튼으로 <b class="font-semibold text-cream">기본 브라우저</b>에서 열어요.
        <span class="mt-1 block text-[13px] text-cream/45">
          버튼이 안 되면 오른쪽 아래·위 <K icon={Ellipsis} /> 메뉴의 <K icon={ExternalLink}>다른 브라우저로 열기</K>를 눌러요.
        </span>
      </>,
      <>브라우저에서 다시 열리면 그 화면의 안내대로 홈 화면에 추가해요.</>,
    ],
  },
}

function pick(os: OS, b: Browser): GuideId {
  if (IN_APP.includes(b)) return 'inapp'
  if (os === 'ios') return ({ safari: 'ios-safari', chrome: 'ios-chrome', firefox: 'ios-firefox', edge: 'ios-edge' } as const)[b as 'safari'] ?? 'ios-other'
  return (
    ({ chrome: 'android-chrome', opera: 'android-chrome', samsung: 'android-samsung', firefox: 'android-firefox', edge: 'android-edge', whale: 'android-whale' } as const)[
      b as 'chrome'
    ] ?? 'android-other'
  )
}

/** 넘겨줄 주소: 로그인 링크로 들어왔으면(아직 안 쓴 토큰이 주소에 남아 있으면) 그 링크째로 */
function hereUrl() {
  const token = linkToken()
  return token ? loginLinkUrl(location.origin, token) : location.origin + '/'
}

/** 앱 안 브라우저에서 바깥 브라우저로 (안드로이드 intent는 # 자리를 쓰므로 로그인 토큰은 ?login= 으로) */
function externalUrl(b: Browser, os: OS): string | null {
  if (b === 'kakao') return `kakaotalk://web/openExternal?url=${encodeURIComponent(hereUrl())}`
  const token = linkToken()
  if (os === 'android') return `intent://${location.host}/${token ? `?login=${token}` : ''}#Intent;scheme=https;package=com.android.chrome;end`
  return null
}

function InstallPage() {
  const os = detectOS()
  const browser = detectBrowser()
  const detected = pick(os, browser)
  const [guide, setGuide] = createSignal<GuideId>(detected)
  const [prompt, setPrompt] = createSignal<InstallPrompt | null>(null)
  const [installed, setInstalled] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  const ext = externalUrl(browser, os)
  // 아이폰의 홈 화면 앱은 사파리와 저장소가 따로라 링크 로그인이 넘어가지 않는다 → 앱에서 한 번 로그인하라고 미리 알려 준다
  const relogin = os === 'ios' && !!linkToken() && !IN_APP.includes(browser)

  onCleanup(
    onInstallPrompt((s) => {
      setPrompt(s.prompt)
      if (s.installed) setInstalled(true)
    }),
  )

  const install = async () => {
    const p = prompt()
    if (!p) return
    await p.prompt()
    const { outcome } = await p.userChoice
    if (outcome === 'accepted') setInstalled(true)
    setPrompt(null)
  }

  const copy = async () => {
    const url = hereUrl()
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // 클립보드를 못 쓰는 브라우저: 주소를 골라 둔다
      const t = document.createElement('textarea')
      t.value = url
      document.body.append(t)
      t.select()
      document.execCommand('copy')
      t.remove()
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const others = (): GuideId[] =>
    (
      [
        'ios-safari',
        'ios-chrome',
        'android-chrome',
        'android-samsung',
        'ios-firefox',
        'ios-edge',
        'android-firefox',
        'android-edge',
        'android-whale',
        'inapp',
      ] as GuideId[]
    ).filter((g) => g !== guide())

  return (
    <div class="landing h-app">
      <div class="aura" aria-hidden="true">
        <div class="orb orb-t" />
        <div class="orb orb-v" />
        <div class="orb orb-a" />
        <div class="orb orb-e" />
      </div>
      <div class="grain" aria-hidden="true" />
      <div class="vignette" aria-hidden="true" />

      <main class="relative z-10 mx-auto flex h-full max-w-xl flex-col overflow-x-clip overflow-y-auto overscroll-contain px-5 pt-[calc(env(safe-area-inset-top)+18px)] pb-[calc(env(safe-area-inset-bottom)+28px)]">
        <header class="flex items-center justify-between">
          <span class="mono flex items-center gap-2.5 text-cream/80">
            <span class="live" />
            Private listening club
          </span>
          <span class="mono text-cream/45">Install</span>
        </header>

        <Wordmark class="mt-[7vh] text-[88px] text-cream" />
        <h1 class="mt-6 text-[24px] font-semibold tracking-[-0.02em]">홈 화면에 설치해서 써요</h1>
        <p class="mt-2 text-[14px] leading-relaxed text-cream/60">
          폰에선 midify를 앱으로만 열어요. 30초면 돼요 — 화면을 꺼도 이어지는 재생, 잠금 화면 컨트롤, 꽉 찬 화면은 앱에서만 제대로 돼요.
        </p>
        <Show when={relogin}>
          <p class="mt-3 text-[14px] leading-relaxed text-[#d7ff3a]/85">
            설치한 앱을 처음 열면 한 번만 로그인해 주세요. 링크와 같이 받은 아이디·비밀번호를 쓰면 돼요.
          </p>
        </Show>

        <Show when={installed()}>
          <div class="glass mt-6 flex items-center gap-3 rounded-[22px] p-4 text-[15px]" role="status">
            <span class="grid size-8 shrink-0 place-items-center rounded-full bg-[#d7ff3a] text-[#09090b]">
              <Check class="size-4" />
            </span>
            설치됐어요. 홈 화면(또는 앱 목록)의 midify로 열어 주세요.
          </div>
        </Show>

        <Show when={prompt() && !installed()}>
          <button class="go mt-6 flex h-14 w-full items-center justify-center gap-2 rounded-full text-[16px] font-semibold" onClick={() => void install()}>
            <Download class="size-5" /> 앱 설치
          </button>
          <p class="mt-2 text-center text-[12px] text-cream/40">버튼이 안 되면 아래 순서대로 해도 돼요.</p>
        </Show>

        <section class="glass mt-6 rounded-[26px] p-5" aria-labelledby="guide-title">
          <div class="flex items-baseline justify-between gap-3">
            <h2 id="guide-title" class="mono text-cream/60">
              {GUIDES[guide()].title}
            </h2>
            <Show when={guide() === detected}>
              <span class="mono shrink-0 text-[#d7ff3a]/80">지금 브라우저</span>
            </Show>
          </div>
          <ol class="mt-4 flex flex-col gap-4">
            <For each={GUIDES[guide()].steps()}>
              {(step, i) => (
                <li class="flex gap-3">
                  <span class="grid size-7 shrink-0 place-items-center rounded-full bg-[#d7ff3a] text-[13px] font-bold text-[#09090b]" aria-hidden="true">
                    {i() + 1}
                  </span>
                  <div class="min-w-0 pt-0.5 text-[15px] leading-[1.75] text-cream/85">{step}</div>
                </li>
              )}
            </For>
          </ol>
          <Show when={guide() === 'inapp' && ext}>
            <a href={ext!} class="go mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-full text-[15px] font-semibold">
              <ExternalLink class="size-[18px]" /> {browser === 'kakao' ? '다른 브라우저로 열기' : 'Chrome으로 열기'}
            </a>
          </Show>
        </section>

        <div class="mt-4 flex items-center gap-2">
          <button class="pill flex h-11 items-center gap-2 rounded-full px-4 text-[14px] font-medium" onClick={() => void copy()}>
            <Show when={copied()} fallback={<Copy class="size-4" />}>
              <Check class="size-4" />
            </Show>
            {copied() ? '복사했어요' : '주소 복사'}
          </button>
          <span class="mono truncate text-cream/40">{location.host}</span>
        </div>

        <details class="mt-8">
          <summary class="mono cursor-pointer text-cream/55 select-none">다른 기기 · 브라우저 안내</summary>
          <div class="mt-3 flex flex-wrap gap-2">
            <For each={others()}>
              {(g) => (
                <button class="pill rounded-full px-3.5 py-2 text-[13px] text-cream/75" onClick={() => setGuide(g)}>
                  {GUIDES[g].title}
                </button>
              )}
            </For>
          </div>
        </details>

        <p class="mt-auto pt-10 text-[12px] leading-relaxed text-cream/40">
          이미 설치했다면 홈 화면의 midify 아이콘으로 여세요. 아이폰은 브라우저와 앱의 로그인이 따로라, 앱에서 한 번 더 로그인해요.
        </p>
      </main>
    </div>
  )
}

export function showInstall() {
  const root = document.getElementById('app')!
  root.textContent = ''
  render(() => <InstallPage />, root)
}

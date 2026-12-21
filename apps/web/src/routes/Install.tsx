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
import { lang, tr, type Lang } from '../lib/i18n.ts'
import { linkToken, loginLinkUrl } from '../lib/loginLink.ts'
import { shareUrl, tokenOf } from '../lib/shareLink.ts'
import { formatPairCode, normalizePairCode } from '../lib/pairCode.ts'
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

const TITLE: Record<GuideId, () => string> = {
  'ios-safari': () => 'iPhone · iPad — Safari',
  'ios-chrome': () => 'iPhone · iPad — Chrome',
  'ios-firefox': () => 'iPhone · iPad — Firefox',
  'ios-edge': () => 'iPhone · iPad — Edge',
  'ios-other': () => tr('install.iosOther'),
  'android-chrome': () => 'Android — Chrome',
  'android-samsung': () => tr('install.samsung'),
  'android-firefox': () => 'Android — Firefox',
  'android-edge': () => 'Android — Edge',
  'android-whale': () => tr('install.whale'),
  'android-other': () => tr('install.androidOther'),
  inapp: () => tr('install.inapp'),
}

const B = (p: { children: JSX.Element }) => <b class="font-semibold text-cream">{p.children}</b>
/** 작은 글씨 덧말 */
const Note = (p: { children: JSX.Element }) => <span class="mt-1 block text-[13px] text-cream/45">{p.children}</span>

/**
 * 언어별 순서. 문장 속에 화면의 버튼 그림이 섞여 있어 messages.ts가 아니라 여기에 통째로 둔다.
 * 버튼 이름은 번역이 아니라 그 언어로 쓰는 폰·브라우저에 실제로 보이는 글자여야 한다
 */
const STEPS: Record<Lang, Record<GuideId, () => JSX.Element[]>> = {
  ko: {
    'ios-safari': () => [
      <>주소창 옆 <K icon={Ellipsis} /> 버튼을 누르고 <K icon={Share}>공유</K>를 눌러요.<Note>예전 iOS는 아래 가운데(아이패드는 위 오른쪽) <K icon={Share} /> 버튼이에요.</Note></>,
      <>목록을 위로 밀어 <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.</>,
      <><K>웹 앱으로 열기</K>가 켜져 있는지 보고, 오른쪽 위 <K>추가</K>를 눌러요.</>,
      <>홈 화면에 생긴 <B>midify</B> 아이콘으로 열고 로그인해요.</>,
    ],
    'ios-chrome': () => [
      <>주소창 오른쪽의 <K icon={Share} /> 공유 버튼을 눌러요.<Note>안 보이면 아래 <K icon={Ellipsis} /> → <K>공유</K>.</Note></>,
      <><K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.<Note>목록에 없으면 맨 아래 <K>편집…</K>에서 꺼내 와요.</Note></>,
      <>오른쪽 위 <K>추가</K>를 눌러요.</>,
      <>홈 화면에 생긴 <B>midify</B> 아이콘으로 열고 로그인해요.</>,
    ],
    'ios-firefox': () => [
      <>아래 오른쪽 <K icon={Menu} /> 메뉴에서 <K icon={Share}>공유</K>를 눌러요.</>,
      <><K icon={SquarePlus}>홈 화면에 추가</K> → <K>추가</K>.</>,
      <>홈 화면에 생긴 <B>midify</B> 아이콘으로 열고 로그인해요.</>,
    ],
    'ios-edge': () => [
      <>아래 <K icon={Menu} /> 메뉴에서 <K icon={Share}>공유</K>를 눌러요.</>,
      <><K icon={SquarePlus}>홈 화면에 추가</K> → <K>추가</K>.</>,
      <>홈 화면에 생긴 <B>midify</B> 아이콘으로 열고 로그인해요.</>,
    ],
    'ios-other': () => [
      <>브라우저 메뉴에서 <K icon={Share}>공유</K>를 찾아 <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.</>,
      <>없으면 아래 <K icon={Copy}>주소 복사</K>를 눌러 <B>Safari</B>에 붙여 넣고, Safari 안내대로 해요.</>,
      <>홈 화면에 생긴 <B>midify</B> 아이콘으로 열고 로그인해요.</>,
    ],
    'android-chrome': () => [
      <>오른쪽 위 <K icon={EllipsisVertical} /> 메뉴를 눌러요.</>,
      <><K icon={Download}>앱 설치</K> 또는 <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.</>,
      <><K>설치</K>를 눌러요.</>,
      <>홈 화면(또는 앱 목록)의 <B>midify</B>로 열고 로그인해요.</>,
    ],
    'android-samsung': () => [
      <>주소창에 <K icon={Download} /> 설치 아이콘이 보이면 눌러요. 끝!</>,
      <>안 보이면 아래 오른쪽 <K icon={Menu} /> → <K icon={SquarePlus}>현재 페이지 추가</K> → <K>홈 화면</K>.</>,
      <>홈 화면의 <B>midify</B>로 열고 로그인해요.</>,
    ],
    'android-firefox': () => [
      <><K icon={EllipsisVertical} /> 메뉴에서 <K icon={Download}>설치</K>(또는 <K>홈 화면에 추가</K>)를 눌러요.</>,
      <><K>추가</K>를 눌러요.</>,
      <>홈 화면의 <B>midify</B>로 열고 로그인해요.</>,
    ],
    'android-edge': () => [
      <>아래 <K icon={Menu} /> 메뉴에서 <K icon={SquarePlus}>휴대폰에 추가</K>를 눌러요.</>,
      <><K>설치</K>를 눌러요.</>,
      <>홈 화면의 <B>midify</B>로 열고 로그인해요.</>,
    ],
    'android-whale': () => [
      <>아래 <K icon={Ellipsis} /> 메뉴에서 <K icon={SquarePlus}>홈 화면에 추가</K>를 눌러요.</>,
      <><K>추가</K>를 눌러요.</>,
      <>홈 화면의 <B>midify</B>로 열고 로그인해요.</>,
    ],
    'android-other': () => [
      <>브라우저 메뉴(<K icon={EllipsisVertical} /> 또는 <K icon={Menu} />)에서 <K icon={SquarePlus}>홈 화면에 추가</K>나 <K icon={Download}>앱 설치</K>를 찾아요.</>,
      <>없으면 <K icon={Copy}>주소 복사</K>로 <B>Chrome</B>에서 열어요.</>,
      <>홈 화면의 <B>midify</B>로 열고 로그인해요.</>,
    ],
    inapp: () => [
      <>여기(카카오톡·인스타그램 같은 앱 안 화면)에선 설치가 안 돼요. 아래 버튼으로 <B>기본 브라우저</B>에서 열어요.<Note>버튼이 안 되면 오른쪽 아래·위 <K icon={Ellipsis} /> 메뉴의 <K icon={ExternalLink}>다른 브라우저로 열기</K>를 눌러요.</Note></>,
      <>브라우저에서 다시 열리면 그 화면의 안내대로 홈 화면에 추가해요.</>,
    ],
  },
  en: {
    'ios-safari': () => [
      <>Tap the <K icon={Ellipsis} /> button next to the address bar, then <K icon={Share}>Share</K>.<Note>On older iOS it's the <K icon={Share} /> button at the bottom center (top right on iPad).</Note></>,
      <>Swipe the list up and tap <K icon={SquarePlus}>Add to Home Screen</K>.</>,
      <>Check that <K>Open as Web App</K> is on, then tap <K>Add</K> at the top right.</>,
      <>Open it from the new <B>midify</B> icon on your home screen and sign in.</>,
    ],
    'ios-chrome': () => [
      <>Tap the <K icon={Share} /> share button at the right of the address bar.<Note>If you don't see it, tap <K icon={Ellipsis} /> at the bottom → <K>Share</K>.</Note></>,
      <>Tap <K icon={SquarePlus}>Add to Home Screen</K>.<Note>If it isn't in the list, add it from <K>Edit Actions…</K> at the very bottom.</Note></>,
      <>Tap <K>Add</K> at the top right.</>,
      <>Open it from the new <B>midify</B> icon on your home screen and sign in.</>,
    ],
    'ios-firefox': () => [
      <>Open the <K icon={Menu} /> menu at the bottom right and tap <K icon={Share}>Share</K>.</>,
      <><K icon={SquarePlus}>Add to Home Screen</K> → <K>Add</K>.</>,
      <>Open it from the new <B>midify</B> icon on your home screen and sign in.</>,
    ],
    'ios-edge': () => [
      <>Open the <K icon={Menu} /> menu at the bottom and tap <K icon={Share}>Share</K>.</>,
      <><K icon={SquarePlus}>Add to Home Screen</K> → <K>Add</K>.</>,
      <>Open it from the new <B>midify</B> icon on your home screen and sign in.</>,
    ],
    'ios-other': () => [
      <>Find <K icon={Share}>Share</K> in the browser menu and tap <K icon={SquarePlus}>Add to Home Screen</K>.</>,
      <>If it isn't there, tap <K icon={Copy}>Copy address</K> below, paste it into <B>Safari</B> and follow the Safari steps.</>,
      <>Open it from the new <B>midify</B> icon on your home screen and sign in.</>,
    ],
    'android-chrome': () => [
      <>Tap the <K icon={EllipsisVertical} /> menu at the top right.</>,
      <>Tap <K icon={Download}>Install app</K> or <K icon={SquarePlus}>Add to Home screen</K>.</>,
      <>Tap <K>Install</K>.</>,
      <>Open <B>midify</B> from your home screen (or app list) and sign in.</>,
    ],
    'android-samsung': () => [
      <>If you see the <K icon={Download} /> install icon in the address bar, tap it. That's it!</>,
      <>If not, tap <K icon={Menu} /> at the bottom right → <K icon={SquarePlus}>Add page to</K> → <K>Home screen</K>.</>,
      <>Open <B>midify</B> from your home screen and sign in.</>,
    ],
    'android-firefox': () => [
      <>In the <K icon={EllipsisVertical} /> menu, tap <K icon={Download}>Install</K> (or <K>Add to Home screen</K>).</>,
      <>Tap <K>Add</K>.</>,
      <>Open <B>midify</B> from your home screen and sign in.</>,
    ],
    'android-edge': () => [
      <>In the <K icon={Menu} /> menu at the bottom, tap <K icon={SquarePlus}>Add to phone</K>.</>,
      <>Tap <K>Install</K>.</>,
      <>Open <B>midify</B> from your home screen and sign in.</>,
    ],
    'android-whale': () => [
      <>In the <K icon={Ellipsis} /> menu at the bottom, tap <K icon={SquarePlus}>Add to Home screen</K>.</>,
      <>Tap <K>Add</K>.</>,
      <>Open <B>midify</B> from your home screen and sign in.</>,
    ],
    'android-other': () => [
      <>In the browser menu (<K icon={EllipsisVertical} /> or <K icon={Menu} />), look for <K icon={SquarePlus}>Add to Home screen</K> or <K icon={Download}>Install app</K>.</>,
      <>If it isn't there, use <K icon={Copy}>Copy address</K> and open it in <B>Chrome</B>.</>,
      <>Open <B>midify</B> from your home screen and sign in.</>,
    ],
    inapp: () => [
      <>You can't install from here (a page inside an app like KakaoTalk or Instagram). Use the button below to open it in your <B>default browser</B>.<Note>If the button doesn't work, open the <K icon={Ellipsis} /> menu in a corner of the screen and tap <K icon={ExternalLink}>Open in another browser</K>.</Note></>,
      <>When it opens in the browser, follow the steps shown there to add it to your home screen.</>,
    ],
  },
  ja: {
    'ios-safari': () => [
      <>アドレスバーの横の <K icon={Ellipsis} /> ボタンを押し、<K icon={Share}>共有</K> を押します。<Note>以前のiOSでは、下の中央 (iPadは右上) の <K icon={Share} /> ボタンです。</Note></>,
      <>リストを上にスワイプして <K icon={SquarePlus}>ホーム画面に追加</K> を押します。</>,
      <><K>Webアプリとして開く</K> がオンになっていることを確認し、右上の <K>追加</K> を押します。</>,
      <>ホーム画面にできた <B>midify</B> アイコンから開いて、ログインします。</>,
    ],
    'ios-chrome': () => [
      <>アドレスバーの右にある <K icon={Share} /> 共有ボタンを押します。<Note>見つからないときは、下の <K icon={Ellipsis} /> → <K>共有</K>。</Note></>,
      <><K icon={SquarePlus}>ホーム画面に追加</K> を押します。<Note>リストにないときは、一番下の <K>アクションを編集…</K> から追加します。</Note></>,
      <>右上の <K>追加</K> を押します。</>,
      <>ホーム画面にできた <B>midify</B> アイコンから開いて、ログインします。</>,
    ],
    'ios-firefox': () => [
      <>右下の <K icon={Menu} /> メニューで <K icon={Share}>共有</K> を押します。</>,
      <><K icon={SquarePlus}>ホーム画面に追加</K> → <K>追加</K>。</>,
      <>ホーム画面にできた <B>midify</B> アイコンから開いて、ログインします。</>,
    ],
    'ios-edge': () => [
      <>下の <K icon={Menu} /> メニューで <K icon={Share}>共有</K> を押します。</>,
      <><K icon={SquarePlus}>ホーム画面に追加</K> → <K>追加</K>。</>,
      <>ホーム画面にできた <B>midify</B> アイコンから開いて、ログインします。</>,
    ],
    'ios-other': () => [
      <>ブラウザのメニューで <K icon={Share}>共有</K> を探し、<K icon={SquarePlus}>ホーム画面に追加</K> を押します。</>,
      <>ないときは、下の <K icon={Copy}>アドレスをコピー</K> を押して <B>Safari</B> に貼り付け、Safariの手順に従います。</>,
      <>ホーム画面にできた <B>midify</B> アイコンから開いて、ログインします。</>,
    ],
    'android-chrome': () => [
      <>右上の <K icon={EllipsisVertical} /> メニューを押します。</>,
      <><K icon={Download}>アプリをインストール</K> または <K icon={SquarePlus}>ホーム画面に追加</K> を押します。</>,
      <><K>インストール</K> を押します。</>,
      <>ホーム画面 (またはアプリ一覧) の <B>midify</B> から開いて、ログインします。</>,
    ],
    'android-samsung': () => [
      <>アドレスバーに <K icon={Download} /> インストールのアイコンが見えたら押します。これで完了です!</>,
      <>見えないときは、右下の <K icon={Menu} /> → <K icon={SquarePlus}>ページを追加</K> → <K>ホーム画面</K>。</>,
      <>ホーム画面の <B>midify</B> から開いて、ログインします。</>,
    ],
    'android-firefox': () => [
      <><K icon={EllipsisVertical} /> メニューで <K icon={Download}>インストール</K> (または <K>ホーム画面に追加</K>) を押します。</>,
      <><K>追加</K> を押します。</>,
      <>ホーム画面の <B>midify</B> から開いて、ログインします。</>,
    ],
    'android-edge': () => [
      <>下の <K icon={Menu} /> メニューで <K icon={SquarePlus}>スマートフォンに追加</K> を押します。</>,
      <><K>インストール</K> を押します。</>,
      <>ホーム画面の <B>midify</B> から開いて、ログインします。</>,
    ],
    'android-whale': () => [
      <>下の <K icon={Ellipsis} /> メニューで <K icon={SquarePlus}>ホーム画面に追加</K> を押します。</>,
      <><K>追加</K> を押します。</>,
      <>ホーム画面の <B>midify</B> から開いて、ログインします。</>,
    ],
    'android-other': () => [
      <>ブラウザのメニュー (<K icon={EllipsisVertical} /> または <K icon={Menu} />) で <K icon={SquarePlus}>ホーム画面に追加</K> か <K icon={Download}>アプリをインストール</K> を探します。</>,
      <>ないときは、<K icon={Copy}>アドレスをコピー</K> で <B>Chrome</B> から開きます。</>,
      <>ホーム画面の <B>midify</B> から開いて、ログインします。</>,
    ],
    inapp: () => [
      <>ここ (カカオトークやInstagramなどのアプリ内の画面) ではインストールできません。下のボタンで <B>標準のブラウザ</B> から開いてください。<Note>ボタンが動かないときは、画面の右下か右上の <K icon={Ellipsis} /> メニューで <K icon={ExternalLink}>他のブラウザで開く</K> を押します。</Note></>,
      <>ブラウザで開き直したら、その画面の手順に従ってホーム画面に追加します。</>,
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

/** 공유받은 플레이리스트 링크로 들어왔으면 그 링크 (휴대폰에선 앱 안에서 붙여 넣어 연다: lib/share.ts) */
function sharedLink(): string | null {
  const token = tokenOf(location.pathname)
  return token ? shareUrl(token) : null
}

/** 넘겨줄 주소: 로그인 링크로 들어왔으면(아직 안 쓴 토큰이 주소에 남아 있으면) 그 링크째로, 공유 링크면 그 링크로 */
function hereUrl() {
  const token = linkToken()
  return token ? loginLinkUrl(location.origin, token) : (sharedLink() ?? location.origin + '/')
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
  const [linkCopied, setLinkCopied] = createSignal(false)
  const shared = sharedLink()
  // PC 로그인 QR을 휴대폰 기본 카메라로 찍으면 (아이폰은) 앱이 아니라 여기가 열린다: 앱에서 코드를 넣으라고
  const pairCode = (() => {
    const m = location.pathname.match(/^\/pair\/([0-9A-Za-z]{8})$/)
    const c = m ? normalizePairCode(m[1]!) : null
    return c ? formatPairCode(c) : null
  })()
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

  const copyText = async (url: string) => {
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
  }
  const copy = async () => {
    await copyText(hereUrl())
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  const copyShared = async () => {
    await copyText(shared!)
    setLinkCopied(true)
    setTimeout(() => setLinkCopied(false), 2000)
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
        <h1 class="mt-6 text-[24px] font-semibold tracking-[-0.02em]">{tr('install.title')}</h1>
        <p class="mt-2 text-[14px] leading-relaxed text-cream/60">
          {tr('install.body')}
        </p>
        <Show when={pairCode}>
          <div class="glass mt-5 rounded-[22px] p-4" data-testid="install-pair">
            <p class="text-[15px] leading-relaxed text-cream/85">{tr('install.pairCode', pairCode!)}</p>
          </div>
        </Show>
        {/* 공유받은 플레이리스트 링크: 설치한 앱(또는 설치 후)에서 붙여 넣어 연다 */}
        <Show when={shared}>
          <div class="glass mt-5 rounded-[22px] p-4">
            <p class="text-[15px] leading-relaxed text-cream/85">{tr('install.sharedLink')}</p>
            <button class="pill mt-3 flex h-10 items-center gap-2 rounded-full px-4 text-[14px] font-medium" onClick={() => void copyShared()}>
              <Show when={linkCopied()} fallback={<Copy class="size-4" />}>
                <Check class="size-4" />
              </Show>
              {linkCopied() ? tr('common.copied') : tr('install.copySharedLink')}
            </button>
          </div>
        </Show>
        <Show when={relogin}>
          <p class="mt-3 text-[14px] leading-relaxed text-[#d7ff3a]/85">
            {tr('install.relogin')}
          </p>
        </Show>

        <Show when={installed()}>
          <div class="glass mt-6 flex items-center gap-3 rounded-[22px] p-4 text-[15px]" role="status">
            <span class="grid size-8 shrink-0 place-items-center rounded-full bg-[#d7ff3a] text-[#09090b]">
              <Check class="size-4" />
            </span>
            {tr('install.done')}
          </div>
        </Show>

        <Show when={prompt() && !installed()}>
          <button class="go mt-6 flex h-14 w-full items-center justify-center gap-2 rounded-full text-[16px] font-semibold" onClick={() => void install()}>
            <Download class="size-5" /> {tr('install.button')}
          </button>
          <p class="mt-2 text-center text-[12px] text-cream/40">{tr('install.buttonHint')}</p>
        </Show>

        <section class="glass mt-6 rounded-[26px] p-5" aria-labelledby="guide-title">
          <div class="flex items-baseline justify-between gap-3">
            <h2 id="guide-title" class="mono text-cream/60">
              {TITLE[guide()]()}
            </h2>
            <Show when={guide() === detected}>
              <span class="mono shrink-0 text-[#d7ff3a]/80">{tr('install.thisBrowser')}</span>
            </Show>
          </div>
          <ol class="mt-4 flex flex-col gap-4">
            <For each={STEPS[lang()][guide()]()}>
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
              <ExternalLink class="size-[18px]" /> {browser === 'kakao' ? tr('install.openOther') : tr('install.openChrome')}
            </a>
          </Show>
        </section>

        <div class="mt-4 flex items-center gap-2">
          <button class="pill flex h-11 items-center gap-2 rounded-full px-4 text-[14px] font-medium" onClick={() => void copy()}>
            <Show when={copied()} fallback={<Copy class="size-4" />}>
              <Check class="size-4" />
            </Show>
            {copied() ? tr('common.copied') : tr('install.copy')}
          </button>
          <span class="mono truncate text-cream/40">{location.host}</span>
        </div>

        <details class="mt-8">
          <summary class="mono cursor-pointer text-cream/55 select-none">{tr('install.others')}</summary>
          <div class="mt-3 flex flex-wrap gap-2">
            <For each={others()}>
              {(g) => (
                <button class="pill rounded-full px-3.5 py-2 text-[13px] text-cream/75" onClick={() => setGuide(g)}>
                  {TITLE[g]()}
                </button>
              )}
            </For>
          </div>
        </details>

        <p class="mt-auto pt-10 text-[12px] leading-relaxed text-cream/40">
          {tr('install.footer')}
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

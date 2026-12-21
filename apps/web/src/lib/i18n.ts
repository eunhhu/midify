/**
 * 화면 언어 (한국어 · 영어 · 일본어). 문구는 전부 messages.ts에 있고, 화면에서는 tr('키')로 꺼낸다.
 *
 * - 언어는 이 기기에만 저장한다: 로그인 전 화면(Login·Install)도 같은 언어여야 하는데 그때는 서버 설정을 못 읽는다.
 *   고른 적이 없으면 기기 언어를 따르고, 셋 중에 없으면 영어.
 * - tr()은 부를 때마다 지금 언어를 읽는다(signal): JSX 안에서 부르면 언어를 바꿨을 때 새로 고치지 않아도(재생이 끊기지 않게) 바로 바뀐다.
 *   그래서 모듈 맨 위 상수에 tr()의 결과를 담아 두면 안 된다 → 키를 담거나 get label() { return tr(…) }로.
 * - 번역된 문구는 저장하지 않는다 (다른 언어로 바꿔도 예전 언어가 남는다).
 */
import { createSignal } from 'solid-js'
import { MESSAGES, SERVER_ERRORS } from './messages.ts'

export const LANGS = ['ko', 'en', 'ja'] as const
export type Lang = (typeof LANGS)[number]
/** 언어 이름은 늘 그 언어로 (못 읽는 언어로 바뀌어 있어도 찾을 수 있게) */
export const LANG_NAME: Record<Lang, string> = { ko: '한국어', en: 'English', ja: '日本語' }

const KEY = 'midify.lang'
const isLang = (v: unknown): v is Lang => (LANGS as readonly unknown[]).includes(v)

/** 기기가 원하는 언어들(앞이 먼저) 가운데 우리가 가진 첫 언어 */
export function pickLang(wanted: readonly string[]): Lang {
  for (const w of wanted) {
    const base = w.toLowerCase().split('-')[0]
    if (isLang(base)) return base
  }
  return 'en'
}
const deviceLangs = () => (typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language ?? ''])

function stored(): Lang | null {
  try {
    const v = localStorage.getItem(KEY)
    return isLang(v) ? v : null
  } catch {
    return null
  }
}

const [pref, setPref] = createSignal<Lang | null>(stored())
/** 직접 고른 언어 (null = 기기 언어 따르기) */
export const langPref = pref
/** 지금 화면 언어 */
export const lang = (): Lang => pref() ?? pickLang(deviceLangs())

/** <html lang>: 화면 읽기 발음, 한자 글꼴 모양(일본어/한국어), 줄바꿈 규칙이 이걸 따른다 */
export function applyLang() {
  if (typeof document !== 'undefined') document.documentElement.lang = lang()
}

export function setLang(v: Lang | null) {
  try {
    if (v) localStorage.setItem(KEY, v)
    else localStorage.removeItem(KEY)
  } catch {}
  setPref(v)
  applyLang()
}

type Messages = typeof MESSAGES
export type Key = keyof Messages
/** 값을 넣지 않는 문구의 키 (상수 표에 담아 두는 용도) */
export type PlainKey = { [K in Key]: Messages[K]['ko'] extends string ? K : never }[Key]
type Args<K extends Key> = Messages[K]['ko'] extends (...a: infer A) => string ? A : []

/** 지금 언어의 문구. 값이 들어가는 문구는 뒤에 이어서: tr('count.songs', 3) */
export function tr<K extends Key>(key: K, ...args: Args<K>): string {
  const m = MESSAGES[key][lang()] as string | ((...a: unknown[]) => string)
  return typeof m === 'string' ? m : m(...args)
}

/** 문장 안에 아이콘·링크가 섞여 문자열로 못 두는 것: 언어마다 통째로 그린다 */
export const byLang = <T>(o: Record<Lang, () => T>): T => o[lang()]()

/** 날짜·시각 모양 (Intl). 기기가 영국·호주 영어면 그 모양으로 */
export const locale = (): string => {
  const l = lang()
  return deviceLangs().find((d) => d.toLowerCase().split('-')[0] === l) ?? { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP' }[l]
}

/** 서버가 문장 없이 짧은 영어만 보내는 오류 (app.ts·routes/*.ts의 status(404, 'not found') 등) */
export const SERVER_TEXT: Record<string, PlainKey> = {
  'not found': 'server.notFound',
  'track not found': 'server.notFound',
  'bad index': 'server.notFound',
  'empty playlist': 'server.emptyPlaylist',
  'own playlist': 'server.ownPlaylist',
  'not ready': 'server.notReady',
  'queue changed': 'queue.changed',
  unauthorized: 'server.unauthorized',
  forbidden: 'server.forbidden',
}

/**
 * 서버가 준 오류를 지금 언어로. 서버는 코드(error)와 한국어 문장(message)을 같이 준다
 * (설치된 맥·Windows 앱이 message를 그대로 보여 주므로 서버 쪽은 그대로 둔다). 한국어이거나 모르는 코드면 message 그대로.
 */
export function serverMessage(body: unknown): string | null {
  if (typeof body === 'string') return Object.hasOwn(SERVER_TEXT, body) ? tr(SERVER_TEXT[body]!) : body
  const b = body as { error?: unknown; message?: unknown; retryAfterSec?: unknown } | null
  if (!b || typeof b !== 'object') return null
  const l = lang()
  const known = l !== 'ko' && typeof b.error === 'string' && Object.hasOwn(SERVER_ERRORS, b.error) ? SERVER_ERRORS[b.error]![l] : null
  if (known) return known(Math.max(1, Math.round(Number(b.retryAfterSec) || 3)))
  return typeof b.message === 'string' ? b.message : null
}

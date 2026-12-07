/**
 * 데스크톱 키보드 단축키. 맥 앱 메뉴와 같은 동작이지만, 브라우저가 쓰는 ⌘L·⌘1·⌘[ 같은 조합은 건드리지 않고
 * 웹 플레이어에서 흔한 한 글자 키를 쓴다 (입력칸에 글을 쓰는 중이면 Esc 말고는 반응하지 않는다).
 * 목록은 SHORTCUTS 하나 — 도움말 창(?)도 이걸 그대로 보여준다.
 */
import { createSignal } from 'solid-js'
import { player, engine } from '../player/store.ts'
import { createPlaylist, toggleLike } from './library.ts'
import { closeNow, nowOpening } from './nowSheet.ts'
import { setPanel, panel, togglePanel, toast, undoLast } from './ui.ts'
import { toggleMute } from './volume.ts'

export interface Shortcut {
  keys: string[]
  label: string
  group: '재생' | '이동' | '화면'
}

const mac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
export const MOD = mac ? '⌘' : 'Ctrl'
export const ALT = mac ? '⌥' : 'Alt'

export const SHORTCUTS: Shortcut[] = [
  { keys: ['Space'], label: '재생 / 일시정지', group: '재생' },
  { keys: ['K'], label: '재생 / 일시정지', group: '재생' },
  { keys: ['Shift', 'N'], label: '다음 곡', group: '재생' },
  { keys: ['Shift', 'P'], label: '이전 곡', group: '재생' },
  { keys: ['←', '→'], label: '5초 뒤로 / 앞으로', group: '재생' },
  { keys: ['L'], label: '지금 곡 좋아요', group: '재생' },
  { keys: ['M'], label: '음소거', group: '재생' },
  { keys: [MOD, 'Z'], label: '되돌리기 (큐·플레이리스트에서 빼기, 비우기)', group: '재생' },
  { keys: ['/'], label: '검색', group: '이동' },
  { keys: [MOD, 'K'], label: '검색', group: '이동' },
  { keys: [ALT, '1'], label: '홈', group: '이동' },
  { keys: [ALT, '2'], label: '트렌딩', group: '이동' },
  { keys: [ALT, '3'], label: '보관함', group: '이동' },
  { keys: [ALT, '4'], label: '좋아요한 곡', group: '이동' },
  { keys: [ALT, 'N'], label: '새 플레이리스트', group: '이동' },
  { keys: [ALT, ','], label: '설정', group: '이동' },
  { keys: ['F'], label: '크게 보기 열기 / 닫기', group: '화면' },
  { keys: ['Q'], label: '재생 목록 패널', group: '화면' },
  { keys: ['Y'], label: '가사 패널', group: '화면' },
  { keys: ['Esc'], label: '닫기 (메뉴 · 창 · 패널)', group: '화면' },
  { keys: ['?'], label: '단축키 보기', group: '화면' },
]

export const [helpOpen, setHelpOpen] = createSignal(false)

/**
 * 한 글자 단축키(K·L·M·F·Q·Y·/·?·Shift+N/P) 켜기. 음성 입력이나 키를 잘못 누르기 쉬운 사람은 끌 수 있게 (WCAG 2.1.4).
 * 스페이스·방향키·Esc·⌘K·⌥ 조합은 글자 키가 아니라 그대로 둔다. 기기마다 (키보드 습관은 기기 따라 다르다)
 */
const SINGLE_KEYS = 'midify.singleKeys'
const [singleKeys, setSingleKeysSignal] = createSignal(readSingleKeys())
export { singleKeys }
function readSingleKeys() {
  try {
    return localStorage.getItem(SINGLE_KEYS) !== 'off'
  } catch {
    return true
  }
}
export function setSingleKeys(on: boolean) {
  setSingleKeysSignal(on)
  try {
    if (on) localStorage.removeItem(SINGLE_KEYS)
    else localStorage.setItem(SINGLE_KEYS, 'off')
  } catch {
    /* 저장 못 해도 이번엔 적용 */
  }
}

type Go = (to: '/' | '/search' | '/trending' | '/library' | '/liked' | '/settings' | '/now') => void

/** 글을 쓰는 자리 (여기선 한 글자 단축키를 먹으면 안 된다) */
const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null
  if (!el) return false
  if (el.isContentEditable) return true
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  return el instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button', 'submit'].includes(el.type)
}

/** 스페이스·엔터를 스스로 쓰는 컨트롤 (버튼을 누르는 중엔 재생/정지로 가로채지 않는다) */
const activates = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('button, a, [role="button"], [role="menuitem"], input, summary')
/**
 * 방향키를 스스로 쓰는 곳 (슬라이더·메뉴·목록·탭 묶음·선택 칸). 버튼·링크는 방향키를 안 쓰니 여기 없다:
 * 재생 버튼을 누른 뒤처럼 버튼에 포커스가 남아 있어도 ← → 는 5초 이동 (맥·Windows 앱에서 늘 되게)
 */
const usesArrows = (t: EventTarget | null) =>
  !!(t as HTMLElement | null)?.closest?.(
    'input, textarea, select, [contenteditable="true"], [role="slider"], [role="menu"], [role="menuitem"], [role="listbox"], [role="tablist"], [role="radiogroup"]',
  )

/** 열린 메뉴·대화상자가 있으면 그쪽이 키를 처리한다 */
const overlayOpen = () => !!document.querySelector('[role="menu"], [role="dialog"][aria-modal="true"]')

export function installShortcuts(o: { go: Go; path: () => string; back: () => void }) {
  const focusSearch = () => {
    if (o.path() !== '/search') o.go('/search')
    // 검색 화면이 그려진 뒤에
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-testid="search-input"]')?.focus()))
  }

  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return
    const key = e.key
    const code = e.code

    if (key === 'Escape') {
      if (helpOpen()) return setHelpOpen(false)
      if (overlayOpen()) return // 메뉴·대화상자가 스스로 닫는다
      if (typing(e.target)) return void (e.target as HTMLElement).blur()
      if (nowOpening()) return closeNow() // 열리는 중 (주소는 다 열린 뒤에 바뀐다)
      if (o.path() === '/now') return o.back()
      if (panel()) return setPanel(null)
      return
    }

    // ? 로 연 도움말은 ? 로 다시 닫는다 (열려 있으면 대화상자라 아래의 다른 단축키는 쉰다)
    if (helpOpen() && (key === '?' || (e.shiftKey && code === 'Slash'))) return (e.preventDefault(), setHelpOpen(false))

    // ⌘K / Ctrl+K: 검색 (입력 중에도)
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && code === 'KeyK') {
      e.preventDefault()
      return focusSearch()
    }

    if (typing(e.target) || overlayOpen()) return

    // ⌥/Alt + 숫자·글자: 이동 (맥에서 ⌥는 글자를 바꾸므로 e.code로 본다)
    if (e.altKey && !e.metaKey && !e.ctrlKey) {
      const to = ({ Digit1: '/', Digit2: '/trending', Digit3: '/library', Digit4: '/library/liked', Comma: '/settings' } as const)[code as 'Digit1']
      if (to) return (e.preventDefault(), o.go(to))
      if (code === 'KeyN') return (e.preventDefault(), void createPlaylist())
      return
    }
    // ⌘Z / Ctrl+Z: 방금 한 빼기·비우기 되돌리기 (되돌릴 게 없으면 브라우저 몫)
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && code === 'KeyZ') {
      if (undoLast()) e.preventDefault()
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return // 나머지 조합은 브라우저 몫

    // 한 글자 단축키를 꺼 뒀으면 글자 아닌 키(스페이스·방향키)만
    if (!singleKeys() && key !== ' ' && !key.startsWith('Arrow')) return

    // 글자 키는 e.code(자판 위치)로 본다: 한글 입력 상태면 e.key가 'ㅏ' 같은 자모라 e.key로는 안 걸린다
    if (e.shiftKey && code === 'KeyN') return (e.preventDefault(), engine().next())
    if (e.shiftKey && code === 'KeyP') return (e.preventDefault(), engine().prev())
    if (key === '?' || (e.shiftKey && code === 'Slash')) return (e.preventDefault(), setHelpOpen(true))
    if (e.shiftKey) return

    const k = key === ' ' || key.startsWith('Arrow') ? key : code
    switch (k) {
      case ' ':
        if (activates(e.target)) return
        e.preventDefault()
        return engine().toggle()
      case 'KeyK':
        e.preventDefault()
        return engine().toggle()
      case 'ArrowLeft':
      case 'ArrowRight': {
        // 슬라이더·메뉴·목록 안에서 방향키를 쓰는 중이면 놔둔다
        if (usesArrows(e.target) || !player.item) return
        e.preventDefault()
        return engine().seekTrack(player.position + (k === 'ArrowLeft' ? -5 : 5))
      }
      case 'KeyL': {
        const id = player.item?.itunesId
        if (!id) return
        e.preventDefault()
        return void toggleLike(id)
      }
      case 'Slash':
        e.preventDefault()
        return focusSearch()
      case 'KeyF':
        e.preventDefault()
        if (nowOpening()) return closeNow()
        if (o.path() === '/now') return o.back()
        if (!player.item) return toast('재생 중인 곡이 없어요')
        return o.go('/now')
      case 'KeyM':
        e.preventDefault()
        return toggleMute()
      case 'KeyQ':
        e.preventDefault()
        return togglePanel('queue')
      case 'KeyY':
        e.preventDefault()
        return togglePanel('lyrics')
    }
  })
}

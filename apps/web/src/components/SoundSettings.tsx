/**
 * 설정 > 소리: 음량 평준화 · 곡 사이 공백 없애기(gapless) · 크로스페이드 · 이퀄라이저. 이 기기에만 저장 (lib/sound.ts).
 * Safari·iPhone(네이티브 HLS)과 Linux 앱(WebKitGTK)은 Web Audio로 소리를 처리하지 않는다 (player/fx.ts): 못 쓰는 건 끄고 이유를 보여 준다.
 */
import { For, Show } from 'solid-js'
import {
  CROSSFADE_MAX,
  EQ_BANDS,
  EQ_MAX_DB,
  EQ_PRESETS,
  setCrossfade,
  setEqGain,
  setEqPreset,
  setGapless,
  setNormalize,
  sound,
} from '../lib/sound.ts'
import { isWebKitGTK } from '../lib/platform.ts'
import { fx } from '../player/store.ts'
import { tr } from '../lib/i18n.ts'

/** 프리셋 라디오: ←/→(↑/↓)로 옆 프리셋을 고른다 (lib/keys.ts는 radiogroup 안의 화살표를 그 요소에 맡긴다) */
function presetKeys(e: KeyboardEvent & { currentTarget: HTMLElement }) {
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
  if (!step) return
  e.preventDefault()
  const i = EQ_PRESETS.findIndex((pr) => pr.id === sound.eq.preset)
  const next = EQ_PRESETS[(Math.max(i, step > 0 ? -1 : 0) + step + EQ_PRESETS.length) % EQ_PRESETS.length]!
  setEqPreset(next.id)
  e.currentTarget.querySelector<HTMLElement>(`[data-preset="${next.id}"]`)?.focus()
}

export function SoundSettings(p: { row: string }) {
  const f = fx()
  const web = f.webAudio
  const normOk = web || f.elementVolume
  const check = 'size-5 shrink-0 accent-[var(--color-accent-strong)] disabled:opacity-40'
  const unsupported = () => tr(isWebKitGTK() ? 'sound.noLinux' : 'sound.noSafari')

  return (
    <>
      <label class={p.row}>
        <div>
          <div class="font-medium">{tr('sound.normalize')}</div>
          <div class="text-sm text-faint">
            {normOk ? tr('sound.normalizeSub') : tr('sound.normalizeNo')}
          </div>
        </div>
        <input type="checkbox" class={check} disabled={!normOk} checked={normOk && sound.normalize} onChange={(e) => setNormalize(e.currentTarget.checked)} />
      </label>

      <label class={p.row}>
        <div>
          <div class="font-medium">{tr('sound.gapless')}</div>
          <div class="text-sm text-faint">{web ? tr('sound.gaplessSub') : unsupported()}</div>
        </div>
        <input type="checkbox" class={check} disabled={!web} checked={web && sound.gapless} onChange={(e) => setGapless(e.currentTarget.checked)} />
      </label>

      <div class={`${p.row} flex-wrap`}>
        <div class="min-w-0">
          <div class="font-medium">{tr('sound.crossfade')}</div>
          <div class="text-sm text-faint">{web ? tr('sound.crossfadeSub') : unsupported()}</div>
        </div>
        <div class="flex w-full items-center gap-3 sm:w-56">
          <input
            type="range"
            class="w-full accent-[var(--color-accent-strong)] disabled:opacity-40"
            min="0"
            max={CROSSFADE_MAX}
            step="1"
            disabled={!web}
            value={web ? sound.crossfade : 0}
            aria-label={tr('sound.crossfadeLen')}
            onInput={(e) => setCrossfade(Number(e.currentTarget.value))}
          />
          <span class="w-10 shrink-0 text-right text-sm tabular-nums text-dim">{web && sound.crossfade > 0 ? tr('sound.seconds', sound.crossfade) : tr('common.off')}</span>
        </div>
      </div>

      <div class="border-b border-line py-4">
        <div class="font-medium">{tr('sound.eq')}</div>
        <div class="text-sm text-faint">{web ? tr('sound.eqSub') : unsupported()}</div>
        <Show when={web}>
          <div class="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label={tr('sound.eqPresets')} onKeyDown={presetKeys}>
            <For each={EQ_PRESETS}>
              {(pr) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={sound.eq.preset === pr.id}
                  data-preset={pr.id}
                  class="rounded-full px-3 py-1.5 text-sm transition-colors"
                  classList={{
                    'bg-fg text-bg font-semibold': sound.eq.preset === pr.id,
                    'bg-white/[0.07] hover:bg-white/[0.12] active:bg-white/[0.16]': sound.eq.preset !== pr.id,
                  }}
                  onClick={() => setEqPreset(pr.id)}
                >
                  {tr(pr.name)}
                </button>
              )}
            </For>
            <Show when={sound.eq.preset === 'custom'}>
              <span class="rounded-full bg-fg px-3 py-1.5 text-sm font-semibold text-bg">{tr('sound.eq.custom')}</span>
            </Show>
          </div>
          <div class="mt-4 grid grid-cols-5 gap-1">
            <For each={EQ_BANDS}>
              {(band, i) => (
                <div class="flex flex-col items-center gap-1">
                  <span class="text-xs tabular-nums text-dim">{fmtDb(sound.eq.gains[i()] ?? 0)}</span>
                  <input
                    type="range"
                    class="eq h-32 w-8 accent-[var(--color-accent-strong)]"
                    style={{ 'writing-mode': 'vertical-lr', direction: 'rtl' }}
                    min={-EQ_MAX_DB}
                    max={EQ_MAX_DB}
                    step="1"
                    value={sound.eq.gains[i()] ?? 0}
                    aria-label={`${band.label}Hz`}
                    onInput={(e) => setEqGain(i(), Number(e.currentTarget.value))}
                  />
                  <span class="text-xs text-faint">{band.label}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </>
  )
}

const fmtDb = (db: number) => (db > 0 ? `+${db}` : `${db}`)

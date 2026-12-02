/**
 * 아이콘 생성. 실행: bun scripts/make-icons.ts (apps/web에서)
 *
 * 디자인: 먹색 바탕 아래쪽에서 번지는 오로라(보라 · 주황 · 호박색) + 필름 그레인, 그 위에 크림색 이탤릭 세리프 'm'과
 * 형광 라임 마침표. → "m." 웹 워드마크(components/Brand.tsx: "midify.")와 같은 글꼴·같은 점.
 * 글자는 Instrument Serif Italic(OFL, @fontsource)의 윤곽선을 그대로 path로 옮긴다 — 아이콘엔 글꼴이 필요 없다.
 * SVG 한 장을 만들고 @resvg/resvg-js로 크기별 PNG를 굽는다 (외부 CLI 없음).
 *
 *   apps/web/public/icon.svg               파비콘 (그레인 없음: 작게 보면 지저분하다)
 *   apps/web/public/icon-{192,512}.png     PWA (둥근 사각형, 모서리 투명)
 *   apps/web/public/icon-maskable-512.png  PWA maskable (꽉 찬 사각형, 안전 영역 안에 그림)
 *   apps/web/public/apple-touch-icon.png   iOS 홈 화면 (꽉 찬 사각형, iOS가 모서리를 깎음)
 *   macos/Midify/Resources/Assets.xcassets/AppIcon.appiconset  macOS 앱 아이콘 (1024 격자 안 824 사각형 + 그림자)
 *   macos/…/Assets.xcassets/{MenuBarMark,MenuBarMarkPlaying,Grain}.imageset  메뉴바 아이콘 · 첫 화면 그레인
 *   macos/Fonts/InstrumentSerif-*.ttf      맥 앱 워드마크·제목 글꼴 (woff → ttf)
 *   macos/dmg/background{,@2x}.png         .dmg 창 배경
 */
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { Resvg } from '@resvg/resvg-js'
import opentype from 'opentype.js'

export const COLORS = {
  ink: '#09090B',
  cream: ['#FFFBF2', '#ECE4D4'] as const,
  lime: '#D7FF3A',
  violet: '#5B3BFF',
  ember: '#FF4F1F',
  amber: '#FFB547',
}

const FONT_DIR = join(import.meta.dir, '../node_modules/@fontsource/instrument-serif/files')
const FONT = join(FONT_DIR, 'instrument-serif-latin-400-italic.woff')
const PRETENDARD = join(import.meta.dir, '../node_modules/pretendard/dist/public/static')

/**
 * WOFF(1) → TTF. macOS 앱은 woff를 못 읽으므로 표 디렉터리를 sfnt로 되돌리고 zlib으로 눌린 표를 푼다
 * (표 내용·체크섬은 그대로라 글꼴은 원본과 같다)
 */
function woffToTtf(woff: Uint8Array): Uint8Array {
  const dv = new DataView(woff.buffer, woff.byteOffset, woff.byteLength)
  if (dv.getUint32(0) !== 0x774f4646) throw new Error('not a WOFF file')
  const flavor = dv.getUint32(4)
  const n = dv.getUint16(12)
  const tables = Array.from({ length: n }, (_, i) => {
    const o = 44 + i * 20
    const [tag, offset, compLength, origLength, checksum] = [0, 4, 8, 12, 16].map((k) => dv.getUint32(o + k)) as [number, number, number, number, number]
    const raw = woff.subarray(offset, offset + compLength)
    return { tag, checksum, data: compLength < origLength ? new Uint8Array(inflateSync(raw)) : raw }
  })
  const pow = 2 ** Math.floor(Math.log2(n))
  const head = 12 + n * 16
  const out = new Uint8Array(head + tables.reduce((a, t) => a + ((t.data.length + 3) & ~3), 0))
  const ov = new DataView(out.buffer)
  ov.setUint32(0, flavor)
  ov.setUint16(4, n)
  ov.setUint16(6, pow * 16)
  ov.setUint16(8, Math.log2(pow))
  ov.setUint16(10, n * 16 - pow * 16)
  let at = head
  tables.forEach((t, i) => {
    ov.setUint32(12 + i * 16, t.tag)
    ov.setUint32(16 + i * 16, t.checksum)
    ov.setUint32(20 + i * 16, at)
    ov.setUint32(24 + i * 16, t.data.length)
    out.set(t.data, at)
    at += (t.data.length + 3) & ~3
  })
  return out
}

/** 'm' 윤곽선 + 마침표 위치 (512 좌표). scale: 안전 영역용 축소 */
async function mark(scale = 1) {
  const font = opentype.parse(await Bun.file(FONT).arrayBuffer())
  const size = 500 * scale
  const probe = font.getPath('m', 0, 0, size).getBoundingBox()
  const w = probe.x2 - probe.x1
  const h = probe.y2 - probe.y1
  const dotR = 28 * scale
  const gap = 16 * scale
  // 'm' + 점을 한 덩어리로 보고 가운데 정렬 (시각 중심을 살짝 위로)
  const total = w + gap + dotR * 2
  const x = 256 - total / 2 - probe.x1
  const y = 258 - h / 2 - probe.y1
  const p = font.getPath('m', x, y, size)
  const bb = p.getBoundingBox()
  return { d: p.toPathData(2), dot: { cx: bb.x2 + gap + dotR - 10 * scale, cy: bb.y2 - dotR, r: dotR } }
}

/** 오로라: 흐림 필터 대신 부드러운 방사형 그라데이션 (resvg가 큰 blur에서 죽고, 이쪽이 가볍다) */
const ORBS = [
  { cx: 60, cy: 560, r: 400, c: COLORS.violet, o: 0.95 },
  { cx: 470, cy: 580, r: 380, c: COLORS.ember, o: 0.95 },
  { cx: 280, cy: 640, r: 300, c: COLORS.amber, o: 0.7 },
  { cx: 500, cy: -60, r: 260, c: COLORS.violet, o: 0.35 },
]

interface Opts {
  /** 둥근 모서리 (512 기준). 0이면 꽉 찬 사각형 */
  radius: number
  grain: boolean
  /** 글자 크기 배율 (maskable 안전 영역) */
  scale?: number
}

export async function iconSvg({ radius, grain, scale = 1 }: Opts, frame?: { canvas: number; inset: number; shadow: boolean }) {
  const m = await mark(scale)
  const orbs = ORBS.map(
    (o, i) =>
      `<radialGradient id="o${i}" cx="${o.cx}" cy="${o.cy}" r="${o.r}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${o.c}" stop-opacity="${o.o}"/><stop offset=".35" stop-color="${o.c}" stop-opacity="${(o.o * 0.55).toFixed(3)}"/><stop offset=".7" stop-color="${o.c}" stop-opacity="${(o.o * 0.12).toFixed(3)}"/><stop offset="1" stop-color="${o.c}" stop-opacity="0"/></radialGradient>`,
  ).join('')
  const art = `<g clip-path="url(#c)">
<rect width="512" height="512" fill="${COLORS.ink}"/>
${ORBS.map((_, i) => `<rect width="512" height="512" fill="url(#o${i})"/>`).join('')}
${grain ? '<rect width="512" height="512" filter="url(#n)" opacity=".3"/>' : ''}
<path d="${m.d}" fill="url(#t)"/>
<circle cx="${m.dot.cx.toFixed(1)}" cy="${m.dot.cy.toFixed(1)}" r="${m.dot.r.toFixed(1)}" fill="${COLORS.lime}"/>
</g>`
  const defs = `<defs>
${orbs}
<linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${COLORS.cream[0]}"/><stop offset="1" stop-color="${COLORS.cream[1]}"/></linearGradient>
<clipPath id="c"><rect width="512" height="512" rx="${radius}"/></clipPath>
${grain ? '<filter id="n" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" stitchTiles="stitch"/><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .9 -.32"/></filter>' : ''}
${frame?.shadow ? '<radialGradient id="s" cx=".5" cy=".5" r=".5"><stop offset=".78" stop-color="#000" stop-opacity=".45"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>' : ''}
</defs>`
  if (!frame) return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">\n${defs}\n${art}\n</svg>\n`

  // macOS: 큰 캔버스 안에 아이콘을 줄여 넣고, 아래로 옅은 그림자
  const k = (frame.canvas - 2 * frame.inset) / 512
  const shadow = frame.shadow
    ? `<rect x="${frame.inset - 14}" y="${frame.inset + 4}" width="${frame.canvas - 2 * frame.inset + 28}" height="${frame.canvas - 2 * frame.inset + 36}" rx="${radius * k + 20}" fill="url(#s)"/>`
    : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${frame.canvas} ${frame.canvas}" width="${frame.canvas}" height="${frame.canvas}">
${defs}
${shadow}
<g transform="translate(${frame.inset} ${frame.inset}) scale(${k})">${art}</g>
</svg>
`
}

const png = (svg: string, size: number) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()
const pngH = (svg: string, height: number) => new Resvg(svg, { fitTo: { mode: 'height', value: height } }).render().asPng()

/**
 * 글자 윤곽선 + 라임 점 SVG (여백 없이 딱 맞게). macOS 앱의 워드마크·메뉴바 아이콘용.
 * dot: 'lime' | 'ink'(템플릿 이미지: 단색) | null
 */
async function textSvg(text: string, fill: string, dot: string | null) {
  const font = opentype.parse(await Bun.file(FONT).arrayBuffer())
  const size = 200
  // font.getPath(여러 글자)는 이 글꼴의 ccmp 치환에서 opentype.js가 죽는다 → 글자마다 직접 늘어놓는다
  const layout = (x: number, y: number) => {
    const path = new opentype.Path()
    let prev: opentype.Glyph | null = null
    for (const ch of text) {
      const g = font.charToGlyph(ch)
      if (prev) x += (font.getKerningValue(prev, g) * size) / font.unitsPerEm
      path.extend(g.getPath(x, y, size))
      x += ((g.advanceWidth ?? 0) * size) / font.unitsPerEm
      prev = g
    }
    return Object.assign(path, { end: x })
  }
  const p = layout(0, 0)
  const bb = p.getBoundingBox()
  // 점은 웹 .brand-dot과 같은 비율: 지름 0.19em, 마지막 글자 진행폭 + 0.07em, 기준선 위에 앉는다
  const r = size * 0.095
  const dotX = p.end + size * 0.07 + r
  const pad = 2
  const right = dot ? Math.max(bb.x2, dotX + r) : bb.x2
  const w = right - bb.x1 + pad * 2
  const h = bb.y2 - bb.y1 + pad * 2
  const tx = -bb.x1 + pad
  const ty = -bb.y1 + pad
  const shifted = layout(tx, ty)
  const cx = dotX + tx
  const cy = ty - r
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w.toFixed(1)} ${h.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}">
<path d="${shifted.toPathData(2)}" fill="${fill}"/>
${dot ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${dot}"/>` : ''}
</svg>
`
}

/** 에셋 카탈로그 이미지 세트 (높이 pt 기준 1x·2x·3x) */
async function imageSet(dir: string, name: string, svg: string, heightPt: number, template: boolean) {
  const set = join(dir, `${name}.imageset`)
  await mkdir(set, { recursive: true })
  const images = []
  for (const scale of [1, 2, 3]) {
    const filename = `${name}@${scale}x.png`
    await writeFile(join(set, filename), pngH(svg, heightPt * scale))
    images.push({ idiom: 'universal', filename, scale: `${scale}x` })
  }
  const props = template ? { 'template-rendering-intent': 'template' } : undefined
  await writeFile(join(set, 'Contents.json'), `${JSON.stringify({ images, info: { version: 1, author: 'midify' }, ...(props ? { properties: props } : {}) }, null, 2)}\n`)
}

/** 필름 그레인 타일 (흰 점 + 투명). 맥 앱 첫 화면에 깔아 웹 랜딩의 .grain과 같은 질감을 낸다 */
const grainSvg = () => `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
<filter id="n" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="3" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1 0 0 0 0"/></filter>
<rect width="256" height="256" filter="url(#n)"/>
</svg>`

/**
 * .dmg 창 배경 (660×420pt). 아이콘 자리: midify.app (170, 205), Applications (490, 205) — deploy/mac.sh의 Finder 배치와 같아야 한다.
 * Finder가 아이콘 아래에 이름을 쓰는 줄(약 y 270~295)은 비워 둔다
 */
function dmgBackgroundSvg() {
  const orbs = [
    { cx: 40, cy: 470, r: 330, c: COLORS.violet, o: 0.7 },
    { cx: 640, cy: 480, r: 320, c: COLORS.ember, o: 0.62 },
    { cx: 330, cy: 520, r: 240, c: COLORS.amber, o: 0.4 },
  ]
  const grad = orbs
    .map((o, i) => `<radialGradient id="o${i}" cx="${o.cx}" cy="${o.cy}" r="${o.r}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${o.c}" stop-opacity="${o.o}"/><stop offset=".45" stop-color="${o.c}" stop-opacity="${(o.o * 0.35).toFixed(3)}"/><stop offset="1" stop-color="${o.c}" stop-opacity="0"/></radialGradient>`)
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 660 420" width="660" height="420">
<defs>${grad}
<filter id="n" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="5" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1 0 0 0 0"/></filter>
<marker id="a" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1L8 5L1 9" fill="none" stroke="${COLORS.cream[0]}" stroke-opacity=".7" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></marker>
</defs>
<rect width="660" height="420" fill="${COLORS.ink}"/>
${orbs.map((_, i) => `<rect width="660" height="420" fill="url(#o${i})"/>`).join('')}
<rect width="660" height="420" filter="url(#n)" opacity=".06"/>
<text x="34" y="54" font-family="Instrument Serif" font-style="italic" font-size="34" fill="${COLORS.cream[0]}">midify</text>
<circle cx="124.5" cy="50.8" r="3.3" fill="${COLORS.lime}"/>
<text x="626" y="50" text-anchor="end" font-family="Pretendard" font-weight="600" font-size="10" letter-spacing="2.2" fill="${COLORS.cream[0]}" fill-opacity=".5">FOR MAC</text>
<line x1="262" y1="200" x2="398" y2="200" stroke="${COLORS.cream[0]}" stroke-opacity=".7" stroke-width="1.4" stroke-dasharray="2 6" stroke-linecap="round" marker-end="url(#a)"/>
<text x="330" y="184" text-anchor="middle" font-family="Instrument Serif" font-style="italic" font-size="18" fill="${COLORS.cream[0]}" fill-opacity=".8">drag</text>
<text x="330" y="352" text-anchor="middle" font-family="Pretendard" font-weight="600" font-size="14" fill="${COLORS.cream[0]}">midify를 Applications 폴더로 끌어다 놓으세요</text>
<text x="330" y="376" text-anchor="middle" font-family="Pretendard" font-size="11" fill="${COLORS.cream[0]}" fill-opacity=".55">처음 열 때 막히면 시스템 설정 › 개인정보 보호 및 보안 › ‘그래도 열기’</text>
</svg>
`
}

if (import.meta.main) {
  const pub = join(import.meta.dir, '../public')
  const rounded = await iconSvg({ radius: 115, grain: true })
  const full = await iconSvg({ radius: 0, grain: true })
  // maskable: 원 지름 80% 안전 영역 안에 들어오게 글자만 줄이고 바탕은 끝까지
  const maskable = await iconSvg({ radius: 0, grain: true, scale: 0.78 })

  await writeFile(join(pub, 'icon.svg'), await iconSvg({ radius: 115, grain: false }))
  await writeFile(join(pub, 'icon-192.png'), png(rounded, 192))
  await writeFile(join(pub, 'icon-512.png'), png(rounded, 512))
  await writeFile(join(pub, 'apple-touch-icon.png'), png(full, 180))
  await writeFile(join(pub, 'icon-maskable-512.png'), png(maskable, 512))

  // macOS: 1024 캔버스에 824 둥근 사각형 (Apple 아이콘 격자)
  const mac = await iconSvg({ radius: 115, grain: true }, { canvas: 1024, inset: 100, shadow: true })
  const set = join(import.meta.dir, '../../../macos/Midify/Resources/Assets.xcassets/AppIcon.appiconset')
  await mkdir(set, { recursive: true })
  const images: { size: string; idiom: string; filename: string; scale: string }[] = []
  for (const pt of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const px = pt * scale
      const filename = `icon_${pt}x${pt}${scale === 2 ? '@2x' : ''}.png`
      // 아주 작은 크기는 그레인이 뭉개져 얼룩처럼 보인다
      await writeFile(join(set, filename), png(px <= 64 ? await iconSvg({ radius: 115, grain: false }, { canvas: 1024, inset: 100, shadow: true }) : mac, px))
      images.push({ size: `${pt}x${pt}`, idiom: 'mac', filename, scale: `${scale}x` })
    }
  }
  await writeFile(join(set, 'Contents.json'), `${JSON.stringify({ images, info: { version: 1, author: 'midify' } }, null, 2)}\n`)
  await writeFile(join(set, '../Contents.json'), `${JSON.stringify({ info: { version: 1, author: 'midify' } }, null, 2)}\n`)

  // macOS 앱 안: 메뉴바 아이콘(템플릿: 'm', 재생 중엔 'm.'), 첫 화면 그레인. 워드마크는 아래 글꼴로 직접 쓴다
  const assets = join(set, '..')
  await rm(join(assets, 'Wordmark.imageset'), { recursive: true, force: true })
  const grain = join(assets, 'Grain.imageset')
  await mkdir(grain, { recursive: true })
  await writeFile(join(grain, 'Grain.png'), png(grainSvg(), 256))
  await writeFile(join(grain, 'Contents.json'), `${JSON.stringify({ images: [{ idiom: 'universal', filename: 'Grain.png', scale: '2x' }], info: { version: 1, author: 'midify' } }, null, 2)}\n`)
  await imageSet(assets, 'MenuBarMark', await textSvg('m', '#000', null), 16, true)
  await imageSet(assets, 'MenuBarMarkPlaying', await textSvg('m', '#000', '#000'), 16, true)

  // macOS 앱 글꼴 (Instrument Serif, OFL): woff → ttf. project.yml의 빌드 스크립트가 앱의 Resources/Fonts로 복사한다
  const fonts = join(import.meta.dir, '../../../macos/Fonts')
  await mkdir(fonts, { recursive: true })
  for (const [src, out] of [
    ['instrument-serif-latin-400-normal.woff', 'InstrumentSerif-Regular.ttf'],
    ['instrument-serif-latin-400-italic.woff', 'InstrumentSerif-Italic.ttf'],
  ] as const) {
    await writeFile(join(fonts, out), woffToTtf(new Uint8Array(await Bun.file(join(FONT_DIR, src)).arrayBuffer())))
  }
  await writeFile(join(fonts, 'OFL.txt'), await Bun.file(join(FONT_DIR, '../LICENSE')).text())

  // .dmg 창 배경 (deploy/mac.sh가 1x·2x를 묶어 HiDPI tiff로)
  const dmg = join(import.meta.dir, '../../../macos/dmg')
  await mkdir(dmg, { recursive: true })
  const bg = dmgBackgroundSvg()
  const fontFiles = [join(fonts, 'InstrumentSerif-Italic.ttf'), join(PRETENDARD, 'Pretendard-Regular.otf'), join(PRETENDARD, 'Pretendard-SemiBold.otf')]
  for (const [name, w] of [['background.png', 660], ['background@2x.png', 1320]] as const) {
    const r = new Resvg(bg, { fitTo: { mode: 'width', value: w }, font: { fontFiles, loadSystemFonts: false, defaultFontFamily: 'Pretendard' } })
    await writeFile(join(dmg, name), r.render().asPng())
  }
  console.log('icons written')
}

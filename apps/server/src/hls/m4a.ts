/**
 * 곡 하나의 HLS(init.mp4 + seg_N.m4s, 조각난 MP4) → 보통 MP4(m4a) 파일 하나. 오프라인 저장용: 기기가 통째로 받아 두고
 * 웹은 <audio src=blob:>, 맥은 AVPlayer(파일 URL)로 튼다. 재인코딩 없음 — 샘플 바이트를 mdat 하나로 그대로 옮기고 샘플 표(stbl)만 새로 쓴다.
 *
 * 조각을 그냥 이어 붙이지 않는 까닭: AVFoundation(맥·iOS Safari)이 moov의 길이에 조각 길이를 또 더해 길이를 두 배로 읽는다
 * (2026-12 확인: 182초 곡이 363초). 조각 색인(sidx/mfra)도 없어서 탐색도 브라우저마다 다르다 → 어디서나 되는 평범한 모양으로.
 *
 * 나오는 모양 (faststart): ftyp('M4A ') · moov(mvhd · trak(tkhd · edts · mdia(mdhd · hdlr · minf(smhd · dinf · stbl)))) · mdat
 * 청크 = 원래 trun 하나. 오디오라 모든 샘플이 동기 샘플이므로 stss는 없다.
 */
import { boxes, child, Fmp4Error, path, type Box } from './fmp4.ts'

const enc = new TextEncoder()

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = concat(parts)
  const out = new Uint8Array(8 + body.length)
  new DataView(out.buffer).setUint32(0, out.length)
  out.set(enc.encode(type), 4)
  out.set(body, 8)
  return out
}

/** 32비트 정수들 (빅 엔디언) */
function u32s(values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4)
  const dv = new DataView(out.buffer)
  values.forEach((v, i) => {
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new Fmp4Error(`value out of range: ${v}`)
    dv.setUint32(i * 4, v)
  })
  return out
}

/** version 0, flags 0인 full box */
const fullbox = (type: string, ...parts: Uint8Array[]) => box(type, u32s([0]), ...parts)

/** 원래 상자 바이트 복사 */
const copyOf = (buf: Uint8Array, b: Box) => buf.slice(b.start, b.end)

/** 자식 상자를 골라 바꿔 끼운 같은 종류의 상자. pick이 undefined면 그대로, null이면 뺀다 */
function rebuild(buf: Uint8Array, parent: Box, pick: (b: Box) => Uint8Array | null | undefined): Uint8Array {
  const parts: Uint8Array[] = []
  for (const b of boxes(buf, parent.body, parent.end)) {
    const r = pick(b)
    if (r !== null) parts.push(r ?? copyOf(buf, b))
  }
  return box(parent.type, ...parts)
}

/** 상자 안 version에 맞춰 길이 칸을 고친 사본. at0/at1: version 0/1일 때 페이로드(fullbox 머리 포함) 안 길이 칸 위치 */
function withDuration(buf: Uint8Array, b: Box, at0: number, at1: number, value: number): Uint8Array {
  const out = copyOf(buf, b)
  const dv = new DataView(out.buffer)
  const head = b.body - b.start
  if (out[head] === 1) dv.setBigUint64(head + at1, BigInt(value))
  else if (value > 0xffffffff) throw new Fmp4Error('duration too long for version 0 box')
  else dv.setUint32(head + at0, value)
  return out
}

interface Chunk {
  /** 세그먼트 버퍼 안 샘플 바이트 */
  bytes: Uint8Array
  sizes: number[]
  durations: number[]
  sdi: number
}

interface Defaults {
  sdi: number
  duration: number
  size: number
}

/** moof 하나에서 이 트랙의 청크들 (trun 하나 = 청크 하나) */
function readMoof(buf: Uint8Array, moof: Box, trackId: number, trex: Defaults): Chunk[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const out: Chunk[] = []
  for (const traf of boxes(buf, moof.body, moof.end)) {
    if (traf.type !== 'traf') continue
    const tfhd = child(buf, traf, 'tfhd')
    if (!tfhd) throw new Fmp4Error('traf without tfhd')
    const tf = dv.getUint32(tfhd.body) & 0xffffff
    if (dv.getUint32(tfhd.body + 4) !== trackId) continue
    if (tf & 0x01) throw new Fmp4Error('absolute base_data_offset not supported')
    let q = tfhd.body + 8
    const d: Defaults = { ...trex }
    if (tf & 0x02) (d.sdi = dv.getUint32(q)), (q += 4)
    if (tf & 0x08) (d.duration = dv.getUint32(q)), (q += 4)
    if (tf & 0x10) (d.size = dv.getUint32(q)), (q += 4)
    // 기준 = moof 시작 (default-base-is-moof거나 첫 traf). 다음 trun은 data_offset이 없으면 앞 trun 데이터 바로 뒤
    let next = moof.start

    for (const trun of boxes(buf, traf.body, traf.end)) {
      if (trun.type !== 'trun') continue
      const flags = dv.getUint32(trun.body) & 0xffffff
      const count = dv.getUint32(trun.body + 4)
      let r = trun.body + 8
      let start = next
      if (flags & 0x01) (start = moof.start + dv.getInt32(r)), (r += 4)
      if (flags & 0x04) r += 4 // first_sample_flags
      const sizes: number[] = []
      const durations: number[] = []
      for (let i = 0; i < count; i++) {
        durations.push(flags & 0x100 ? dv.getUint32(r) : d.duration)
        if (flags & 0x100) r += 4
        sizes.push(flags & 0x200 ? dv.getUint32(r) : d.size)
        if (flags & 0x200) r += 4
        if (flags & 0x400) r += 4
        if (flags & 0x800) {
          if (dv.getUint32(r) !== 0) throw new Fmp4Error('composition time offsets not supported')
          r += 4
        }
      }
      if (count && (!durations.every((x) => x > 0) || !sizes.every((x) => x > 0))) throw new Fmp4Error('no sample duration/size available')
      const total = sizes.reduce((a, b) => a + b, 0)
      if (start < 0 || start + total > buf.length) throw new Fmp4Error('sample data out of range')
      if (count) out.push({ bytes: buf.subarray(start, start + total), sizes, durations, sdi: d.sdi })
      next = start + total
    }
  }
  return out
}

/** 같은 값이 이어지는 묶음: [개수, 값]… */
function runs(values: number[]): [number, number][] {
  const out: [number, number][] = []
  for (const v of values) {
    const last = out.at(-1)
    if (last && last[1] === v) last[0]++
    else out.push([1, v])
  }
  return out
}

/**
 * init.mp4 + 세그먼트들(순서대로) → m4a 바이트.
 * 세그먼트는 서버가 원본을 자른 그대로라 (moof mdat)* 이고, 한 세그먼트에 조각이 여러 개일 수 있다
 */
export function toM4a(init: Uint8Array, segments: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const dv = new DataView(init.buffer, init.byteOffset, init.byteLength)
  let moov: Box | undefined
  for (const b of boxes(init, 0, init.length)) if (b.type === 'moov') moov = b
  if (!moov) throw new Fmp4Error('init without moov')

  // 오디오 트랙 하나만 남긴다
  let trak: Box | undefined
  for (const b of boxes(init, moov.body, moov.end)) {
    if (b.type !== 'trak') continue
    const hdlr = path(init, b, 'mdia', 'hdlr')
    if (hdlr && String.fromCharCode(...init.subarray(hdlr.body + 8, hdlr.body + 12)) === 'soun') trak = b
  }
  const mvhd = moov && child(init, moov, 'mvhd')
  const tkhd = trak && child(init, trak, 'tkhd')
  const mdia = trak && child(init, trak, 'mdia')
  const mdhd = mdia && child(init, mdia, 'mdhd')
  const minf = mdia && child(init, mdia, 'minf')
  const stbl = minf && child(init, minf, 'stbl')
  const stsd = stbl && child(init, stbl, 'stsd')
  if (!trak || !mvhd || !tkhd || !mdia || !mdhd || !minf || !stbl || !stsd) throw new Fmp4Error('incomplete audio trak')

  const v1 = (b: Box) => init[b.body] === 1
  const trackId = dv.getUint32(tkhd.body + (v1(tkhd) ? 4 + 16 : 4 + 8))
  const movieScale = dv.getUint32(mvhd.body + (v1(mvhd) ? 4 + 16 : 4 + 8))
  const mediaScale = dv.getUint32(mdhd.body + (v1(mdhd) ? 4 + 16 : 4 + 8))
  if (!movieScale || !mediaScale) throw new Fmp4Error('zero timescale')

  const trex: Defaults = { sdi: 1, duration: 0, size: 0 }
  const mvex = child(init, moov, 'mvex')
  for (const b of mvex ? boxes(init, mvex.body, mvex.end) : []) {
    if (b.type === 'trex' && dv.getUint32(b.body + 4) === trackId) {
      trex.sdi = dv.getUint32(b.body + 8)
      trex.duration = dv.getUint32(b.body + 12)
      trex.size = dv.getUint32(b.body + 16)
    }
  }

  const chunks: Chunk[] = []
  for (const seg of segments) {
    for (const b of boxes(seg, 0, seg.length)) if (b.type === 'moof') chunks.push(...readMoof(seg, b, trackId, trex))
  }
  if (chunks.length === 0) throw new Fmp4Error('no samples')

  const durations = chunks.flatMap((c) => c.durations)
  const sizes = chunks.flatMap((c) => c.sizes)
  const mediaTicks = durations.reduce((a, b) => a + b, 0)
  const toMovie = (ticks: number) => Math.round((ticks * movieScale) / mediaScale)

  // 편집 목록(앞쪽 인코더 지연 건너뛰기)은 살린다: 보여 줄 길이 = 전체 - 건너뛰는 앞부분
  const edts = child(init, trak, 'edts')
  const elst = edts && child(init, edts, 'elst')
  let presentTicks = mediaTicks
  let newEdts: Uint8Array | null = null
  if (elst) {
    const ev1 = init[elst.body] === 1
    const count = dv.getUint32(elst.body + 4)
    const mediaTime = count === 1 ? (ev1 ? Number(dv.getBigInt64(elst.body + 16)) : dv.getInt32(elst.body + 12)) : -1
    if (count === 1 && mediaTime >= 0 && mediaTime < mediaTicks) {
      presentTicks = mediaTicks - mediaTime
      newEdts = box('edts', withDuration(init, elst, 8, 8, toMovie(presentTicks)))
    } else {
      newEdts = null // 알 수 없는 편집 목록: 빼고 전체를 그대로 보여 준다
    }
  }
  const movieDuration = toMovie(presentTicks)

  const stsc = runs(chunks.map((c) => c.sizes.length)).flatMap(([n, per], k, all) => {
    // 같은 '청크당 샘플 수'가 이어지는 첫 청크 번호 (1부터)
    const first = 1 + all.slice(0, k).reduce((a, [m]) => a + m, 0)
    return [[first, per, chunks[first - 1]!.sdi]]
  })
  const sameSize = sizes.every((s) => s === sizes[0])
  const table = (offsets: number[]) =>
    rebuild(init, stbl, (b) => {
      if (b.type === 'stsd') return undefined
      if (b.type === 'stts') {
        const r = runs(durations)
        return fullbox('stts', u32s([r.length, ...r.flat()]))
      }
      if (b.type === 'stsc') return fullbox('stsc', u32s([stsc.length, ...stsc.flat()]))
      if (b.type === 'stsz') return fullbox('stsz', u32s(sameSize ? [sizes[0]!, sizes.length] : [0, sizes.length, ...sizes]))
      if (b.type === 'stco') return fullbox('stco', u32s([offsets.length, ...offsets]))
      return null // stss·ctts·co64·sgpd 같은 건 조각 MP4 init엔 비어 있다 → 버린다
    })

  const buildMoov = (offsets: number[]) => {
    const newTrak = rebuild(init, trak, (b) => {
      if (b.type === 'tkhd') return withDuration(init, b, 20, 28, movieDuration)
      if (b.type === 'edts') return newEdts
      if (b.type !== 'mdia') return undefined
      return rebuild(init, b, (m) => {
        if (m.type === 'mdhd') return withDuration(init, m, 16, 24, mediaTicks)
        if (m.type !== 'minf') return undefined
        return rebuild(init, m, (n) => (n.type === 'stbl' ? table(offsets) : undefined))
      })
    })
    return rebuild(init, moov, (b) => {
      if (b.type === 'mvhd') return withDuration(init, b, 16, 24, movieDuration)
      if (b.type === 'trak') return b.start === trak.start ? newTrak : null
      if (b.type === 'mvex') return null
      return undefined // udta 등
    })
  }

  const ftyp = box('ftyp', enc.encode('M4A '), u32s([0x200]), enc.encode('M4A mp42isom'))
  // stco 크기는 값과 무관 → 0으로 한 번 만들어 크기를 재고, 진짜 위치로 다시
  const mdatHead = 8
  const base = ftyp.length + buildMoov(chunks.map(() => 0)).length + mdatHead
  const offsets: number[] = []
  let o = base
  for (const c of chunks) {
    offsets.push(o)
    o += c.bytes.length
  }
  const newMoov = buildMoov(offsets)
  if (ftyp.length + newMoov.length + mdatHead !== base) throw new Fmp4Error('moov size changed')
  return concat([ftyp, newMoov, box('mdat', ...chunks.map((c) => c.bytes))])
}

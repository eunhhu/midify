/**
 * 조각난 MP4(DASH fMP4) → HLS 세그먼트. 순수 TS, ffmpeg 없음, 재인코딩 없음.
 *
 * YouTube itag 140은 ftyp · moov · sidx · (moof mdat)* 구조다.
 * - init.mp4  = ftyp + moov
 * - seg_N.m4s = 연속한 (moof mdat) 묶음, 목표 길이(기본 6초)가 될 때까지
 * - EXTINF    = trun의 샘플 길이 합 / mdhd timescale  (sidx 없어도 동작)
 * moof/mdat 바이트는 건드리지 않으므로 default-base-is-moof 기준 오프셋이 그대로 유효하다.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TrackPlaylist } from './playlist.ts'

export class Fmp4Error extends Error {}

export interface Box {
  type: string
  start: number
  end: number
  /** 페이로드 시작 (헤더 뒤) */
  body: number
}

export function* boxes(buf: Uint8Array, start: number, end: number): Generator<Box> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let p = start
  while (p + 8 <= end) {
    let size = dv.getUint32(p)
    const type = String.fromCharCode(buf[p + 4]!, buf[p + 5]!, buf[p + 6]!, buf[p + 7]!)
    let header = 8
    if (size === 1) {
      if (p + 16 > end) throw new Fmp4Error(`truncated largesize box ${type}`)
      size = Number(dv.getBigUint64(p + 8))
      header = 16
    } else if (size === 0) {
      size = end - p
    }
    if (size < header || p + size > end) throw new Fmp4Error(`bad box ${type} at ${p} (size ${size})`)
    yield { type, start: p, end: p + size, body: p + header }
    p += size
  }
}

export const child = (buf: Uint8Array, parent: Box, type: string) => {
  for (const b of boxes(buf, parent.body, parent.end)) if (b.type === type) return b
  return undefined
}
export const path = (buf: Uint8Array, parent: Box, ...types: string[]) => {
  let cur: Box | undefined = parent
  for (const t of types) cur = cur && child(buf, cur, t)
  return cur
}

export interface AudioInfo {
  trackId: number
  timescale: number
  sampleRate: number
  channels: number
  codec: string
}

export interface Fragment {
  /** moof 시작 ~ 짝 mdat 끝 */
  start: number
  end: number
  duration: number
}

export interface Fmp4Layout {
  init: Uint8Array
  audio: AudioInfo
  fragments: Fragment[]
}

function parseMoov(buf: Uint8Array, moov: Box) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let audio: AudioInfo | null = null
  for (const trak of boxes(buf, moov.body, moov.end)) {
    if (trak.type !== 'trak') continue
    const hdlr = path(buf, trak, 'mdia', 'hdlr')
    if (!hdlr) continue
    const handler = String.fromCharCode(...buf.subarray(hdlr.body + 8, hdlr.body + 12))
    if (handler !== 'soun') continue

    const tkhd = child(buf, trak, 'tkhd')
    const mdhd = path(buf, trak, 'mdia', 'mdhd')
    const stsd = path(buf, trak, 'mdia', 'minf', 'stbl', 'stsd')
    if (!tkhd || !mdhd || !stsd) throw new Fmp4Error('incomplete audio trak')

    const trackId = dv.getUint32(tkhd.body + (buf[tkhd.body] === 1 ? 4 + 16 : 4 + 8))
    const timescale = dv.getUint32(mdhd.body + (buf[mdhd.body] === 1 ? 4 + 16 : 4 + 8))
    // stsd: fullbox(4) entry_count(4) → 첫 샘플 엔트리
    const entry = boxes(buf, stsd.body + 8, stsd.end).next().value
    if (!entry) throw new Fmp4Error('empty stsd')
    // AudioSampleEntry: reserved(6) dref(2) reserved(8) channelcount(2) samplesize(2) pre_defined(2) reserved(2) samplerate(16.16)
    const channels = dv.getUint16(entry.body + 16)
    const sampleRate = dv.getUint32(entry.body + 24) >>> 16
    audio = { trackId, timescale, sampleRate, channels, codec: entry.type }
    break
  }
  if (!audio) throw new Fmp4Error('no audio track')

  let defaultDuration = 0
  const mvex = child(buf, moov, 'mvex')
  if (!mvex) throw new Fmp4Error('not a fragmented MP4 (no mvex)')
  for (const trex of boxes(buf, mvex.body, mvex.end)) {
    if (trex.type === 'trex' && dv.getUint32(trex.body + 4) === audio.trackId) defaultDuration = dv.getUint32(trex.body + 12)
  }
  return { audio, defaultDuration }
}

/** moof 하나의 길이(초). trun 샘플 길이 → tfhd 기본값 → trex 기본값 순. */
function moofDuration(buf: Uint8Array, moof: Box, audio: AudioInfo, trexDefault: number): number {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let ticks = 0
  for (const traf of boxes(buf, moof.body, moof.end)) {
    if (traf.type !== 'traf') continue
    const tfhd = child(buf, traf, 'tfhd')
    if (!tfhd) throw new Fmp4Error('traf without tfhd')
    const tfFlags = dv.getUint32(tfhd.body) & 0xffffff
    if (dv.getUint32(tfhd.body + 4) !== audio.trackId) continue
    if (tfFlags & 0x01) throw new Fmp4Error('absolute base_data_offset not supported (cannot slice)')
    let q = tfhd.body + 8
    if (tfFlags & 0x02) q += 4
    const tfDefault = tfFlags & 0x08 ? dv.getUint32(q) : trexDefault

    for (const trun of boxes(buf, traf.body, traf.end)) {
      if (trun.type !== 'trun') continue
      const flags = dv.getUint32(trun.body) & 0xffffff
      const count = dv.getUint32(trun.body + 4)
      let r = trun.body + 8
      if (flags & 0x01) r += 4
      if (flags & 0x04) r += 4
      const per = (flags & 0x100 ? 4 : 0) + (flags & 0x200 ? 4 : 0) + (flags & 0x400 ? 4 : 0) + (flags & 0x800 ? 4 : 0)
      if (flags & 0x100) {
        for (let i = 0; i < count; i++) ticks += dv.getUint32(r + i * per)
      } else {
        if (!tfDefault) throw new Fmp4Error('no sample duration available')
        ticks += count * tfDefault
      }
    }
  }
  return ticks / audio.timescale
}

export function parseFmp4(buf: Uint8Array): Fmp4Layout {
  let ftyp: Box | undefined
  let moov: Box | undefined
  const fragments: Fragment[] = []
  let parsed: ReturnType<typeof parseMoov> | undefined
  let openMoof: { box: Box; duration: number } | null = null

  for (const b of boxes(buf, 0, buf.length)) {
    if (b.type === 'ftyp') ftyp = b
    else if (b.type === 'moov') {
      moov = b
      parsed = parseMoov(buf, b)
    } else if (b.type === 'moof') {
      if (!parsed) throw new Fmp4Error('moof before moov')
      openMoof = { box: b, duration: moofDuration(buf, b, parsed.audio, parsed.defaultDuration) }
    } else if (b.type === 'mdat' && openMoof) {
      fragments.push({ start: openMoof.box.start, end: b.end, duration: openMoof.duration })
      openMoof = null
    }
    // sidx, styp, emsg, free 등은 버린다
  }
  if (!ftyp || !moov || !parsed) throw new Fmp4Error('missing ftyp/moov')
  if (fragments.length === 0) throw new Fmp4Error('no fragments')

  const init = new Uint8Array(ftyp.end - ftyp.start + moov.end - moov.start)
  init.set(buf.subarray(ftyp.start, ftyp.end), 0)
  init.set(buf.subarray(moov.start, moov.end), ftyp.end - ftyp.start)
  return { init, audio: parsed.audio, fragments }
}

/** 연속한 조각을 목표 길이까지 묶는다. 마지막 묶음이 너무 짧으면 앞 묶음에 붙인다. */
export function planSegments(fragments: Fragment[], target = 6): Fragment[] {
  const out: Fragment[] = []
  let cur: Fragment | null = null
  for (const f of fragments) {
    if (cur && cur.end !== f.start) throw new Fmp4Error('fragments are not contiguous')
    cur = cur ? { start: cur.start, end: f.end, duration: cur.duration + f.duration } : { ...f }
    if (cur.duration >= target) {
      out.push(cur)
      cur = null
    }
  }
  if (cur) {
    const last = out.at(-1)
    if (last && cur.duration < target / 3) out[out.length - 1] = { start: last.start, end: cur.end, duration: last.duration + cur.duration }
    else out.push(cur)
  }
  return out
}

export const SEGMENT_SECONDS = 6

/** outDir에 init.mp4, seg_00000.m4s…, index.m3u8 을 쓴다. */
export async function writeHls(buf: Uint8Array, outDir: string, target = SEGMENT_SECONDS) {
  const layout = parseFmp4(buf)
  const segs = planSegments(layout.fragments, target)
  await mkdir(outDir, { recursive: true })
  await writeFile(join(outDir, 'init.mp4'), layout.init)

  const playlist: TrackPlaylist = { init: 'init.mp4', segments: [] }
  for (const [i, s] of segs.entries()) {
    const uri = `seg_${String(i).padStart(5, '0')}.m4s`
    await writeFile(join(outDir, uri), buf.subarray(s.start, s.end))
    // m3u8에 적히는 값(소수 6자리)과 같게: timeline은 m3u8을 다시 읽어 계산하므로 여기서도 맞춘다
    playlist.segments.push({ uri, duration: Number(s.duration.toFixed(6)) })
  }

  const maxDur = Math.max(...playlist.segments.map((s) => s.duration))
  const m3u8 = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${Math.ceil(maxDur)}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    `#EXT-X-MAP:URI="${playlist.init}"`,
    ...playlist.segments.flatMap((s) => [`#EXTINF:${s.duration.toFixed(6)},`, s.uri]),
    '#EXT-X-ENDLIST',
    '',
  ].join('\n')
  await writeFile(join(outDir, 'index.m3u8'), m3u8)

  const duration = playlist.segments.reduce((a, s) => a + s.duration, 0)
  return { playlist, audio: layout.audio, duration }
}

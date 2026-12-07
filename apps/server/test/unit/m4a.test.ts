import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boxes, child, Fmp4Error, parseFmp4, path, writeHls, type Box } from '../../src/hls/fmp4.ts'
import { toM4a } from '../../src/hls/m4a.ts'

// fmp4.test.ts와 같은 픽스처: 440Hz 5초, AAC-LC 44.1kHz stereo, 1초 조각
const FIXTURE = join(import.meta.dir, '../fixtures/tone-frag.m4a')
const buf = new Uint8Array(await Bun.file(FIXTURE).arrayBuffer())
const dirs: string[] = []
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

const top = (b: Uint8Array) => [...boxes(b, 0, b.length)]
const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at)

/** 서버가 저장하는 모양 그대로: writeHls로 자른 init + 세그먼트 */
async function hlsOf(target: number) {
  const dir = await mkdtemp(join(tmpdir(), 'midify-m4a-'))
  dirs.push(dir)
  const { playlist } = await writeHls(buf, dir, target)
  const init = new Uint8Array(await readFile(join(dir, 'init.mp4')))
  const segs = await Promise.all(playlist.segments.map(async (s) => new Uint8Array(await readFile(join(dir, s.uri)))))
  return { init, segs }
}

/** 원본 조각 MP4의 샘플 바이트를 순서대로 (trun data_offset + sample_size, default-base-is-moof) */
function originalSamples(b: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  for (const moof of top(b).filter((x) => x.type === 'moof')) {
    for (const traf of boxes(b, moof.body, moof.end)) {
      if (traf.type !== 'traf') continue
      const trun = child(b, traf, 'trun')!
      const flags = u32(b, trun.body) & 0xffffff
      const count = u32(b, trun.body + 4)
      expect(flags & 0x01).toBe(0x01)
      expect(flags & 0x200).toBe(0x200)
      let at = moof.start + new DataView(b.buffer, b.byteOffset).getInt32(trun.body + 8)
      let r = trun.body + 12 + (flags & 0x04 ? 4 : 0)
      const per = (flags & 0x100 ? 4 : 0) + 4 + (flags & 0x400 ? 4 : 0) + (flags & 0x800 ? 4 : 0)
      for (let i = 0; i < count; i++, r += per) {
        const size = u32(b, r + (flags & 0x100 ? 4 : 0))
        out.push(b.subarray(at, at + size))
        at += size
      }
    }
  }
  return out
}

/** m4a의 샘플 표로 샘플 바이트를 다시 꺼낸다 (플레이어가 읽는 방식 그대로: stsc로 청크를 나누고 stco 위치부터 stsz만큼) */
function m4aSamples(m: Uint8Array, stbl: Box): Uint8Array[] {
  const stsz = child(m, stbl, 'stsz')!
  const stsc = child(m, stbl, 'stsc')!
  const stco = child(m, stbl, 'stco')!
  const fixed = u32(m, stsz.body + 4)
  const n = u32(m, stsz.body + 8)
  const size = (i: number) => (fixed ? fixed : u32(m, stsz.body + 12 + i * 4))
  const runs = Array.from({ length: u32(m, stsc.body + 4) }, (_, k) => ({ first: u32(m, stsc.body + 8 + k * 12), per: u32(m, stsc.body + 12 + k * 12) }))
  const chunks = u32(m, stco.body + 4)
  const out: Uint8Array[] = []
  let s = 0
  for (let c = 1; c <= chunks; c++) {
    const per = runs.filter((r) => r.first <= c).at(-1)!.per
    let at = u32(m, stco.body + 8 + (c - 1) * 4)
    for (let k = 0; k < per; k++, s++) {
      out.push(m.subarray(at, at + size(s)))
      at += size(s)
    }
  }
  expect(s).toBe(n)
  return out
}

describe('toM4a (오프라인 저장용 m4a)', () => {
  test('조각이 아닌 보통 MP4: ftyp · moov · mdat, mvex·moof 없음', async () => {
    const { init, segs } = await hlsOf(2)
    const m = toM4a(init, segs)
    expect(top(m).map((b) => b.type)).toEqual(['ftyp', 'moov', 'mdat'])
    expect(String.fromCharCode(...m.subarray(8, 12))).toBe('M4A ')
    const moov = top(m)[1]!
    expect(child(m, moov, 'mvex')).toBeUndefined()
    expect(() => parseFmp4(m)).toThrow(Fmp4Error) // 이제 조각 MP4가 아니다
  })

  test('샘플 바이트·순서가 원본과 같다 (세그먼트 길이와 무관)', async () => {
    const want = originalSamples(buf)
    for (const target of [1, 2, 6]) {
      const { init, segs } = await hlsOf(target)
      const m = toM4a(init, segs)
      const stbl = path(m, top(m)[1]!, 'trak', 'mdia', 'minf', 'stbl')!
      const got = m4aSamples(m, stbl)
      expect(got.length).toBe(want.length)
      expect(got.every((g, i) => Buffer.from(g).equals(Buffer.from(want[i]!)))).toBe(true)
    }
  })

  test('길이: mdhd = 샘플 길이 합, mvhd·tkhd = 편집 목록(앞쪽 지연)을 뺀 보여 줄 길이', async () => {
    const { init, segs } = await hlsOf(2)
    const m = toM4a(init, segs)
    const moov = top(m)[1]!
    const stbl = path(m, moov, 'trak', 'mdia', 'minf', 'stbl')!
    const stts = child(m, stbl, 'stts')!
    let ticks = 0
    for (let k = 0; k < u32(m, stts.body + 4); k++) ticks += u32(m, stts.body + 8 + k * 8) * u32(m, stts.body + 12 + k * 8)
    const mdhd = path(m, moov, 'trak', 'mdia', 'mdhd')!
    expect(u32(m, mdhd.body + 12)).toBe(44100)
    expect(u32(m, mdhd.body + 16)).toBe(ticks)
    expect(ticks / 44100).toBeCloseTo(5.02322, 2)

    const elst = path(m, moov, 'trak', 'edts', 'elst')
    const skip = elst ? new DataView(m.buffer, m.byteOffset).getInt32(elst.body + 12) : 0
    const mvhd = child(m, moov, 'mvhd')!
    const tkhd = path(m, moov, 'trak', 'tkhd')!
    const present = Math.round(((ticks - skip) * u32(m, mvhd.body + 12)) / 44100)
    expect(u32(m, mvhd.body + 16)).toBe(present)
    expect(u32(m, tkhd.body + 20)).toBe(present)
    if (elst) expect(u32(m, elst.body + 8)).toBe(present)
  })

  test('세그먼트가 없거나 moov가 없으면 거부', async () => {
    const { init } = await hlsOf(2)
    expect(() => toM4a(init, [])).toThrow(Fmp4Error)
    expect(() => toM4a(new Uint8Array([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65]), [])).toThrow(Fmp4Error)
  })
})

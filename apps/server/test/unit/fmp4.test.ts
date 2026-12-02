import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Fmp4Error, parseFmp4, planSegments, writeHls } from '../../src/hls/fmp4.ts'
import { parseTrackPlaylist } from '../../src/hls/playlist.ts'

// ffmpeg로 한 번 만들어 커밋한 픽스처: 440Hz 5초, AAC-LC 44.1kHz stereo, 1초 조각, global sidx (DASH와 같은 구조)
const FIXTURE = join(import.meta.dir, '../fixtures/tone-frag.m4a')
const FIXTURE_SECONDS = 5.02322
const buf = new Uint8Array(await Bun.file(FIXTURE).arrayBuffer())
const dirs: string[] = []
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

describe('parseFmp4', () => {
  const layout = parseFmp4(buf)

  test('오디오 트랙 정보', () => {
    expect(layout.audio).toMatchObject({ timescale: 44100, sampleRate: 44100, channels: 2, codec: 'mp4a' })
  })

  test('조각 길이 합 = 실제 길이', () => {
    const sum = layout.fragments.reduce((a, f) => a + f.duration, 0)
    expect(sum).toBeCloseTo(FIXTURE_SECONDS, 2)
    expect(layout.fragments.length).toBeGreaterThan(1)
  })

  test('조각은 연속이고 init은 ftyp+moov', () => {
    for (let i = 1; i < layout.fragments.length; i++) expect(layout.fragments[i]!.start).toBe(layout.fragments[i - 1]!.end)
    expect(String.fromCharCode(...layout.init.subarray(4, 8))).toBe('ftyp')
  })

  test('조각 MP4가 아니면 거부', () => {
    expect(() => parseFmp4(new Uint8Array([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65]))).toThrow(Fmp4Error)
  })
})

describe('planSegments', () => {
  const f = (start: number, duration: number) => ({ start, end: start + 1, duration })
  test('목표 길이까지 묶고, 짧은 꼬리는 앞에 붙인다', () => {
    const segs = planSegments([f(0, 2), f(1, 2), f(2, 2), f(3, 2), f(4, 0.5)], 4)
    expect(segs.map((s) => s.duration)).toEqual([4, 4.5])
  })
  test('불연속 조각 거부', () => {
    expect(() => planSegments([f(0, 1), f(5, 1)], 4)).toThrow(Fmp4Error)
  })
})

describe('writeHls', () => {
  test('init + 세그먼트를 이어 붙이면 원본의 ftyp·moov·moof·mdat과 바이트가 같다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'midify-fmp4-'))
    dirs.push(dir)
    const { playlist, duration } = await writeHls(buf, dir, 2)

    const parsed = parseTrackPlaylist(await readFile(join(dir, 'index.m3u8'), 'utf8'))
    expect(parsed).toEqual(playlist)
    expect(duration).toBeCloseTo(FIXTURE_SECONDS, 2)

    const layout = parseFmp4(buf)
    const expected = Buffer.concat([layout.init, buf.subarray(layout.fragments[0]!.start, layout.fragments.at(-1)!.end)])
    const actual = Buffer.concat([
      await readFile(join(dir, 'init.mp4')),
      ...(await Promise.all(playlist.segments.map((s) => readFile(join(dir, s.uri))))),
    ])
    expect(actual.equals(expected)).toBe(true)
  })
})

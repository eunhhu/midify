/**
 * 올린 음원 다루기 (ffprobe·ffmpeg). 인제스트(받은 곡)는 외부 CLI를 쓰지 않지만, 올린 파일은 형식이 제각각이라 ffmpeg로
 * 받은 곡과 똑같은 모양(AAC-LC 44.1kHz 스테레오, 조각난 MP4)으로 바꾼다 → 큐 스트림에 그대로 이어 붙는다 (hls/fmp4.ts).
 *
 * 안전: 파일 이름은 서버가 정한다(내용으로 형식을 고르므로 확장자를 믿지 않는다). 형식은 아래 목록만 받고,
 * 파일 말고 다른 곳(http·hls 등)은 읽지 못하게 막는다 (-protocol_whitelist file).
 */
import { existsSync } from 'node:fs'

/** launchd·systemd로 띄우면 PATH가 짧다 → 흔한 자리를 직접 본다. FFMPEG_DIR로 바꿀 수 있다 */
function find(name: string): string | null {
  const dir = Bun.env.FFMPEG_DIR
  if (dir) return existsSync(`${dir}/${name}`) ? `${dir}/${name}` : null
  return Bun.which(name) ?? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map((d) => `${d}/${name}`).find((p) => existsSync(p)) ?? null
}

let bins: { ffmpeg: string; ffprobe: string } | null | undefined
/** 둘 다 있어야 올리기를 켠다 (없으면 올리기 버튼을 숨긴다) */
export function ffmpegBins() {
  if (bins === undefined) {
    const ffmpeg = find('ffmpeg')
    const ffprobe = find('ffprobe')
    bins = ffmpeg && ffprobe ? { ffmpeg, ffprobe } : null
  }
  return bins
}

/** ffprobe format_name (쉼표로 여럿) 중 하나라도 이 목록이면 받는다. 재생목록·이어 붙이기·이미지 형식 등은 거른다 */
const FORMATS = new Set(['mp3', 'flac', 'wav', 'w64', 'aiff', 'ogg', 'mov', 'mp4', 'm4a', 'aac', 'matroska', 'webm', 'caf', 'asf'])

export interface Probe {
  format: string
  durationSec: number
  title: string | null
  artist: string | null
  album: string | null
  genre: string | null
  /** 앨범 아트로 박힌 그림 스트림 번호 (없으면 null) */
  coverStream: number | null
  codec: string
}

export class BadMediaError extends Error {}

async function run(cmd: string[], timeoutMs: number): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
  const timer = setTimeout(() => p.kill(), timeoutMs)
  try {
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    return { code, out, err }
  } finally {
    clearTimeout(timer)
  }
}

const tag = (tags: Record<string, string> | undefined, key: string) => {
  if (!tags) return null
  for (const [k, v] of Object.entries(tags)) if (k.toLowerCase() === key && v.trim()) return v.trim().slice(0, 200)
  return null
}

export async function probe(file: string): Promise<Probe> {
  const b = ffmpegBins()
  if (!b) throw new Error('ffmpeg 없음')
  const r = await run([b.ffprobe, '-v', 'error', '-protocol_whitelist', 'file', '-print_format', 'json', '-show_format', '-show_streams', file], 30_000)
  if (r.code !== 0) throw new BadMediaError('음원 파일을 읽지 못했어요')
  let j: {
    format?: { format_name?: string; duration?: string; tags?: Record<string, string> }
    streams?: { index: number; codec_type?: string; codec_name?: string; disposition?: { attached_pic?: number }; tags?: Record<string, string> }[]
  }
  try {
    j = JSON.parse(r.out)
  } catch {
    throw new BadMediaError('음원 파일을 읽지 못했어요')
  }
  const format = j.format?.format_name ?? ''
  if (!format.split(',').some((f) => FORMATS.has(f))) throw new BadMediaError('지원하지 않는 형식이에요')
  const audio = j.streams?.find((s) => s.codec_type === 'audio')
  if (!audio) throw new BadMediaError('소리가 없는 파일이에요')
  const durationSec = Number(j.format?.duration)
  if (!Number.isFinite(durationSec) || durationSec < 1) throw new BadMediaError('너무 짧거나 길이를 알 수 없는 파일이에요')
  const cover = j.streams?.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1)
  // 태그는 형식마다 자리가 다르다 (mp3·m4a는 format, ogg·flac은 스트림에 있기도)
  const tags = { ...audio.tags, ...j.format?.tags }
  return {
    format,
    durationSec,
    title: tag(tags, 'title'),
    artist: tag(tags, 'artist') ?? tag(tags, 'album_artist'),
    album: tag(tags, 'album'),
    genre: tag(tags, 'genre'),
    coverStream: cover?.index ?? null,
    codec: audio.codec_name ?? 'unknown',
  }
}

/** 받은 곡과 같은 모양으로: AAC-LC 192k, 44.1kHz, 스테레오, 2초 조각 MP4 (writeHls가 6초 남짓으로 묶는다) */
export async function transcode(src: string, out: string) {
  const b = ffmpegBins()!
  const r = await run(
    [b.ffmpeg, '-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file', '-i', src, '-map', '0:a:0', '-vn', '-sn', '-dn', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2',
      '-movflags', '+empty_moov+default_base_moof', '-frag_duration', '2000000', '-f', 'mp4', out],
    10 * 60_000,
  )
  if (r.code !== 0) throw new BadMediaError(`변환하지 못했어요: ${r.err.trim().split('\n').pop()?.slice(0, 200) ?? ''}`)
}

/**
 * 음량 평준화 값: 받은 곡과 같은 기준(-14 LUFS 대비 dB, schema.ts assets.loudnessDb).
 * 받은 곡 셋을 재 보니 YouTube 값 ≈ 통합 라우드니스 + 14 (0.1dB 안). 못 재면 null (평준화 없이 재생)
 */
export async function measureLoudness(src: string): Promise<number | null> {
  const b = ffmpegBins()!
  const r = await run([b.ffmpeg, '-hide_banner', '-nostats', '-nostdin', '-protocol_whitelist', 'file', '-i', src, '-map', '0:a:0', '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], 5 * 60_000)
  const m = r.err.match(/"input_i"\s*:\s*"(-?[0-9.]+|-inf)"/)
  if (!m || m[1] === '-inf') return null
  const v = Number(m[1]) + 14
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : null
}

/** 박힌 앨범 아트 → 600px 안쪽 JPEG. 없거나 못 꺼내면 false */
export async function extractCover(src: string, stream: number, out: string): Promise<boolean> {
  const b = ffmpegBins()!
  const r = await run(
    [b.ffmpeg, '-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file', '-i', src, '-map', `0:${stream}`, '-frames:v', '1', '-vf', "scale='min(600,iw)':-2", '-q:v', '3', '-f', 'image2', out],
    60_000,
  )
  return r.code === 0 && existsSync(out)
}

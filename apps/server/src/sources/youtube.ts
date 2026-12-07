/**
 * YouTube 검색·오디오 다운로드 (youtubei.js, 키·CLI 없음).
 *
 * - 검색: 일반 YouTube 검색. (로그아웃 상태의 YouTube Music은 곡 재생/검색을 Premium 안내로 막는다)
 * - 다운로드: itag 140 (AAC-LC 128k, 44.1kHz stereo, DASH fMP4). 재인코딩 없이 그대로 HLS로 자른다.
 *   클라이언트별로 막히는 시기가 달라서 순서대로 시도한다. YT_CLIENTS로 바꿀 수 있다. (아래 CLIENTS 참고)
 */
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import vm from 'node:vm'
import { Innertube, Log, Platform, UniversalCache, YTNodes, type Types } from 'youtubei.js'
import { env } from '../env.ts'
import { channelArtist, thumbnailOf, VIDEO_ID, type VideoResult } from './youtube-song.ts'

// YouTube 응답 형식이 라이브러리보다 앞서 바뀌면 파서 경고가 로그를 뒤덮는다. 에러만 남긴다.
Log.setLevel(Log.Level.ERROR)

/**
 * 서명/nsig 해독용 JS 실행기. YouTube 플레이어 스크립트 조각을 실행한다.
 * node:vm은 보안 경계가 아니지만 전역과 분리하고 시간 제한을 건다.
 */
Platform.shim.eval = (data: Types.BuildScriptResult, args: Record<string, Types.VMPrimative>) => {
  const call = `process(${JSON.stringify(args.n ?? '')}, ${JSON.stringify(args.sp ?? '')}, ${JSON.stringify(args.sig ?? '')})`
  return vm.runInNewContext(`${data.output}\n;${call}`, {}, { timeout: 5000 })
}

export { VIDEO_ID }
export const AUDIO_ITAG = 140

type Client = NonNullable<Types.InnerTubeClient>
// 2026-12 확인: ANDROID_VR·IOS는 PO 토큰 없이 처음 ~1MB 이후 403. 지금 전체 다운로드가 되는 건 VISIONOS뿐이다.
// 이게 막히면 PO 토큰 생성(bgutils-js 등, 키 없음)을 붙여야 한다.
const CLIENTS = (Bun.env.YT_CLIENTS?.split(',').map((s) => s.trim()) ?? ['VISIONOS', 'ANDROID_VR', 'IOS']) as Client[]

let session: Promise<Innertube> | null = null
export const yt = () =>
  (session ??= Innertube.create({
    lang: 'ko',
    location: 'KR',
    retrieve_player: true,
    cache: new UniversalCache(true, join(env.mediaDir, 'cache', 'youtubei')),
  }))

const clock = (s: string | undefined) => {
  if (!s || !/^\d+(:\d{2}){1,2}$/.test(s)) return null
  return s.split(':').reduce((acc, p) => acc * 60 + Number(p), 0)
}

/**
 * 새 레이아웃(LockupView, view-model 기반) → 후보. 같은 검색이라도 세션에 따라
 * 예전 Video 노드 대신 이걸로 온다(2026-12). 필드가 자주 바뀌어 방어적으로 읽는다.
 */
function fromLockup(node: YTNodes.LockupView): VideoResult | null {
  if (node.content_type !== 'VIDEO' || !node.content_id || !VIDEO_ID.test(node.content_id)) return null
  // biome-ignore lint: 라이브러리 타입보다 응답이 앞서 바뀌는 부분이라 any로 읽는다
  const meta = node.metadata as any
  const title: string | undefined = meta?.title?.toString?.() ?? meta?.title?.text
  if (!title) return null
  const part = meta?.metadata?.metadata_rows?.[0]?.metadata_parts?.[0]
  const channel: string = part?.text?.toString?.() ?? part?.avatar_stack?.text?.toString?.() ?? ''
  const image = JSON.stringify(node.content_image ?? {})
  const badges = image.match(/"text":"(\d+(?::\d{2}){1,2})"/)
  return {
    videoId: node.content_id,
    title,
    artists: channel ? [channelArtist(channel)] : [],
    channel,
    durationSec: clock(badges?.[1]),
    thumbnail: thumbnailOf(node.content_id, image.match(/"url":"(https:\/\/i\d?\.ytimg\.com\/[^"]+)"/)?.[1]),
  }
}

export async function searchVideos(query: string): Promise<VideoResult[]> {
  // type:'video' 필터를 걸면 결과가 비는 경우가 있어(2026-12) 필터 없이 검색한다
  const res = await (await yt()).search(query)
  const out: VideoResult[] = []
  for (const node of res.results ?? []) {
    if (node.is(YTNodes.Video)) {
      const channel = node.author?.name ?? ''
      out.push({
        videoId: node.video_id,
        title: node.title.toString(),
        artists: channel ? [channelArtist(channel)] : [],
        channel,
        durationSec: node.duration?.seconds ?? null,
        thumbnail: thumbnailOf(node.video_id, node.thumbnails?.[0]?.url),
        // 노래방 업체 음원은 제목이 'Supernova (By aespa)'뿐이고 설명란에만 'ZZang KARAOKE'가 있다 (match/score.ts)
        snippet: node.description.slice(0, 300) || null,
      })
    } else if (node.is(YTNodes.LockupView)) {
      const c = fromLockup(node)
      if (c) out.push(c)
    }
  }
  return out
}

export interface Downloaded {
  client: Client
  bytes: number
  mime: string
  title: string | null
  author: string | null
  /** 음량 평준화용 라우드니스 (dB, -14 LUFS 기준 상대값). 응답에 없으면 null */
  loudnessDb: number | null
}

type BasicInfo = Awaited<ReturnType<Innertube['getBasicInfo']>>
type Format = ReturnType<BasicInfo['chooseFormat']>

/**
 * YouTube가 음원에 매긴 라우드니스 (dB, -14 LUFS 기준: +7.7이면 기준보다 7.7dB 큼).
 * 형식별 값이 정확하다 (2026-12: VISIONOS는 player_config엔 없고 형식에만 있다). 없으면 절대값(LKFS)에서 계산
 */
export function loudnessOf(info: BasicInfo, format: Format | undefined): number | null {
  const v = format?.loudness_db ?? info.player_config?.audio_config?.loudness_db
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v * 100) / 100
  const lkfs = format?.track_absolute_loudness_lkfs ?? info.player_config?.audio_config?.perceptual_loudness_db
  return typeof lkfs === 'number' && Number.isFinite(lkfs) ? Math.round((lkfs + 14) * 100) / 100 : null
}

/** 이미 받아 둔 곡의 라우드니스만 (음원은 안 받는다): 예전에 받은 곡 채우기용 (ingest/loudness.ts) */
export async function fetchLoudness(videoId: string): Promise<number | null> {
  if (!VIDEO_ID.test(videoId)) throw new Error(`invalid video id: ${videoId}`)
  const client = await yt()
  let last: unknown = null
  for (const c of CLIENTS) {
    try {
      const info = await client.getBasicInfo(videoId, { client: c })
      const format = info.streaming_data?.adaptive_formats.find((f) => f.itag === AUDIO_ITAG)
      return loudnessOf(info, format)
    } catch (e) {
      last = e
    }
  }
  throw last instanceof Error ? last : new Error('all clients failed')
}

const CHUNK = 4 * 1024 * 1024

/** googlevideo는 큰 단일 요청을 스로틀하므로 4MB씩 Range로 받는다. */
async function fetchRanges(url: string, size: number, outFile: string) {
  const sink = Writable.toWeb(createWriteStream(outFile))
  const writer = sink.getWriter()
  try {
    let got = 0
    for (let start = 0; start < size; start += CHUNK) {
      const end = Math.min(start + CHUNK, size) - 1
      const res = await fetch(url, { headers: { range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(60_000) })
      if (res.status !== 206 && !(res.status === 200 && start === 0 && end === size - 1)) {
        throw new Error(`googlevideo ${res.status} at ${start}`)
      }
      const buf = new Uint8Array(await res.arrayBuffer())
      if (buf.length !== end - start + 1) throw new Error(`short read at ${start}: ${buf.length}`)
      await writer.write(buf)
      got += buf.length
    }
    if (got !== size) throw new Error(`size mismatch ${got}/${size}`)
  } finally {
    await writer.close()
  }
}

export async function downloadAudio(videoId: string, outFile: string): Promise<Downloaded> {
  if (!VIDEO_ID.test(videoId)) throw new Error(`invalid video id: ${videoId}`)
  const client = await yt()
  const errors: string[] = []
  for (const c of CLIENTS) {
    try {
      const info = await client.getBasicInfo(videoId, { client: c })
      const format = info.chooseFormat({ type: 'audio', itag: AUDIO_ITAG })
      if (!format.mime_type.startsWith('audio/mp4')) throw new Error(`unexpected mime ${format.mime_type}`)
      if (!format.content_length) throw new Error('no content_length')
      const url = format.url ?? (await format.decipher(client.session.player))
      await fetchRanges(url, format.content_length, outFile)
      if (errors.length) console.warn(`[youtube] ${videoId}: fell back to ${c} — ${errors.join(' | ')}`)
      return {
        client: c,
        bytes: format.content_length,
        mime: format.mime_type,
        title: info.basic_info.title ?? null,
        author: info.basic_info.author ?? null,
        loudnessDb: loudnessOf(info, format),
      }
    } catch (e) {
      errors.push(`${c}: ${e instanceof Error ? e.message : e}`)
    }
  }
  throw new Error(`all clients failed — ${errors.join(' | ')}`)
}

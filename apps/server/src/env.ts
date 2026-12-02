import { resolve } from 'node:path'

export const env = {
  host: Bun.env.HOST ?? '127.0.0.1',
  port: Number(Bun.env.PORT ?? 3000),
  dev: Bun.env.NODE_ENV !== 'production',
  databaseUrl: Bun.env.DATABASE_URL ?? 'postgres://midify:midify@localhost:5432/midify',

  /** HLS 결과물·캐시 저장 위치. 기본값은 저장소 루트의 data/media */
  mediaDir: resolve(Bun.env.MEDIA_DIR ?? resolve(import.meta.dir, '../../../data/media')),
  /** 로그인 화면에서 받는 배포 파일 (맥 앱 zip). deploy/mac.sh가 여기에 올린다. 기본은 data/downloads */
  get downloadsDir() {
    return resolve(Bun.env.DOWNLOADS_DIR ?? resolve(this.mediaDir, '../downloads'))
  },
  ingestConcurrency: Number(Bun.env.INGEST_CONCURRENCY ?? 2),
  /** 디스크 캐시 상한. 넘으면 오래 안 들은 곡부터 지움 (0 = 무제한). 128kbps라 1GB ≈ 1,000곡 */
  mediaMaxBytes: Number(Bun.env.MEDIA_MAX_GB ?? 20) * 1e9,

  /** iTunes 검색·카탈로그 스토어 (KR 스토어는 음원 검색 결과가 없음) */
  itunesCountry: Bun.env.ITUNES_COUNTRY ?? 'US',
  /** 표시명 현지화용 스토어: 같은 id를 여기서 lookup해서 한글 표기를 쓴다 */
  itunesLocaleCountry: Bun.env.ITUNES_LOCALE_COUNTRY ?? 'KR',
  /** iTunes Search API 분당 요청 상한 (공식 안내 약 20회) */
  itunesPerMinute: Number(Bun.env.ITUNES_PER_MINUTE ?? 20),
}

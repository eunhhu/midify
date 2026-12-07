import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
const intArray = (name: string) =>
  integer(name)
    .array()
    .notNull()
    .default(sql`'{}'::integer[]`)

export type RepeatMode = 'off' | 'all' | 'one'
export interface UserSettings {
  /** 큐 끝에 다다르면 추천곡을 자동으로 이어 붙임 (끄면 '큐(플레이리스트)만 재생') */
  autoplay: boolean
  /** 홈/트렌딩 국가 차트 기본값 (Apple 차트 국가 코드) */
  chartCountry: string
  /** 반복: 큐 전체 / 한 곡. 재생은 클라이언트가 하고, 서버는 반복 중엔 자동 재생을 붙이지 않는다 */
  repeat: RepeatMode
  /** 검색에 YouTube 영상도 곡으로 섞어 보여 준다 (iTunes 카탈로그에 없는 곡용). 기본 꺼짐 */
  youtube: boolean
}
export const DEFAULT_SETTINGS: UserSettings = { autoplay: true, chartCountry: 'kr', repeat: 'off', youtube: false }

/** 사용자. identity = 로그인 아이디 (관리자가 발급) 또는 개발용 쿠키 이름 */
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  /** 로그인 아이디 (관리자가 발급). 개발 모드의 쿠키 사용자도 여기에 */
  identity: text('identity').notNull().unique(),
  name: text('name').notNull(),
  settings: jsonb('settings').$type<UserSettings>().notNull().default(DEFAULT_SETTINGS),
  /** Bun.password(argon2id) 해시. 없으면 로그인할 수 없다 (관리자가 비밀번호를 발급해야 함) */
  passwordHash: text('password_hash'),
  isAdmin: boolean('is_admin').notNull().default(false),
  createdAt: createdAt(),
})

/** 로그인 세션. 토큰 원문은 클라이언트만 갖고, 여기엔 SHA-256만 둔다 */
export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 어떤 기기인지 (관리자 화면 표시용) */
    client: text('client'),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
)

/**
 * 로그인 링크: 관리자가 계정을 발급·재발급할 때 같이 만든다. 누르면 바로 로그인되고, 한 번 쓰면 지운다.
 * 토큰 원문은 링크(# 뒤)에만 있고 여기엔 SHA-256만. 사람마다 하나 (새로 만들면 예전 건 지운다)
 */
export const loginLinks = pgTable(
  'login_links',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('login_links_user_idx').on(t.userId)],
)

/**
 * 곡의 메타데이터 출처.
 * - itunes: iTunes 카탈로그(정본). 음원은 YouTube에서 맞는 영상을 찾아 받는다 (match/)
 * - youtube: YouTube 검색 결과 영상을 그대로 곡으로 (설정 '유튜브 소스 사용'). 매칭 없이 그 영상을 받는다
 */
export const trackSource = pgEnum('track_source', ['itunes', 'youtube'])
export type TrackSource = (typeof trackSource.enumValues)[number]

/** 곡 메타데이터. iTunes 곡은 itunesId, YouTube 곡은 videoId가 정체 */
export const tracks = pgTable(
  'tracks',
  {
    id: serial('id').primaryKey(),
    source: trackSource('source').notNull().default('itunes'),
    /** iTunes 곡만 (YouTube 곡은 null) */
    itunesId: bigint('itunes_id', { mode: 'number' }).unique(),
    /** YouTube 곡만: 이 영상이 곧 음원 (iTunes 곡의 음원 영상은 sources에) */
    videoId: text('video_id').unique(),
    artistId: bigint('artist_id', { mode: 'number' }),
    title: text('title').notNull(),
    artist: text('artist').notNull(),
    album: text('album'),
    genre: text('genre'),
    durationMs: integer('duration_ms'),
    artworkUrl: text('artwork_url'),
    releaseDate: text('release_date'),
    /** 카탈로그 스토어(US) 표기. 한글 ↔ 영문 매칭·가사 검색용 */
    altTitle: text('alt_title'),
    altArtist: text('alt_artist'),
    createdAt: createdAt(),
  },
  () => [
    // 출처마다 정체가 되는 칸이 있어야 한다
    check('tracks_source_key', sql`(source = 'itunes' and itunes_id is not null) or (source = 'youtube' and video_id is not null)`),
  ],
)

/** 트랙 → YouTube 영상 매핑 */
export const sources = pgTable('sources', {
  trackId: integer('track_id')
    .primaryKey()
    .references(() => tracks.id, { onDelete: 'cascade' }),
  videoId: text('video_id').notNull(),
  title: text('title').notNull(),
  artists: text('artists').notNull(),
  durationSec: integer('duration_sec'),
  /** 올린 채널 이름 그대로 ("BIBI - Topic"). 매칭 방식이 바뀌었을 때 지금 영상을 새 방식으로 다시 채점하는 데 쓴다 */
  channel: text('channel'),
  /** 0~100. 수동 지정이면 100 */
  score: real('score').notNull(),
  manual: boolean('manual').notNull().default(false),
  /** 이 매칭을 고른 매칭 방식 (match/index.ts MATCHER_VERSION). 낮으면 서버가 천천히 다시 맞춘다 (match/refresh.ts) */
  matcherVersion: integer('matcher_version').notNull().default(1),
  matchedAt: createdAt(),
})

export const assetStatus = pgEnum('asset_status', ['pending', 'matching', 'downloading', 'processing', 'ready', 'failed'])

/** 인제스트 결과 = 서버 디스크 캐시 (MEDIA_DIR/tracks/{trackId}/). 모든 사용자가 공유 */
export const assets = pgTable(
  'assets',
  {
    trackId: integer('track_id')
      .primaryKey()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    status: assetStatus('status').notNull().default('pending'),
    /** 재인제스트마다 +1. 세그먼트 URL에 붙여 immutable 캐시를 안전하게 깬다 */
    rev: integer('rev').notNull().default(0),
    sourceCodec: text('source_codec'),
    durationSec: real('duration_sec'),
    sizeBytes: integer('size_bytes'),
    /**
     * 음량 평준화용: YouTube가 이 음원에 매긴 라우드니스(dB, -14 LUFS 기준. +7이면 기준보다 7dB 큼).
     * 받을 때 같이 저장하고, 예전에 받은 곡은 서버가 천천히 채운다 (ingest/loudness.ts). null = 아직 모름
     */
    loudnessDb: real('loudness_db'),
    /** 마지막 재생/요청 시각: 디스크 캐시 LRU 정리 기준 */
    lastAccessAt: timestamp('last_access_at', { withTimezone: true }).defaultNow().notNull(),
    error: text('error'),
    updatedAt: updatedAt(),
  },
  (t) => [index('assets_lru_idx').on(t.status, t.lastAccessAt)],
)

export const jobStatus = pgEnum('job_status', ['queued', 'running', 'done', 'failed'])

/** Postgres 기반 작업 큐 (FOR UPDATE SKIP LOCKED) */
export const jobs = pgTable(
  'jobs',
  {
    id: serial('id').primaryKey(),
    trackId: integer('track_id')
      .notNull()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    status: jobStatus('status').notNull().default('queued'),
    /** 낮을수록 먼저. 지금 재생할 곡 0, 바로 다음 곡들 10, 나머지 100 */
    priority: integer('priority').notNull().default(100),
    attempts: integer('attempts').notNull().default(0),
    runAfter: timestamp('run_after', { withTimezone: true }).defaultNow().notNull(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: createdAt(),
  },
  (t) => [
    index('jobs_pick_idx').on(t.status, t.priority, t.id),
    // 트랙당 진행 중인 작업은 하나만
    uniqueIndex('jobs_active_track_idx').on(t.trackId).where(sql`status in ('queued', 'running')`),
  ],
)

/** 사용자별 재생 큐 + 이어 듣기 커서 */
export const queues = pgTable('queues', {
  id: text('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  version: integer('version').notNull().default(1),
  trackIds: intArray('track_ids'),
  /** 셔플 중일 때 원래 순서 (셔플을 끄면 이 순서로 돌아간다). null = 셔플 꺼짐 */
  baseTrackIds: integer('base_track_ids').array(),
  cursorIndex: integer('cursor_index').notNull().default(0),
  cursorSec: real('cursor_sec').notNull().default(0),
  updatedAt: updatedAt(),
})

export const playlists = pgTable(
  'playlists',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    trackIds: intArray('track_ids'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('playlists_user_idx').on(t.userId, t.updatedAt)],
)

export const likes = pgTable(
  'likes',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    trackId: integer('track_id')
      .notNull()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.trackId] }), index('likes_user_idx').on(t.userId, t.createdAt)],
)

/** 재생 기록: 최근 재생, 트렌딩(기간별), 추천(다음 곡 전이·함께 들은 곡)의 원천 */
export const plays = pgTable(
  'plays',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    trackId: integer('track_id')
      .notNull()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    /** 바로 앞에 들은 곡: "이 곡 다음에 뭘 들었나" 추천용 */
    prevTrackId: integer('prev_track_id').references(() => tracks.id, { onDelete: 'set null' }),
    listenedSec: real('listened_sec').notNull(),
    completed: boolean('completed').notNull().default(false),
    playedAt: timestamp('played_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('plays_time_idx').on(t.playedAt),
    index('plays_user_time_idx').on(t.userId, t.playedAt),
    index('plays_track_idx').on(t.trackId, t.playedAt),
    index('plays_prev_idx').on(t.prevTrackId),
  ],
)

/** LRCLIB 가사 캐시 (없음도 캐시해서 재조회 안 함) */
export const lyrics = pgTable('lyrics', {
  trackId: integer('track_id')
    .primaryKey()
    .references(() => tracks.id, { onDelete: 'cascade' }),
  found: boolean('found').notNull(),
  synced: text('synced'),
  plain: text('plain'),
  instrumental: boolean('instrumental').notNull().default(false),
  fetchedAt: createdAt(),
})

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
/** upload: 회원이 직접 올린 음원 (library/uploads.ts). 서버에만 있고 다시 받을 곳이 없다 → 캐시 정리·재인제스트 대상이 아니다 */
export const trackSource = pgEnum('track_source', ['itunes', 'youtube', 'upload'])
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
    /**
     * 올린 곡만: 올린 사람. 외래 키를 걸지 않는다 — 계정을 지워도 곡 행은 남겨야 한다(큐·재생 기록이 trackId 배열로
     * 가리킨다). 계정을 지울 때 그 사람이 올린 곡은 지운 곡으로 돌린다 (library/uploads.ts deleteUploadsOf)
     */
    uploaderId: integer('uploader_id'),
    /** 올린 곡만: 모두에게 공개(검색·홈에 나옴). 아니면 올린 사람과, 올린 사람이 공유 중인 플레이리스트로만 */
    isPublic: boolean('is_public'),
    /** 올린 곡만: 지운 때. 행은 남기고(위 이유) 음원·좋아요·플레이리스트에서 뺀다 */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    // 출처마다 정체가 되는 칸이 있어야 한다. 새 enum 값은 같은 트랜잭션에서 enum으로 비교할 수 없어 글자로 비교한다
    check(
      'tracks_source_key',
      sql`(source = 'itunes' and itunes_id is not null) or (source = 'youtube' and video_id is not null) or (source::text = 'upload' and uploader_id is not null)`,
    ),
    index('tracks_uploader_idx').on(t.uploaderId).where(sql`uploader_id is not null`),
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
    /** 공유 링크의 열쇠 (/s/토큰). 있으면 링크를 가진 회원 누구나 보고 듣고 팔로우할 수 있다. 공유를 끊으면 null */
    shareToken: text('share_token').unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('playlists_user_idx').on(t.userId, t.updatedAt)],
)

/** 공유받은 플레이리스트를 내 보관함에 (만든 사람이 곡을 바꾸면 같이 바뀐다). 공유를 끊거나 지우면 같이 사라진다 */
export const playlistFollows = pgTable(
  'playlist_follows',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    playlistId: integer('playlist_id')
      .notNull()
      .references(() => playlists.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.playlistId] }), index('playlist_follows_user_idx').on(t.userId, t.createdAt)],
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
    /**
     * 자동 재생이 붙인 곡을 들은 것 (autoplay_adds로 서버가 짐작한다: 클라이언트는 출처를 보내지 않는다).
     * 추천은 이런 전이를 덜 믿는다: 자동 재생이 잘못 붙인 곡을 그냥 들어도 '이어 들은 기록'이 쌓여 같은 실수를 되풀이했다 (2026-12)
     */
    viaAutoplay: boolean('via_autoplay').notNull().default(false),
  },
  (t) => [
    index('plays_time_idx').on(t.playedAt),
    index('plays_user_time_idx').on(t.userId, t.playedAt),
    index('plays_track_idx').on(t.trackId, t.playedAt),
    index('plays_prev_idx').on(t.prevTrackId),
  ],
)

/** 자동 재생이 붙인 곡: 다시 붙이지 않기 · 그 곡을 들은 재생을 표시하기 (plays.viaAutoplay) · 빨리 넘긴 게 거절인지 가리기. 30일 넘은 건 지운다 */
export const autoplayAdds = pgTable(
  'autoplay_adds',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    trackId: integer('track_id')
      .notNull()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('autoplay_adds_user_time_idx').on(t.userId, t.addedAt), index('autoplay_adds_user_track_idx').on(t.userId, t.trackId)],
)

/**
 * 30초도 안 듣고 넘긴 곡 (재생 기록엔 남지 않는다). auto = 자동 재생이 붙인 곡이었다 (그러면 거절: 며칠 추천하지 않는다.
 * 내가 넣은 곡을 넘긴 건 '지금은 아님': 자동 재생에서만 하루). 30일 넘은 건 지운다
 */
export const quickSkips = pgTable(
  'quick_skips',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    trackId: integer('track_id')
      .notNull()
      .references(() => tracks.id, { onDelete: 'cascade' }),
    auto: boolean('auto').notNull().default(false),
    skippedAt: timestamp('skipped_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('quick_skips_user_time_idx').on(t.userId, t.skippedAt)],
)

/**
 * iTunes 조회 결과 캐시 (추천 재료: 아티스트 곡 · 곡 검색). 메모리 캐시만으론 배포(재시작)마다 비어서, 한도(분당 20회) 안에서
 * 한가할 때 미리 받아 둔 것도 날아갔다. 곡(tracks)에 넣지 않는 건 tracks를 도는 작업(rematch 등)이 이 곡들까지 찾지 않게
 */
export const itunesCache = pgTable(
  'itunes_cache',
  {
    key: text('key').primaryKey(),
    value: jsonb('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('itunes_cache_expires_idx').on(t.expiresAt)],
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

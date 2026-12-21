import Foundation

// 서버 응답과 같은 모양 (apps/server/src). 모르는 키는 무시되고, 없는 선택 필드는 nil.

/// 곡 요약 (검색·홈·트렌딩·차트·플레이리스트·좋아요 공통). 화면마다 붙는 정보(rank, plays, reason…)는 선택 필드
struct Track: Decodable, Hashable, Sendable {
    /// DB에 아직 없으면 nil (검색·차트 결과)
    let trackId: Int?
    /// 곡 키: iTunes 곡은 iTunes id, YouTube 곡·올린 곡은 -trackId (음수). 큐·좋아요·플레이리스트에 이걸로 말한다 (서버 library/tracks.ts)
    let itunesId: Int
    /// 메타데이터 출처: "itunes" | "youtube" (설정 '유튜브 소스 사용'으로 검색에 섞인 곡) | "upload" (회원이 직접 올린 곡). 예전 서버는 없다 → nil = iTunes
    var source: String? = nil
    let title: String
    let artist: String
    let album: String?
    let durationMs: Int?
    let artworkUrl: String?
    let status: String?
    // 화면별 추가 정보
    let rank: Int?
    let plays: Int?
    let listeners: Int?
    let reason: String?
    let genre: String?
    /// 재생 기록: 마지막으로 들은 때 (ISO, '…T08:38:50.700Z'). plays는 그동안 들은 횟수
    var playedAt: String? = nil

    /// 회원이 직접 올린 곡 ('올린 곡' 뱃지)
    var isUpload: Bool { source == "upload" }
    /// YouTube에서 가져온 곡 (뱃지). 예전 서버는 source가 없어서 음수 키면 YouTube로 친다
    var isYoutube: Bool { source == "youtube" || (itunesId < 0 && !isUpload) }
    /// iTunes 카탈로그에 없는 곡 (YouTube · 올린 곡): 아티스트·앨범 화면이 없다
    var noCatalog: Bool { itunesId < 0 }
    var playedDate: Date? { playedAt.flatMap(parseISODate) }
}

/// GET /api/history: items는 곡 요약 + playedAt + plays. next가 있으면 그대로 before로 넘겨 다음 쪽
struct HistoryPage: Decodable, Equatable, Sendable {
    let items: [Track]
    let next: String?
}

/// 서버 toISOString() ('2026-12-07T08:38:50.700Z'). 소수 초가 없는 것도 받는다
func parseISODate(_ s: String) -> Date? {
    (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s)) ?? (try? Date.ISO8601FormatStyle().parse(s))
}

/// 서버 `QueueState` (apps/server/src/queue/service.ts).
/// 디스크에도 적는다 (오프라인으로 켜면 마지막 큐에서 이어 듣기: Core/Offline.swift)
struct QueueState: Codable, Equatable, Sendable {
    let id: String
    let version: Int
    let items: [QueueItem]
    /// 스트림에 들어간 곡들 (index = 큐 인덱스). 스트림 = 커서 곡을 포함하는, 연속으로 준비된 구간
    let timeline: [TimelineEntry]
    /// 스트림이 큐의 몇 번째 곡부터인지
    let streamStart: Int
    let playableCount: Int
    let totalDuration: Double
    let playlistUrl: String?
    /// 이어 듣기: 마지막으로 듣던 곡/위치 (웹·다른 기기와 공유)
    let cursorIndex: Int
    let cursorSec: Double
    /// 셔플 중 (끄면 원래 순서로). 예전 서버는 이 필드가 없다 → nil = 꺼짐
    let shuffle: Bool?

    var isShuffled: Bool { shuffle == true }
    var hasPending: Bool { items.contains { $0.status != "ready" && $0.status != "failed" } }

    /// 큐 인덱스 → 스트림(timeline) 안 위치. nil이면 이 스트림에 없음 (아직 준비 안 됐거나 구간 밖)
    func streamPos(_ queueIndex: Int) -> Int? { timeline.firstIndex { $0.index == queueIndex } }

    /// 큐에서 이 곡의 위치 (같은 곡이 여러 번이면 hint 우선)
    func queueIndexOf(trackId: Int, hint: Int) -> Int? {
        if items[safe: hint]?.trackId == trackId { return hint }
        return items.firstIndex { $0.trackId == trackId }
    }
}

struct QueueItem: Codable, Equatable, Identifiable, Sendable {
    let index: Int
    let trackId: Int
    /// 곡 키 (Track.itunesId 참고: YouTube 곡은 음수)
    let itunesId: Int
    var source: String? = nil
    let title: String
    let artist: String
    let album: String?
    let artworkUrl: String?
    let durationMs: Int?
    let status: String
    let error: String?
    /// 음원 버전 (서버가 다시 받을 때마다 +1). 곡 앞뒤 무음 길이를 이 버전마다 기억한다 (Core/Silence.swift)
    var rev: Int? = nil
    /// 음량 평준화: YouTube 라우드니스 (dB, -14 LUFS 기준. +7이면 기준보다 7dB 큼). nil = 모름 (Core/Sound.swift)
    var loudnessDb: Double? = nil

    var id: Int { index }
    var isUpload: Bool { source == "upload" }
    var isYoutube: Bool { source == "youtube" || (itunesId < 0 && !isUpload) }
    /// 아티스트·앨범 화면이 없는 곡 (Track.noCatalog)
    var noCatalog: Bool { itunesId < 0 }

    var track: Track {
        Track(trackId: trackId, itunesId: itunesId, source: source, title: title, artist: artist, album: album, durationMs: durationMs,
              artworkUrl: artworkUrl, status: status, rank: nil, plays: nil, listeners: nil, reason: nil, genre: nil)
    }
}

struct TimelineEntry: Codable, Equatable, Sendable {
    let index: Int
    let trackId: Int
    let start: Double
    let duration: Double
}

// MARK: - 기기 큐 (오프라인 듣기)

/// 이 기기에 저장한 곡만으로 만든 큐. 서버 큐와 같은 모양이라 엔진·큐 화면·자동 점검이 그대로 쓴다.
/// - version이 음수 (서버 큐는 0 이상): 커서·자동 재생을 서버에 보내지 않는다
/// - timeline은 지금 곡 한 칸 (스트림 = 이 기기의 m4a 파일 하나). 다른 곡으로 가면 엔진이 그 곡의 칸으로 다시 연다 (windowed)
extension QueueState {
    var isLocal: Bool { version < 0 }

    static func local(_ items: [QueueItem], version: Int, at cursor: Int, sec: Double = 0, shuffle: Bool = false) -> QueueState {
        let list = items.enumerated().map { $0.element.at($0.offset) }
        let total = list.reduce(0.0) { $0 + $1.seconds }
        let base = QueueState(id: "local", version: version, items: list, timeline: [], streamStart: 0, playableCount: list.count,
                              totalDuration: total, playlistUrl: nil, cursorIndex: 0, cursorSec: 0, shuffle: shuffle)
        return base.windowed(on: min(max(cursor, 0), max(list.count - 1, 0)), sec: sec)
    }

    /// qi 곡 한 칸짜리 스트림으로 (같은 큐, 같은 버전). 주소는 칸마다 달라서 엔진이 '스트림이 바뀌었다'고 안다
    func windowed(on qi: Int, sec: Double = 0) -> QueueState {
        guard let it = items[safe: qi] else { return self }
        return QueueState(id: id, version: version, items: items,
                          timeline: [TimelineEntry(index: qi, trackId: it.trackId, start: 0, duration: it.seconds)],
                          streamStart: qi, playableCount: playableCount, totalDuration: totalDuration,
                          playlistUrl: "local:\(version):\(qi)", cursorIndex: qi, cursorSec: sec, shuffle: shuffle)
    }

    /// 서버 큐의 qi 곡 한 칸 (소리 처리를 하려고 곡 파일로 틀 때: AVPlayer는 HLS엔 탭을 못 끼운다).
    /// 주소 = 그 곡의 m4a (서버가 바이트 범위로 내준다). 길이는 서버 스트림의 실제 길이가 있으면 그걸로
    func trackWindow(on qi: Int) -> QueueState {
        guard let it = items[safe: qi] else { return self }
        let dur = timeline.first { $0.index == qi }?.duration ?? it.seconds
        return QueueState(id: id, version: version, items: items,
                          timeline: [TimelineEntry(index: qi, trackId: it.trackId, start: 0, duration: dur)],
                          streamStart: qi, playableCount: playableCount, totalDuration: totalDuration,
                          playlistUrl: "/api/offline/tracks/\(it.trackId)/file?r=\(it.rev ?? 0)", cursorIndex: qi, cursorSec: 0, shuffle: shuffle)
    }

    /// 곡 파일 한 칸 (서버 곡을 곡 파일로 듣는 중)
    var isTrackWindow: Bool { !isLocal && playlistUrl?.hasPrefix("/api/offline/tracks/") == true }

    /// 이어 듣기 자리만 바꾼 사본 (디스크에 적는 마지막 큐)
    func with(cursor: Int, sec: Double) -> QueueState {
        QueueState(id: id, version: version, items: items, timeline: timeline, streamStart: streamStart, playableCount: playableCount,
                   totalDuration: totalDuration, playlistUrl: playlistUrl, cursorIndex: cursor, cursorSec: sec, shuffle: shuffle)
    }
}

extension QueueItem {
    /// 곡 길이(초). 기기 큐는 저장할 때 파일에서 잰 길이를 durationMs에 넣어 둔다
    var seconds: Double { Double(durationMs ?? 0) / 1000 }

    /// 다른 자리의 같은 곡
    func at(_ i: Int) -> QueueItem {
        QueueItem(index: i, trackId: trackId, itunesId: itunesId, source: source, title: title, artist: artist, album: album,
                  artworkUrl: artworkUrl, durationMs: durationMs, status: status, error: error, rev: rev, loudnessDb: loudnessDb)
    }
}

/// 다 들은(또는 넘긴) 곡 한 번의 기록 → POST /api/plays
struct PlayReport: Sendable {
    let trackId: Int
    let listenedSec: Double
    let completed: Bool
}

/// 반복: 끔 / 큐 전체 / 한 곡 (사용자 설정, 기기 간 공유. 실행은 엔진이, 셔플은 서버가 큐 순서로)
enum RepeatMode: String, Codable, Sendable {
    case off, all, one

    /// 버튼을 누르면: 끔 → 전체 → 한 곡 → 끔
    var next: RepeatMode { self == .off ? .all : self == .all ? .one : .off }
    var label: String {
        switch self {
        case .off: String(localized: "반복")
        case .all: String(localized: "전체 반복")
        case .one: String(localized: "한 곡 반복")
        }
    }
    /// 메뉴: 지금 → 누르면
    var menuTitle: String {
        switch self {
        case .off: String(localized: "반복: 반복 끔 → 전체 반복")
        case .all: String(localized: "반복: 전체 반복 → 한 곡 반복")
        case .one: String(localized: "반복: 한 곡 반복 → 반복")
        }
    }
    /// 버튼에 마우스를 올리면
    var help: String {
        switch self {
        case .off: String(localized: "반복 (누르면 전체 반복)")
        case .all: String(localized: "전체 반복 중 (누르면 한 곡 반복)")
        case .one: String(localized: "한 곡 반복 중 (누르면 반복)")
        }
    }
    /// 바꿨다는 알림
    var notice: String { self == .off ? String(localized: "반복 끔") : label }
}

struct UserSettings: Codable, Equatable, Sendable {
    var autoplay: Bool
    var chartCountry: String
    var repeatMode: RepeatMode
    /// 유튜브 소스 사용: 검색에 YouTube 영상도 곡으로 섞는다 (서버가 이 설정을 보고 검색 결과를 만든다)
    var youtube: Bool

    private enum CodingKeys: String, CodingKey {
        case autoplay, chartCountry, youtube
        case repeatMode = "repeat"
    }

    // 예전 서버는 repeat·youtube가 없다 → 끔
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        autoplay = try c.decodeIfPresent(Bool.self, forKey: .autoplay) ?? true
        chartCountry = try c.decodeIfPresent(String.self, forKey: .chartCountry) ?? "kr"
        repeatMode = (try? c.decodeIfPresent(RepeatMode.self, forKey: .repeatMode)) ?? .off
        youtube = (try? c.decodeIfPresent(Bool.self, forKey: .youtube)) ?? false
    }
}

/// 오프라인으로 켤 때 쓰려고 마지막 값을 디스크에도 적는다
struct Me: Codable, Equatable, Sendable {
    let id: Int
    let name: String
    let identity: String
    var settings: UserSettings
    let dev: Bool?
    /// 계정 관리(발급) 권한
    let admin: Bool?
}

/// 관리자 화면의 계정 한 줄
struct AdminUser: Decodable, Identifiable, Sendable {
    let id: Int
    let name: String
    let identity: String
    let admin: Bool
    let hasPassword: Bool
    let createdAt: String
    let lastSeenAt: String?
    let devices: Int
}

struct DevUser: Decodable, Identifiable, Sendable {
    let id: Int
    let name: String
    let identity: String
}

struct PlaylistInfo: Decodable, Hashable, Identifiable, Sendable {
    let id: Int
    let name: String
    let count: Int
    /// 커버 모자이크용 아트워크 (최대 4개)
    let artwork: [String]
    /// 공유 중이면 링크 토큰 (<서버>/s/토큰). 예전 서버는 없다 → nil
    var shareToken: String? = nil
}

struct PlaylistDetail: Decodable, Sendable {
    let id: Int
    let name: String
    let count: Int
    let artwork: [String]
    var shareToken: String? = nil
    /// 끌어서 순서를 바꾸면 화면에서 먼저 옮긴다 (서버 응답 전에)
    var tracks: [Track]
}

/// 공유받아 팔로우한 플레이리스트 (GET /api/followed). id는 만든 사람의 플레이리스트 id
struct SharedPlaylistInfo: Decodable, Hashable, Identifiable, Sendable {
    let id: Int
    let name: String
    let count: Int
    let artwork: [String]
    let shareToken: String
    /// 만든 사람 이름
    let owner: String
}

/// 공유 링크로 연 플레이리스트 (GET /api/shared/:token). 링크를 가진 회원이면 보고 듣고 팔로우할 수 있다
struct SharedPlaylist: Decodable, Sendable {
    let id: Int
    let name: String
    let count: Int
    let artwork: [String]
    let shareToken: String
    let owner: String
    /// 내가 만든 플레이리스트 (팔로우 대신 '내 플레이리스트에서 열기')
    let mine: Bool
    var following: Bool
    let tracks: [Track]
}

/// 링크·주소·토큰 어느 것이든 → 공유 토큰 (웹 lib/shareLink.ts tokenOf와 같은 규칙). 아니면 nil
func shareToken(in text: String) -> String? {
    let v = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let inLink = /\/(?:s|library\/shared)\/([A-Za-z0-9_-]{16,64})(?:[\/?#]|$)/
    if let m = v.firstMatch(of: inLink) { return String(m.1) }
    if let m = v.wholeMatch(of: /([A-Za-z0-9_-]{16,64})/) { return String(m.1) }
    return nil
}

// MARK: - 올린 곡 (서버 library/uploads.ts)

/// GET /api/uploads/config: 이 서버에서 올릴 수 있는지(ffmpeg), 한도, 쓴 양.
/// 숫자는 정수·실수 어느 쪽으로 와도 받는다 (quotaBytes는 서버 설정값이라 소수로 올 수 있다)
struct UploadConfig: Decodable, Equatable, Sendable {
    let enabled: Bool
    let maxBytes: Int
    let maxSec: Int
    let quotaBytes: Double
    let usedBytes: Double

    private enum CodingKeys: String, CodingKey { case enabled, maxBytes, maxSec, quotaBytes, usedBytes }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        func number(_ k: CodingKeys, _ fallback: Double) -> Double {
            if let v = try? c.decode(Double.self, forKey: k) { return v }
            if let v = try? c.decode(String.self, forKey: k), let n = Double(v) { return n }
            return fallback
        }
        enabled = (try? c.decode(Bool.self, forKey: .enabled)) ?? false
        maxBytes = Int(number(.maxBytes, 90 * 1024 * 1024))
        maxSec = Int(number(.maxSec, 1800))
        quotaBytes = number(.quotaBytes, 0)
        usedBytes = number(.usedBytes, 0)
    }
}

/// 내가 올린 곡 한 줄 (GET /api/uploads): 곡 요약 + 공개 범위 · 실패 이유 · 크기.
/// status: "processing"(서버가 바꾸는 중) | "ready" | "failed"
struct UploadInfo: Decodable, Identifiable, Sendable {
    let track: Track
    let isPublic: Bool
    let error: String?
    let sizeBytes: Int?
    let createdAt: String?

    var id: Int { track.trackId ?? track.itunesId }
    var trackId: Int { track.trackId ?? -track.itunesId }
    var status: String { track.status ?? "ready" }

    private enum CodingKeys: String, CodingKey { case isPublic, error, sizeBytes, createdAt }

    init(from d: Decoder) throws {
        track = try Track(from: d)
        let c = try d.container(keyedBy: CodingKeys.self)
        isPublic = (try? c.decode(Bool.self, forKey: .isPublic)) ?? false
        error = try? c.decodeIfPresent(String.self, forKey: .error)
        sizeBytes = (try? c.decodeIfPresent(Double.self, forKey: .sizeBytes)).map { Int($0) }
        createdAt = try? c.decodeIfPresent(String.self, forKey: .createdAt)
    }
}

// MARK: - QR로 PC 로그인 (서버 routes/qr.ts)

/// POST /api/auth/qr: code는 QR·화면에 (Crockford base32 8글자), secret은 기다리기에만 (QR엔 싣지 않는다)
struct QrStart: Decodable, Sendable {
    let code: String
    let secret: String
    let expiresInSec: Int
}

/// POST /api/auth/qr/poll: 늘 200. status = pending | gone | approved (approved면 token)
struct QrPoll: Decodable, Sendable {
    let status: String
    let token: String?
}

/// 곡 → 그 곡의 아티스트·앨범 id (GET /api/links/:itunesId)
struct TrackLinks: Decodable, Sendable {
    let artistId: Int?
    let collectionId: Int?
}

/// iTunes 앨범 요약 (아티스트 화면의 앨범 목록)
struct Album: Decodable, Hashable, Identifiable, Sendable {
    let collectionId: Int
    let title: String
    let artist: String
    let artistId: Int?
    let artworkUrl: String?
    let releaseDate: String?
    let trackCount: Int?

    var id: Int { collectionId }
    /// 발매 연도 ("2024-03-01T…" → "2024")
    var year: String { releaseDate.map { String($0.prefix(4)) } ?? "" }
}

/// 아티스트 화면: 인기곡 + 앨범 (GET /api/artists/:artistId)
struct ArtistPage: Decodable, Sendable {
    let artistId: Int
    let name: String
    let songs: [Track]
    let albums: [Album]
}

/// 앨범 화면: 앨범 정보 + 수록곡 (GET /api/albums/:collectionId)
struct AlbumPage: Decodable, Sendable {
    let collectionId: Int
    let title: String
    let artist: String
    let artistId: Int?
    let artworkUrl: String?
    let releaseDate: String?
    let tracks: [Track]

    var year: String { releaseDate.map { String($0.prefix(4)) } ?? "" }
}

struct Chart: Decodable, Sendable {
    let country: String
    let entries: [Track]
}

struct Home: Decodable, Sendable {
    let recent: [Track]
    let recommendations: [Track]
    let chart: Chart?
    let playlists: [PlaylistInfo]
    /// 회원들이 새로 올린 곡 (예전 서버는 없다 → nil)
    let uploads: [Track]?
}

struct Lyrics: Decodable, Sendable {
    let found: Bool
    let synced: String?
    let plain: String?
    let instrumental: Bool
}

struct LyricLine: Hashable, Sendable {
    let time: Double
    let text: String
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

/// 곡 시작으로 탐색해도 AVPlayer(HLS)는 그보다 살짝 앞(수 ms)에 떨어지거나 그렇게 읽힌다 → 경계 바로 앞 이만큼은 다음 곡으로 친다.
/// 웹(apps/web/src/player/timeline.ts)은 1ms면 되지만 AVPlayer는 새 스트림의 첫 탐색이 36ms까지 앞에 떨어져서(재 봄) 넉넉히 100ms (들리지 않는 길이)
let locateEdge = 0.1

/// timeline에서 큐 스트림 시각 t가 속한 곡의 위치 (웹 locate와 같은 규칙 + 경계 여유)
func locate(_ timeline: [TimelineEntry], _ at: Double) -> Int {
    guard !timeline.isEmpty else { return -1 }
    let t = at + locateEdge
    var lo = 0, hi = timeline.count - 1
    while lo < hi {
        let mid = (lo + hi + 1) / 2
        if timeline[mid].start <= t { lo = mid } else { hi = mid - 1 }
    }
    return lo
}

/// LRC "[mm:ss.xx] 가사" → 시간순 줄 (웹 parseLrc와 같은 규칙)
func parseLrc(_ lrc: String) -> [LyricLine] {
    var out: [LyricLine] = []
    let tag = /\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/
    for raw in lrc.split(whereSeparator: \.isNewline) {
        let line = String(raw)
        var times: [Double] = []
        var last = line.startIndex
        for m in line.matches(of: tag) {
            times.append((Double(m.1) ?? 0) * 60 + (Double(m.2) ?? 0))
            last = m.range.upperBound
        }
        if times.isEmpty { continue }
        let text = line[last...].trimmingCharacters(in: .whitespaces)
        for t in times { out.append(LyricLine(time: t, text: text)) }
    }
    return out.sorted { $0.time < $1.time }
}

/// raw초를 가까운 가사 줄 시작에 붙인다 (웹 player/scrub.ts snapToLines와 같은 규칙).
/// 붙는 거리는 radius 이내이면서 옆 줄까지 간격의 절반 이내: 줄이 촘촘하면 줄 단위로 움직이고,
/// 전주·간주처럼 긴 빈 구간의 가운데는 붙지 않아 자유롭게 고를 수 있다. line은 붙은 줄 번호 (안 붙으면 -1)
func snapToLines(_ raw: Double, _ times: [Double], radius: Double, duration: Double) -> (sec: Double, line: Int) {
    guard !times.isEmpty else { return (raw, -1) }
    var best = 0
    for i in times.indices.dropFirst() where abs(times[i] - raw) < abs(times[best] - raw) { best = i }
    let t = times[best]
    let gap = raw < t ? t - (times[safe: best - 1] ?? 0) : (times[safe: best + 1] ?? duration) - t
    return abs(raw - t) <= min(radius, gap / 2) ? (t, best) : (raw, -1)
}

func activeLine(_ lines: [LyricLine], _ t: Double) -> Int {
    var idx = -1
    for (i, l) in lines.enumerated() {
        if l.time <= t + 0.15 { idx = i } else { break }
    }
    return idx
}

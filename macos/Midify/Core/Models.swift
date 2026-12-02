import Foundation

// 서버 응답과 같은 모양 (apps/server/src). 모르는 키는 무시되고, 없는 선택 필드는 nil.

/// 곡 요약 (검색·홈·트렌딩·차트·플레이리스트·좋아요 공통). 화면마다 붙는 정보(rank, plays, reason…)는 선택 필드
struct Track: Decodable, Hashable, Sendable {
    /// DB에 아직 없으면 nil (검색·차트 결과)
    let trackId: Int?
    let itunesId: Int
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
}

/// 서버 `QueueState` (apps/server/src/queue/service.ts)
struct QueueState: Decodable, Equatable, Sendable {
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

struct QueueItem: Decodable, Equatable, Identifiable, Sendable {
    let index: Int
    let trackId: Int
    let itunesId: Int
    let title: String
    let artist: String
    let album: String?
    let artworkUrl: String?
    let durationMs: Int?
    let status: String
    let error: String?

    var id: Int { index }

    var track: Track {
        Track(trackId: trackId, itunesId: itunesId, title: title, artist: artist, album: album, durationMs: durationMs,
              artworkUrl: artworkUrl, status: status, rank: nil, plays: nil, listeners: nil, reason: nil, genre: nil)
    }
}

struct TimelineEntry: Decodable, Equatable, Sendable {
    let index: Int
    let trackId: Int
    let start: Double
    let duration: Double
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
    var label: String { self == .one ? "한 곡 반복" : self == .all ? "전체 반복" : "반복" }
}

struct UserSettings: Codable, Equatable, Sendable {
    var autoplay: Bool
    var chartCountry: String
    var repeatMode: RepeatMode

    private enum CodingKeys: String, CodingKey {
        case autoplay, chartCountry
        case repeatMode = "repeat"
    }

    // 예전 서버는 repeat가 없다 → 끔
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        autoplay = try c.decodeIfPresent(Bool.self, forKey: .autoplay) ?? true
        chartCountry = try c.decodeIfPresent(String.self, forKey: .chartCountry) ?? "kr"
        repeatMode = (try? c.decodeIfPresent(RepeatMode.self, forKey: .repeatMode)) ?? .off
    }
}

struct Me: Decodable, Equatable, Sendable {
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
}

struct PlaylistDetail: Decodable, Sendable {
    let id: Int
    let name: String
    let count: Int
    let artwork: [String]
    let tracks: [Track]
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

func activeLine(_ lines: [LyricLine], _ t: Double) -> Int {
    var idx = -1
    for (i, l) in lines.enumerated() {
        if l.time <= t + 0.15 { idx = i } else { break }
    }
    return idx
}

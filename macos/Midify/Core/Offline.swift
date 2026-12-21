import AVFoundation
import Foundation
import Network
import Observation
import Synchronization

// 오프라인 듣기 (웹 apps/web/src/lib/net.ts · lib/offline/*와 같은 규칙).
// 저장한 곡은 서버가 HLS 조각을 이어 만든 m4a 파일 하나로 받아 두고(/api/offline), 서버에 못 닿으면 큐를 저장한 곡만으로 바꿔 그 파일을 튼다.

// MARK: - 연결 상태

/// 서버에 닿는지. 요청이 네트워크 오류·게이트웨이 오류(502·503·504·530…)면 /api/health가 JSON {ok:true}를 줄 때만 온라인으로 본다.
/// 경로 감시(NWPathMonitor)만으론 모른다: 인터넷은 되는데 집 서버만 꺼진 게 가장 흔하고, 그때도 Cloudflare는 오류 페이지를 준다
@MainActor
@Observable
final class Net {
    static let shared = Net()
    private(set) var offline = false
    @ObservationIgnored private var listeners: [(Bool) -> Void] = []
    @ObservationIgnored private var checking: Task<Void, Never>?
    @ObservationIgnored private var checkId = UUID()
    @ObservationIgnored private let monitor = NWPathMonitor()

    private init() {
        monitor.pathUpdateHandler = { path in
            let up = path.status == .satisfied
            Task { @MainActor in Net.shared.pathChanged(up) }
        }
        monitor.start(queue: .global(qos: .utility))
    }

    func onChange(_ f: @escaping (Bool) -> Void) { listeners.append(f) }

    /// 요청 하나의 결과 (APIClient가 알린다)
    nonisolated static func report(ok: Bool) {
        Task { @MainActor in ok ? Net.shared.reachable() : Net.shared.check() }
    }

    nonisolated static func isNetworkError(_ e: Error) -> Bool {
        guard let u = e as? URLError else { return false }
        switch u.code {
        case .notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .timedOut,
             .dataNotAllowed, .internationalRoamingOff, .secureConnectionFailed, .cannotLoadFromNetwork:
            return true
        default:
            return false
        }
    }

    /// 서버 앞단(Cloudflare 터널·프록시)이 대신 준 오류: 서버에 못 닿았다는 뜻
    nonisolated static func isGateway(_ status: Int) -> Bool { [502, 503, 504, 520, 521, 522, 523, 524, 530].contains(status) }

    nonisolated static func isOfflineError(_ e: Error) -> Bool {
        isNetworkError(e) || (e as? APIError).map { isGateway($0.status) } == true
    }

    /// 요청이 정상으로 오갔다
    private func reachable() {
        guard offline else { return }
        checking?.cancel()
        checking = nil
        set(false)
    }

    /// 정말 끊겼는지 확인. 끊겼으면 3초부터 15초까지 늘려 가며 다시 물어 돌아오는 순간 온라인으로
    func check() {
        guard checking == nil else { return }
        let id = UUID()
        checkId = id
        checking = Task { [weak self] in
            var delay = 3.0
            while !Task.isCancelled {
                let up = await Net.health()
                guard let self, !Task.isCancelled else { return }
                if up {
                    self.set(false)
                    break
                }
                self.set(true)
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 1.6, 15)
            }
            if self?.checkId == id { self?.checking = nil }
        }
    }

    private func pathChanged(_ up: Bool) {
        // 망이 끊기면 바로 확인, 다시 붙으면 기다리지 않고 바로 다시 물어본다
        if !up || offline {
            if up {
                checking?.cancel()
                checking = nil
            }
            check()
        }
    }

    private func set(_ v: Bool) {
        guard v != offline else { return }
        offline = v
        for f in listeners { f(v) }
    }

    private struct HealthBody: Decodable { let ok: Bool }
    nonisolated static func health() async -> Bool {
        guard let url = URL(string: "/api/health", relativeTo: Settings.serverURL)?.absoluteURL else { return false }
        var r = URLRequest(url: url)
        r.timeoutInterval = 4
        r.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        r.httpShouldHandleCookies = false
        guard let (data, resp) = try? await URLSession.shared.data(for: r), (resp as? HTTPURLResponse)?.statusCode == 200,
              let body = try? JSONDecoder().decode(HealthBody.self, from: data) else { return false }
        return body.ok
    }
}

// MARK: - 재생 기록 우체통

/// 오프라인에서 들은 곡(또는 보내다 실패한 기록)을 들은 때(playedAt)와 같이 적어 두고, 다시 연결되면 순서대로 보낸다.
/// 서버가 받았거나(2xx) 거절했으면(4xx: 다시 보내도 같다) 지우고, 네트워크 오류·5xx면 남긴다
@MainActor
final class PlaysOutbox {
    struct Rec: Codable, Sendable {
        let trackId: Int
        let prevTrackId: Int?
        let listenedSec: Double
        let completed: Bool
        let playedAt: String
    }

    private(set) var records: [Rec] = []
    private var file: URL?
    private var flushing = false
    /// 서버에 하나라도 남겼을 때 (최근 재생 갱신)
    var onSent: (() -> Void)?

    func use(_ dir: URL?) {
        file = dir?.appending(path: "outbox.json")
        records = file.flatMap { try? JSONDecoder().decode([Rec].self, from: Data(contentsOf: $0)) } ?? []
    }

    func record(_ r: PlayReport, prevTrackId: Int?) {
        let rec = Rec(trackId: r.trackId, prevTrackId: prevTrackId, listenedSec: r.listenedSec, completed: r.completed,
                      playedAt: Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(.now))
        // 앞에 못 보낸 게 있으면 순서를 지키려고 뒤에 줄 세운다
        if Net.shared.offline || !records.isEmpty || flushing {
            records.append(rec)
            save()
            Task { await flush() }
            return
        }
        let f = file
        Task {
            switch await send(rec) {
            case .sent: onSent?()
            case .dropped: break
            case .retry:
                guard file == f else { return }
                records.append(rec)
                save()
            }
        }
    }

    func flush() async {
        guard !flushing, !Net.shared.offline, !records.isEmpty else { return }
        flushing = true
        defer { flushing = false }
        let f = file
        var sent = 0
        while let first = records.first {
            let r = await send(first)
            guard file == f else { return } // 그새 사용자가 바뀜
            if r == .retry { break }
            records.removeFirst()
            save()
            if r == .sent { sent += 1 }
        }
        if sent > 0 { onSent?() }
    }

    private enum Outcome { case sent, dropped, retry }

    private func send(_ r: Rec) async -> Outcome {
        do {
            let ok = try await APIClient.current.postPlay(PlayReport(trackId: r.trackId, listenedSec: r.listenedSec, completed: r.completed),
                                                          prevTrackId: r.prevTrackId, playedAt: r.playedAt)
            return ok ? .sent : .dropped
        } catch let e as APIError where (400..<500).contains(e.status) && ![401, 408, 429].contains(e.status) {
            return .dropped
        } catch {
            return .retry
        }
    }

    private func save() {
        guard let file else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if records.isEmpty { try? FileManager.default.removeItem(at: file); return }
        if let data = try? JSONEncoder().encode(records) { try? data.write(to: file, options: .atomic) }
    }
}

// MARK: - 저장한 곡의 아트

/// 앨범 아트를 파일로 (오프라인에서도 보이게). 크기만 다른 같은 그림은 같은 키 (iTunes …/600x600bb.jpg, YouTube …/vi/ID/hqdefault.jpg)
enum OfflineArt {
    private static let dir = Mutex<URL?>(nil)

    static func use(_ d: URL?) { dir.withLock { $0 = d } }

    static func key(_ s: String) -> String {
        s.replacingOccurrences(of: #"/\d+x\d+bb\.jpg$"#, with: "/bb.jpg", options: .regularExpression)
            .replacingOccurrences(of: #"^(https://i\.ytimg\.com/vi/[A-Za-z0-9_-]{11}/)[a-z0-9_]+\.jpg$"#, with: "$1", options: .regularExpression)
    }

    static func file(forKey k: String) -> URL? {
        dir.withLock { $0 }?.appending(path: fnv(k) + ".img")
    }

    /// 이 그림을 저장해 뒀으면 그 파일
    static func local(_ url: URL) -> URL? {
        guard let f = file(forKey: key(url.absoluteString)), FileManager.default.fileExists(atPath: f.path) else { return nil }
        return f
    }

    private static func fnv(_ s: String) -> String {
        var h: UInt64 = 0xcbf29ce484222325
        for b in s.utf8 {
            h ^= UInt64(b)
            h = h &* 0x100000001b3
        }
        return String(h, radix: 16)
    }
}

// MARK: - 저장한 곡

/// 이 기기에 저장한 곡 (좋아요 · 플레이리스트 단위 + 한 곡씩).
/// 모두 한 폴더 아래 (서버·사용자별): ~/Library/Application Support/dev.midify.app/offline/<서버>/u<사용자>/
///   index.json(무엇을 저장하는지·받은 곡·목록 사본) · audio/<trackId>.m4a · art/ · outbox.json(재생 기록) · session.json(마지막 큐) · me.json
/// 자동 점검(MIDIFY_E2E=1)은 다른 폴더 (MIDIFY_E2E_OFFLINE_DIR, 없으면 임시 폴더): 설치본의 저장곡을 건드리지 않게
@MainActor
@Observable
final class OfflineStore {
    static let shared = OfflineStore()

    /// 목록 사본의 곡 (오프라인에서 좋아요·플레이리스트 화면을 그린다)
    struct Lite: Codable, Hashable, Sendable {
        let itunesId: Int
        let trackId: Int?
        let source: String?
        let title: String
        let artist: String
        let album: String?
        let durationMs: Int?
        let artworkUrl: String?

        init(_ t: Track) {
            itunesId = t.itunesId
            trackId = t.trackId
            source = t.source
            title = t.title
            artist = t.artist
            album = t.album
            durationMs = t.durationMs
            artworkUrl = t.artworkUrl
        }

        var track: Track {
            Track(trackId: trackId, itunesId: itunesId, source: source, title: title, artist: artist, album: album, durationMs: durationMs,
                  artworkUrl: artworkUrl, status: nil, rank: nil, plays: nil, listeners: nil, reason: nil, genre: nil)
        }
    }

    /// 받아 둔 곡
    struct Saved: Codable, Sendable {
        let itunesId: Int
        let trackId: Int
        let source: String?
        let title: String
        let artist: String
        let album: String?
        let artworkUrl: String?
        /// 파일에서 잰 길이 (메타데이터 길이와 몇 초 다를 수 있다)
        let durationMs: Int?
        let rev: Int
        let bytes: Int
        let savedAt: Date
        /// 음량 평준화 (서버 loudnessDb). 예전에 저장한 곡엔 없다 → 음원 버전을 확인할 때 채운다
        var loudnessDb: Double? = nil

        var track: Track {
            Track(trackId: trackId, itunesId: itunesId, source: source, title: title, artist: artist, album: album, durationMs: durationMs,
                  artworkUrl: artworkUrl, status: "ready", rank: nil, plays: nil, listeners: nil, reason: nil, genre: nil)
        }

        func item(_ i: Int) -> QueueItem {
            QueueItem(index: i, trackId: trackId, itunesId: itunesId, source: source, title: title, artist: artist, album: album,
                      artworkUrl: artworkUrl, durationMs: durationMs, status: "ready", error: nil, rev: rev, loudnessDb: loudnessDb)
        }
    }

    struct Snap: Codable, Sendable {
        /// 플레이리스트 이름. 좋아요는 "likes" (화면엔 언어마다 다른 이름을 따로 쓴다)
        var name: String
        var items: [Lite]
        var artwork: [String]
        var at: Date
    }

    struct Index: Codable, Sendable {
        var likes = false
        var playlists: [Int] = []
        /// 한 곡씩 저장한 곡 (itunesId)
        var singles: [Int] = []
        var tracks: [Int: Saved] = [:]
        /// 목록 사본: "likes", "p<플레이리스트 id>"
        var lists: [String: Snap] = [:]
        /// 서버가 못 가져온 곡: 6시간 뒤 다시
        var failed: [Int: Date] = [:]
        var listsAt: Date?
        var revAt: Date?
    }

    private(set) var uid: Int?
    private(set) var index = Index()
    /// 받는 중
    private(set) var syncing = false
    let outbox = PlaysOutbox()
    /// 알릴 말 (저장 공간 부족 등)
    @ObservationIgnored var onMessage: ((String) -> Void)?

    @ObservationIgnored private var syncTask: Task<Void, Never>?
    @ObservationIgnored private var kickAgain = false
    @ObservationIgnored private var kickLists = false
    @ObservationIgnored private var timer: Task<Void, Never>?

    private static let batch = 6
    private static let poll: Duration = .seconds(4)
    private static let failedRetry: TimeInterval = 6 * 3600
    private static let revEvery: TimeInterval = 6 * 3600
    private static let listsEvery: TimeInterval = 10 * 60

    private init() {}

    // MARK: 폴더

    nonisolated static var root: URL {
        let env = ProcessInfo.processInfo.environment
        if env["MIDIFY_E2E"] == "1" {
            return URL(fileURLWithPath: env["MIDIFY_E2E_OFFLINE_DIR"] ?? (NSTemporaryDirectory() + "midify-e2e-offline"), isDirectory: true)
        }
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appending(path: Bundle.main.bundleIdentifier ?? "dev.midify.app").appending(path: "offline")
    }

    /// 서버마다 따로 (같은 사용자 id라도 다른 서버면 다른 사람)
    nonisolated static var serverDir: URL {
        let o = TokenStore.origin(Settings.serverURL)
        return root.appending(path: String(o.map { $0.isLetter || $0.isNumber || $0 == "." ? $0 : "_" }))
    }

    var dir: URL? { uid.map { Self.serverDir.appending(path: "u\($0)") } }
    private var audioDir: URL? { dir?.appending(path: "audio") }

    // MARK: 사용자

    /// 이 사용자 것으로. nil이면 이 서버에서 마지막으로 쓴 사용자 (오프라인으로 켤 때: 서버가 아직 누군지 못 알려 줌).
    /// 받기는 서버가 알려 준 사용자일 때만 (sync): 다른 사람 쿠키로 받은 목록이 섞이지 않게
    func useUser(_ u: Int?, sync: Bool = true) {
        let id = u ?? lastUser()
        if id != uid {
            stopSync()
            uid = id
            index = loadIndex() ?? Index()
            outbox.use(dir)
            OfflineArt.use(dir?.appending(path: "art"))
        }
        guard let id, u != nil else { return }
        writeLastUser(id)
        if sync {
            kick(lists: true)
            startTimer()
        }
    }

    /// 로그인이 풀림: 받기를 멈춘다 (파일은 둔다: 다시 로그인하면 그대로)
    func suspend() {
        stopSync()
        timer?.cancel()
        timer = nil
    }

    /// 로그아웃: 이 사람 것을 모두 지운다 (같은 맥을 다른 사람이 쓸 수 있다)
    func forgetUser() {
        suspend()
        if let dir { try? FileManager.default.removeItem(at: dir) }
        if let uid, lastUser() == uid { try? FileManager.default.removeItem(at: Self.serverDir.appending(path: "last-user")) }
        uid = nil
        index = Index()
        outbox.use(nil)
        OfflineArt.use(nil)
    }

    private func lastUser() -> Int? {
        (try? String(contentsOf: Self.serverDir.appending(path: "last-user"), encoding: .utf8)).flatMap { Int($0) }
    }

    private func writeLastUser(_ id: Int) {
        guard lastUser() != id else { return }
        try? FileManager.default.createDirectory(at: Self.serverDir, withIntermediateDirectories: true)
        try? String(id).write(to: Self.serverDir.appending(path: "last-user"), atomically: true, encoding: .utf8)
    }

    private func loadIndex() -> Index? {
        guard let f = dir?.appending(path: "index.json"), let data = try? Data(contentsOf: f) else { return nil }
        return try? JSONDecoder().decode(Index.self, from: data)
    }

    private func save() {
        guard let dir else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(index) { try? data.write(to: dir.appending(path: "index.json"), options: .atomic) }
    }

    // MARK: 마지막 큐 · 내 정보 (오프라인으로 켤 때)

    func saveSession(_ q: QueueState) {
        guard let dir, let data = try? JSONEncoder().encode(q) else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? data.write(to: dir.appending(path: "session.json"), options: .atomic)
    }

    func loadSession() -> QueueState? {
        guard let f = dir?.appending(path: "session.json"), let data = try? Data(contentsOf: f) else { return nil }
        return try? JSONDecoder().decode(QueueState.self, from: data)
    }

    func saveMe(_ me: Me) {
        guard let dir, let data = try? JSONEncoder().encode(me) else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? data.write(to: dir.appending(path: "me.json"), options: .atomic)
    }

    func cachedMe() -> Me? {
        guard let f = dir?.appending(path: "me.json"), let data = try? Data(contentsOf: f) else { return nil }
        return try? JSONDecoder().decode(Me.self, from: data)
    }

    // MARK: 조회

    func isSaved(_ itunesId: Int) -> Bool { index.tracks[itunesId] != nil }
    var likesPinned: Bool { index.likes }
    func playlistPinned(_ id: Int) -> Bool { index.playlists.contains(id) }
    func singlePinned(_ itunesId: Int) -> Bool { index.singles.contains(itunesId) }
    func savedCount(_ ids: [Int]) -> Int { ids.reduce(0) { $0 + (index.tracks[$1] != nil ? 1 : 0) } }
    var bytes: Int { index.tracks.values.reduce(0) { $0 + $1.bytes } }

    /// 저장한 곡, 최근에 받은 순
    var savedTracks: [Saved] { index.tracks.values.sorted { $0.savedAt > $1.savedAt } }

    /// 재생할 파일 (없으면 nil)
    func file(for itunesId: Int) -> URL? {
        guard let s = index.tracks[itunesId], let f = audioDir?.appending(path: "\(s.trackId).m4a"),
              FileManager.default.fileExists(atPath: f.path) else { return nil }
        return f
    }

    /// 이 곡들 중 저장한 곡만 (순서 그대로) 큐 항목으로
    func queueItems(_ itunesIds: [Int]) -> [QueueItem] {
        itunesIds.compactMap { index.tracks[$0] }.enumerated().map { $1.item($0) }
    }

    var likesSnapshot: [Track]? { index.likes ? index.lists["likes"]?.items.map(\.track) : nil }

    func playlistSnapshot(_ id: Int) -> PlaylistDetail? {
        guard let s = index.lists["p\(id)"] else { return nil }
        return PlaylistDetail(id: id, name: s.name, count: s.items.count, artwork: s.artwork, tracks: s.items.map(\.track))
    }

    var pinnedPlaylists: [PlaylistInfo] {
        index.playlists.compactMap { id in
            index.lists["p\(id)"].map { PlaylistInfo(id: id, name: $0.name, count: $0.items.count, artwork: $0.artwork) }
        }
    }

    /// 아직 못 받은 곡 수 (실패해서 나중에 다시 할 곡은 빼고)
    var missingCount: Int {
        let now = Date.now
        return wanted().filter { id in
            index.tracks[id] == nil && (index.failed[id].map { now.timeIntervalSince($0) > Self.failedRetry } ?? true)
        }.count
    }

    /// 저장하려는 곡 (한 곡씩 → 좋아요 → 플레이리스트 순, 중복 없이)
    private func wanted() -> [Int] {
        var seen = Set<Int>()
        var out: [Int] = []
        func add(_ id: Int) { if seen.insert(id).inserted { out.append(id) } }
        index.singles.forEach(add)
        if index.likes { index.lists["likes"]?.items.forEach { add($0.itunesId) } }
        for p in index.playlists { index.lists["p\(p)"]?.items.forEach { add($0.itunesId) } }
        return out
    }

    // MARK: 저장 켜고 끄기

    /// tracks: 지금 보이는 목록 (있으면 바로 사본으로, 없으면 서버에서 받아서)
    func setLikes(_ on: Bool, tracks: [Track]? = nil) {
        index.likes = on
        if on, let tracks { index.lists["likes"] = Snap(name: "likes", items: tracks.map(Lite.init), artwork: [], at: .now) }
        save()
        kick(lists: on && tracks == nil)
    }

    func setPlaylist(_ id: Int, _ on: Bool, detail: PlaylistDetail? = nil) {
        index.playlists.removeAll { $0 == id }
        if on {
            index.playlists.append(id)
            if let d = detail { index.lists["p\(id)"] = Snap(name: d.name, items: d.tracks.map(Lite.init), artwork: d.artwork, at: .now) }
        }
        save()
        kick(lists: on && detail == nil)
    }

    func toggleSingle(_ itunesId: Int) {
        if index.singles.contains(itunesId) { index.singles.removeAll { $0 == itunesId } } else { index.singles.append(itunesId) }
        save()
        kick()
    }

    /// 모두 지우기 (무엇을 저장할지도)
    func clearAll() {
        stopSync()
        if let a = audioDir { try? FileManager.default.removeItem(at: a) }
        if let d = dir { try? FileManager.default.removeItem(at: d.appending(path: "art")) }
        index = Index()
        save()
    }

    // MARK: 받기

    /// 받기 시작 (이미 받는 중이면 끝나고 한 번 더). lists: 좋아요·플레이리스트 사본도 서버에서 새로
    func kick(lists: Bool = false) {
        guard uid != nil else { return }
        if syncTask != nil {
            kickAgain = true
            kickLists = kickLists || lists
            return
        }
        syncTask = Task { [weak self] in
            await self?.sync(lists: lists)
            guard let self else { return }
            self.syncTask = nil
            if self.kickAgain {
                let l = self.kickLists
                self.kickAgain = false
                self.kickLists = false
                self.kick(lists: l)
            }
        }
    }

    private func stopSync() {
        syncTask?.cancel()
        syncTask = nil
        kickAgain = false
        kickLists = false
        syncing = false
    }

    /// 10분마다 목록 사본을 새로 (다른 기기에서 좋아요·플레이리스트를 바꿨을 수 있다)
    private func startTimer() {
        guard timer == nil else { return }
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Self.listsEvery))
                self?.kick(lists: true)
            }
        }
    }

    private func sync(lists: Bool) async {
        guard let u = uid else { return }
        syncing = true
        defer { if uid == u { syncing = false } }
        let stale = index.listsAt.map { Date.now.timeIntervalSince($0) > Self.listsEvery } ?? true
        if !Net.shared.offline, lists || stale, index.likes || !index.playlists.isEmpty {
            await refreshLists(u)
        }
        guard uid == u, !Task.isCancelled else { return }
        prune()
        guard !Net.shared.offline else { return }
        await checkRevs(u)
        while uid == u, !Task.isCancelled, !Net.shared.offline {
            let now = Date.now
            let missing = wanted().filter { id in
                index.tracks[id] == nil && (index.failed[id].map { now.timeIntervalSince($0) > Self.failedRetry } ?? true)
            }
            if missing.isEmpty { return }
            var pending = false
            for start in stride(from: 0, to: missing.count, by: Self.batch) {
                let ids = Array(missing[start..<min(start + Self.batch, missing.count)])
                guard let infos = try? await APIClient.current.offlineTracks(ids, ingest: true), uid == u, !Task.isCancelled else { return }
                var answered = Set<Int>()
                for t in infos {
                    answered.insert(t.itunesId)
                    switch t.status {
                    case "ready":
                        guard await download(t, user: u) else { return }
                    case "failed":
                        index.failed[t.itunesId] = .now
                    default:
                        pending = true
                    }
                }
                // 서버가 모르는 곡(지워짐 등): 실패로 치고 나중에 다시
                for id in ids where !answered.contains(id) { index.failed[id] = .now }
                save()
            }
            if !pending { return }
            try? await Task.sleep(for: Self.poll)
        }
    }

    /// 좋아요·플레이리스트 사본을 서버에서 새로 (곡이 늘거나 빠졌을 수 있다)
    private func refreshLists(_ u: Int) async {
        let api = APIClient.current
        if index.likes, let tracks = try? await api.likes(), uid == u {
            index.lists["likes"] = Snap(name: "likes", items: tracks.map(Lite.init), artwork: [], at: .now)
        }
        for id in index.playlists {
            do {
                let d = try await api.playlist(id)
                guard uid == u else { return }
                index.lists["p\(id)"] = Snap(name: d.name, items: d.tracks.map(Lite.init), artwork: d.artwork, at: .now)
            } catch let e as APIError where e.status == 404 {
                index.playlists.removeAll { $0 == id } // 지워진 플레이리스트
            } catch {}
        }
        guard uid == u else { return }
        index.listsAt = .now
        save()
    }

    /// 더 이상 저장하지 않는 곡·목록은 지운다
    private func prune() {
        let want = Set(wanted())
        var changed = false
        for (id, s) in index.tracks where !want.contains(id) {
            if let f = audioDir?.appending(path: "\(s.trackId).m4a") { try? FileManager.default.removeItem(at: f) }
            index.tracks[id] = nil
            changed = true
        }
        let keep = Set((index.likes ? ["likes"] : []) + index.playlists.map { "p\($0)" })
        for k in index.lists.keys where !keep.contains(k) {
            index.lists[k] = nil
            changed = true
        }
        if changed { save() }
    }

    /// 6시간마다: 서버가 음원을 다시 맞췄으면(rev) 다시 받는다
    private func checkRevs(_ u: Int) async {
        if let at = index.revAt, Date.now.timeIntervalSince(at) < Self.revEvery { return }
        let ids = Array(index.tracks.keys)
        for start in stride(from: 0, to: ids.count, by: 50) {
            let part = Array(ids[start..<min(start + 50, ids.count)])
            guard let infos = try? await APIClient.current.offlineTracks(part, ingest: false), uid == u else { return }
            for t in infos where t.status == "ready" {
                guard var s = index.tracks[t.itunesId] else { continue }
                if s.rev != t.rev {
                    guard await download(t, user: u) else { return }
                } else if s.loudnessDb == nil, let l = t.loudnessDb {
                    s.loudnessDb = l // 평준화 값이 생기기 전에 저장한 곡
                    index.tracks[t.itunesId] = s
                }
            }
        }
        index.revAt = .now
        save()
    }

    /// 한 곡 받기. 그만 받아야 하면(저장 공간 부족·사용자 바뀜) false
    private func download(_ t: OfflineTrack, user u: Int) async -> Bool {
        let fm = FileManager.default
        let got: (file: URL, rev: Int?)
        do {
            got = try await APIClient.current.downloadOffline(t.trackId)
        } catch let e as APIError where e.status == 404 {
            return true // 그새 서버 캐시 정리로 지워짐: 다음 차례에 다시 준비부터
        } catch {
            if !Net.isOfflineError(error) { index.failed[t.itunesId] = .now }
            return !Net.isOfflineError(error)
        }
        guard uid == u, let audio = audioDir else {
            try? fm.removeItem(at: got.file)
            return false
        }
        let dest = audio.appending(path: "\(t.trackId).m4a")
        do {
            try fm.createDirectory(at: audio, withIntermediateDirectories: true)
            if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
            try fm.moveItem(at: got.file, to: dest)
        } catch {
            try? fm.removeItem(at: got.file)
            let full = (error as NSError).code == NSFileWriteOutOfSpaceError
                || ((error as NSError).underlyingErrors.first as NSError?)?.code == Int(ENOSPC)
            if full {
                onMessage?(String(localized: "저장 공간이 부족해서 오프라인 저장을 멈췄어요"))
                return false
            }
            index.failed[t.itunesId] = .now
            return true
        }
        let secs = (try? await AVURLAsset(url: dest).load(.duration).seconds).flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        let size = (try? fm.attributesOfItem(atPath: dest.path)[.size] as? Int) ?? 0
        guard uid == u else { return false }
        // 그새 저장을 끈 곡이면 버린다
        guard Set(wanted()).contains(t.itunesId) else {
            try? fm.removeItem(at: dest)
            return true
        }
        index.tracks[t.itunesId] = Saved(itunesId: t.itunesId, trackId: t.trackId, source: t.source, title: t.title, artist: t.artist,
                                         album: t.album, artworkUrl: t.artworkUrl, durationMs: secs.map { Int($0 * 1000) } ?? t.durationMs,
                                         rev: got.rev ?? t.rev, bytes: size, savedAt: .now, loudnessDb: t.loudnessDb)
        index.failed[t.itunesId] = nil
        save()
        await saveArt(t.artworkUrl)
        return true
    }

    private func saveArt(_ s: String?) async {
        // 열쇠는 받을 주소로 (OfflineArt.local과 같게: 올린 곡 커버는 '/hls/…'로 와서 서버 주소를 붙여야 같아진다)
        guard let url = artworkURL(s, size: 600), let f = OfflineArt.file(forKey: OfflineArt.key(url.absoluteString)),
              !FileManager.default.fileExists(atPath: f.path),
              let (data, resp) = try? await URLSession.shared.data(for: APIClient.current.imageRequest(url)),
              (resp as? HTTPURLResponse)?.statusCode == 200, !data.isEmpty
        else { return }
        try? FileManager.default.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: f, options: .atomic)
    }
}

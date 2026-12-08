import Foundation
import Security
import Synchronization

enum Settings {
    static let serverKey = "serverURL"
    static let devUserKey = "devUser"
    /// 빌드할 때 정한 기본 서버 (project.yml의 MIDIFY_DEFAULT_SERVER → Info.plist). 배포용 빌드는 운영 주소를 넣는다
    static let defaultServer: String = {
        let s = (Bundle.main.object(forInfoDictionaryKey: "MidifyDefaultServer") as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
        return s.isEmpty || s.hasPrefix("$(") ? "http://127.0.0.1:3000" : s
    }()

    private static var env: [String: String] { ProcessInfo.processInfo.environment }

    /// 환경변수(MIDIFY_SERVER)가 있으면 그게 우선 (E2E·개발)
    static var serverURL: URL {
        let s = env["MIDIFY_SERVER"] ?? UserDefaults.standard.string(forKey: serverKey) ?? defaultServer
        return URL(string: s) ?? URL(string: defaultServer)!
    }
    /// 개발 서버에서 친구 흉내 (쿠키 midify_dev_user). 운영 서버는 무시한다 (로그인만 받음)
    static var devUser: String? {
        let v = env["MIDIFY_DEV_USER"] ?? UserDefaults.standard.string(forKey: devUserKey)
        return (v?.isEmpty ?? true) ? nil : v
    }
}

/// 로그인 토큰: 서버(origin)마다 하나, ~/Library/Application Support/dev.midify.app/sessions.json (폴더 700 · 파일 600)에 둔다.
/// 키체인이 아니라 파일인 까닭: 개발자 서명이 없는(ad-hoc) 앱은 빌드마다 서명이 달라져서, 자동 업데이트 뒤마다 키체인이
/// '맥 암호 입력 · 항상 허용' 창을 띄운다. 예전 버전(0.3까지)이 키체인에 둔 토큰은 처음 한 번만 읽어 옮긴다 (그때 창이 한 번 뜬다).
/// 자동 점검(MIDIFY_E2E=1)에선 메모리에만 (MIDIFY_E2E_KEYCHAIN=1을 같이 주면 파일에 저장 — 다시 켜도 로그인이 남는지 볼 때)
enum TokenStore {
    /// 예전 버전이 쓰던 키체인 항목
    private static let legacyService = "dev.midify.app.session"
    /// 키체인에서 옮기기를 한 번 해 봤음 (그 뒤론 키체인을 보지 않는다: 로그아웃 뒤 예전 토큰이 되살아나지 않게)
    private static let migratedKey = "midify.tokenMigratedFromKeychain"
    /// 파일 내용 (nil = 아직 안 읽음)
    private static let state = Mutex<[String: String]?>(nil)
    private static var memoryOnly: Bool {
        let env = ProcessInfo.processInfo.environment
        return env["MIDIFY_E2E"] == "1" && env["MIDIFY_E2E_KEYCHAIN"] != "1"
    }

    static func origin(_ url: URL) -> String {
        "\(url.scheme ?? "http")://\(url.host ?? "")" + (url.port.map { ":\($0)" } ?? "")
    }

    private static var file: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appending(path: Bundle.main.bundleIdentifier ?? "dev.midify.app")
            .appending(path: "sessions.json")
    }

    static func token(for server: URL) -> String? {
        let key = origin(server)
        let memoryOnly = memoryOnly
        return state.withLock { s -> String? in
            var all = s ?? (memoryOnly ? [:] : readFile())
            defer { s = all }
            if let t = all[key] { return t }
            guard !memoryOnly, !UserDefaults.standard.bool(forKey: migratedKey) else { return nil }
            UserDefaults.standard.set(true, forKey: migratedKey)
            guard let t = readKeychain(key) else { return nil }
            all[key] = t
            writeFile(all)
            return t
        }
    }

    static func save(_ token: String, for server: URL) {
        let key = origin(server)
        mutate { $0[key] = token }
    }

    static func delete(for server: URL) {
        let key = origin(server)
        mutate { $0[key] = nil }
    }

    private static func mutate(_ change: (inout [String: String]) -> Void) {
        let memoryOnly = memoryOnly
        state.withLock { s in
            var all = s ?? (memoryOnly ? [:] : readFile())
            change(&all)
            s = all
            if !memoryOnly { writeFile(all) }
        }
        // 새로 로그인하거나 로그아웃했으면 예전 키체인 토큰은 다시 볼 일이 없다
        if !memoryOnly { UserDefaults.standard.set(true, forKey: migratedKey) }
    }

    private static func readFile() -> [String: String] {
        guard let data = try? Data(contentsOf: file),
              let all = try? JSONDecoder().decode([String: String].self, from: data) else { return [:] }
        return all
    }

    /// 나만 읽게: 폴더 700, 파일은 600으로 만든 임시 파일을 바꿔 끼운다
    private static func writeFile(_ all: [String: String]) {
        let dir = file.deletingLastPathComponent()
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: dir.path)
        guard let data = try? JSONEncoder().encode(all) else { return }
        let tmp = dir.appending(path: ".sessions-\(UUID().uuidString)")
        guard fm.createFile(atPath: tmp.path, contents: data, attributes: [.posixPermissions: 0o600]) else { return }
        if rename(tmp.path, file.path) != 0 { try? fm.removeItem(at: tmp) }
    }

    private static func readKeychain(_ key: String) -> String? {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: legacyService, kSecAttrAccount as String: key,
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

extension Notification.Name {
    /// 서버가 401: 로그인이 풀렸다 (비밀번호 재발급·계정 삭제·로그아웃)
    static let midifyUnauthorized = Notification.Name("midify.unauthorized")
}

struct APIError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
}

/// 서버 API. 웹(apps/web/src/lib/api.ts)과 같은 엔드포인트를 쓴다.
/// 로그인 세션은 웹과 같은 쿠키(midify_session)를 직접 붙인다. URLSession의 쿠키 저장소는 쓰지 않는다
/// (로그아웃 뒤에 남지 않게: 토큰은 TokenStore 하나만 진실)
struct APIClient: Sendable {
    let base: URL
    let devUser: String?
    let token: String?

    static var current: APIClient {
        let server = Settings.serverURL
        return APIClient(base: server, devUser: Settings.devUser, token: TokenStore.token(for: server))
    }

    func url(_ path: String) -> URL {
        URL(string: path, relativeTo: base)?.absoluteURL ?? base
    }

    /// 요청에 붙일 쿠키 (로그인 세션 + 개발 사용자)
    private var cookieHeader: String? {
        var parts: [String] = []
        if let token { parts.append("midify_session=\(token)") }
        if let devUser { parts.append("midify_dev_user=\(devUser.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? devUser)") }
        return parts.isEmpty ? nil : parts.joined(separator: "; ")
    }

    /// AVPlayer(HLS)가 플레이리스트·세그먼트를 받을 때 같이 보낼 쿠키 (AVURLAssetHTTPCookiesKey)
    var playerCookies: [HTTPCookie] {
        guard let host = base.host else { return [] }
        var list: [(String, String)] = []
        if let token { list.append(("midify_session", token)) }
        if let devUser { list.append(("midify_dev_user", devUser.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? devUser)) }
        return list.compactMap { HTTPCookie(properties: [.name: $0.0, .value: $0.1, .domain: host, .path: "/"]) }
    }

    // MARK: - 요청

    private func request(_ path: String, method: String = "GET", query: [String: String] = [:], json: (any Encodable)? = nil) throws -> URLRequest {
        var comps = URLComponents(url: url(path), resolvingAgainstBaseURL: true)!
        if !query.isEmpty {
            comps.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
            // URLComponents는 '+'를 그대로 두는데 서버(URLSearchParams)는 공백으로 읽는다 → '%2B'로
            // (재생 기록 커서 '…50.123456+09', 검색어 'C++')
            comps.percentEncodedQuery = comps.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        var r = URLRequest(url: comps.url!)
        r.httpMethod = method
        r.timeoutInterval = 30
        r.httpShouldHandleCookies = false
        if let cookieHeader { r.setValue(cookieHeader, forHTTPHeaderField: "Cookie") }
        if let json {
            r.httpBody = try JSONEncoder().encode(json)
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return r
    }

    /// 429(서버의 iTunes 대기열이 꽉 참)는 알려준 시간만큼 기다렸다가 최대 3번 다시 (웹과 같은 규칙).
    /// Task가 취소되면 요청도 취소된다 (검색어가 바뀔 때 → 서버 대기열에서도 빠짐)
    private func send<T: Decodable>(_ r: URLRequest, as _: T.Type) async throws -> T {
        var attempt = 0
        while true {
            let (data, resp): (Data, URLResponse)
            do {
                (data, resp) = try await URLSession.shared.data(for: r)
            } catch {
                // 서버에 못 닿음 → 정말 끊겼는지 /api/health로 확인 (오프라인 듣기로 넘어간다: Core/Offline.swift Net)
                if Net.isNetworkError(error) { Net.report(ok: false) }
                throw error
            }
            guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: "응답 없음") }
            Net.report(ok: !Net.isGateway(http.statusCode))
            // 로그인·비밀번호 변경의 429는 '실패가 잦아 잠깐 막힘'이다: 기다렸다 다시 보내지 않고 서버 메시지를 그대로 보여준다
            let auth = ["/api/auth/login", "/api/me/password"].contains(r.url?.path ?? "")
            if http.statusCode == 429, attempt < 3, !auth {
                attempt += 1
                let wait = Double(http.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 3
                try await Task.sleep(for: .seconds(min(max(wait, 1), 15)))
                continue
            }
            if http.statusCode == 401, r.url?.path != "/api/auth/login" {
                NotificationCenter.default.post(name: .midifyUnauthorized, object: nil)
            }
            guard (200..<300).contains(http.statusCode) else {
                let body = String(decoding: data.prefix(300), as: UTF8.self)
                let msg = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.message ?? body
                throw APIError(status: http.statusCode, message: http.statusCode == 429 && !auth ? "지금 요청이 몰려 있어요. 잠시 후 다시 시도해 주세요" : msg)
            }
            return try JSONDecoder().decode(T.self, from: data)
        }
    }

    private struct ErrorBody: Decodable { let message: String? }
    private struct Ok: Decodable { let ok: Bool }

    private func get<T: Decodable>(_ path: String, _ query: [String: String] = [:], as t: T.Type = T.self) async throws -> T {
        try await send(request(path, query: query), as: t)
    }

    private func call<T: Decodable>(_ method: String, _ path: String, _ body: (any Encodable)? = nil, as t: T.Type = T.self) async throws -> T {
        try await send(request(path, method: method, json: body), as: t)
    }

    // MARK: - 로그인

    struct LoginResult: Decodable { let token: String; let user: Me }
    private struct LoginBody: Encodable { let username: String; let password: String; let client: String }
    func login(username: String, password: String) async throws -> LoginResult {
        try await call("POST", "/api/auth/login", LoginBody(username: username, password: password, client: "midify for Mac"))
    }
    func logout() async throws { _ = try await call("POST", "/api/auth/logout", as: Ok.self) }

    /// 내 비밀번호 바꾸기. 성공하면 다른 기기는 모두 로그아웃되고, 이 기기용 새 세션 토큰이 온다
    private struct PasswordBody: Encodable { let current: String; let next: String; let client: String }
    private struct TokenResult: Decodable { let token: String }
    func changePassword(current: String, next: String) async throws -> String {
        try await call("POST", "/api/me/password", PasswordBody(current: current, next: next, client: "midify for Mac"), as: TokenResult.self).token
    }

    // MARK: - 관리자 (계정 발급)

    func adminUsers() async throws -> [AdminUser] { try await get("/api/admin/users") }
    /// loginToken: 누르면 바로 로그인되는 1회용 링크 토큰 (7일, 웹 lib/loginLink.ts). 예전 서버면 nil
    struct Issued: Decodable { let user: Me; let password: String; let loginToken: String? }
    private struct NewUser: Encodable { let username: String; let name: String? }
    func createUser(username: String, name: String?) async throws -> Issued {
        try await call("POST", "/api/admin/users", NewUser(username: username, name: name))
    }
    struct NewPassword: Decodable { let password: String; let loginToken: String? }
    func resetPassword(userId: Int) async throws -> NewPassword {
        try await call("POST", "/api/admin/users/\(userId)/password", as: NewPassword.self)
    }
    func deleteUser(_ userId: Int) async throws { _ = try await call("DELETE", "/api/admin/users/\(userId)", as: Ok.self) }
    /// 아이디 변경 (발급과 같은 규칙, 서버가 소문자로 바꾼다). 규칙 위반(422)·중복(409)은 이유가 메시지로 온다.
    /// 그 사람의 로그인된 기기와 안 쓴 로그인 링크는 그대로 이어진다
    private struct NewUsername: Encodable { let username: String }
    private struct Renamed: Decodable { let user: Me }
    func renameUser(_ userId: Int, username: String) async throws -> Me {
        try await call("POST", "/api/admin/users/\(userId)/username", NewUsername(username: username), as: Renamed.self).user
    }

    // MARK: - 나

    func me() async throws -> Me { try await get("/api/me") }

    struct MePatch: Encodable {
        struct S: Encodable {
            var autoplay: Bool?
            var chartCountry: String?
            var repeatMode: RepeatMode?
            var youtube: Bool?
            private enum CodingKeys: String, CodingKey {
                case autoplay, chartCountry, youtube
                case repeatMode = "repeat"
            }
        }
        var name: String?
        var settings: S?
    }

    func updateMe(_ patch: MePatch) async throws -> Me { try await call("PATCH", "/api/me", patch) }
    func devUsers() async throws -> [DevUser] { try await get("/api/dev/users") }

    // MARK: - 둘러보기

    func search(_ q: String) async throws -> [Track] { try await get("/api/search", ["q": q]) }
    func home() async throws -> Home { try await get("/api/home") }
    /// 재생 기록: 곡마다 한 줄, 마지막으로 들은 순 (서버 library.ts playHistory).
    /// before: 앞 쪽 응답의 next를 그대로 (µs까지 든 Postgres 시각 글자라 손대지 않는다)
    func history(limit: Int, before: String? = nil) async throws -> HistoryPage {
        var q = ["limit": String(limit)]
        if let before { q["before"] = before }
        return try await get("/api/history", q)
    }
    func chart(_ country: String) async throws -> Chart { try await get("/api/charts/\(country)") }

    // MARK: - 아티스트 · 앨범 (iTunes 카탈로그)

    func links(_ itunesId: Int) async throws -> TrackLinks { try await get("/api/links/\(itunesId)") }
    func artist(_ artistId: Int) async throws -> ArtistPage { try await get("/api/artists/\(artistId)") }
    func album(_ collectionId: Int) async throws -> AlbumPage { try await get("/api/albums/\(collectionId)") }

    // MARK: - 좋아요 · 플레이리스트

    func likes() async throws -> [Track] { try await get("/api/likes") }
    func likeIds() async throws -> [Int] { try await get("/api/likes/ids") }
    func setLike(_ itunesId: Int, _ on: Bool) async throws -> Bool {
        try await call(on ? "PUT" : "DELETE", "/api/likes/\(itunesId)", as: Ok.self).ok
    }

    func playlists() async throws -> [PlaylistInfo] { try await get("/api/playlists") }
    func playlist(_ id: Int) async throws -> PlaylistDetail { try await get("/api/playlists/\(id)") }

    private struct NewPlaylist: Encodable { let name: String; let fromQueue: Bool?; let itunesIds: [Int]? }
    func createPlaylist(name: String, itunesIds: [Int]? = nil, fromQueue: Bool = false) async throws -> PlaylistInfo {
        try await call("POST", "/api/playlists", NewPlaylist(name: name, fromQueue: fromQueue ? true : nil, itunesIds: itunesIds))
    }
    private struct Rename: Encodable { let name: String }
    func renamePlaylist(_ id: Int, name: String) async throws { _ = try await call("PATCH", "/api/playlists/\(id)", Rename(name: name), as: Ok.self) }
    func deletePlaylist(_ id: Int) async throws { _ = try await call("DELETE", "/api/playlists/\(id)", as: Ok.self) }
    private struct Ids: Encodable { let itunesIds: [Int]; let at: Int? }
    private struct Added: Decodable { let added: Int }
    /// at: 이 자리에 끼운다 (빼기 되돌리기). 없으면 맨 뒤에
    func addToPlaylist(_ id: Int, itunesIds: [Int], at: Int? = nil) async throws -> Int {
        try await call("POST", "/api/playlists/\(id)/tracks", Ids(itunesIds: itunesIds, at: at), as: Added.self).added
    }
    func removeFromPlaylist(_ id: Int, index: Int) async throws { _ = try await call("DELETE", "/api/playlists/\(id)/tracks/\(index)", as: Ok.self) }
    private struct Move: Encodable { let from: Int; let to: Int }
    /// 끌어서 순서 바꾸기: from 자리의 곡을 빼서 to 자리에
    func moveInPlaylist(_ id: Int, from: Int, to: Int) async throws {
        _ = try await call("POST", "/api/playlists/\(id)/move", Move(from: from, to: to), as: Ok.self)
    }
    private struct PlayPlaylist: Encodable { let startAt: Int?; let shuffle: Bool? }
    func playPlaylist(_ id: Int, startAt: Int? = nil, shuffle: Bool = false) async throws -> QueueState {
        try await call("POST", "/api/playlists/\(id)/play", PlayPlaylist(startAt: startAt, shuffle: shuffle ? true : nil))
    }

    // MARK: - 큐

    func queue() async throws -> QueueState { try await get("/api/queue") }

    private struct AddItems: Encodable { let itunesIds: [Int]; let mode: String; let after: Int?; let startAt: Int?; let shuffle: Bool? }
    /// mode: replace | append | next. shuffle(replace만): 셔플을 켜고(true)/끄고(false) 재생, nil이면 지금 셔플 상태대로
    func addToQueue(_ itunesIds: [Int], mode: String, after: Int? = nil, startAt: Int? = nil, shuffle: Bool? = nil) async throws -> QueueState {
        try await call("POST", "/api/queue/items", AddItems(itunesIds: itunesIds, mode: mode, after: after, startAt: startAt, shuffle: shuffle))
    }
    private struct ShuffleBody: Encodable { let on: Bool }
    /// 셔플 켜기/끄기: 지금 곡은 그대로 두고 나머지 순서만 (끄면 원래 순서로, 지금 곡 자리부터)
    func setShuffle(_ on: Bool) async throws -> QueueState { try await call("POST", "/api/queue/shuffle", ShuffleBody(on: on)) }
    func removeFromQueue(index: Int, version: Int) async throws -> QueueState {
        try await send(request("/api/queue/items/\(index)", method: "DELETE", query: ["version": String(version)]), as: QueueState.self)
    }
    func clearQueue() async throws -> QueueState { try await call("POST", "/api/queue/clear") }
    private struct QueueMove: Encodable { let version: Int; let from: Int; let to: Int }
    /// 끌어서 순서 바꾸기 (큐 인덱스). 그새 큐가 바뀌었으면 409
    func moveInQueue(from: Int, to: Int, version: Int) async throws -> QueueState {
        try await call("POST", "/api/queue/move", QueueMove(version: version, from: from, to: to))
    }

    private struct CursorBody: Encodable { let version: Int; let index: Int; let positionSec: Double }
    /// 오래된 version이면 false (그새 큐가 바뀜)
    func putCursor(version: Int, index: Int, position: Double) async throws -> Bool {
        try await call("PUT", "/api/queue/cursor", CursorBody(version: version, index: index, positionSec: max(0, position)), as: Ok.self).ok
    }

    struct Autofill: Decodable { let added: Int; let state: QueueState }
    func autofill() async throws -> Autofill { try await call("POST", "/api/queue/autofill") }

    // MARK: - 곡

    func lyrics(_ trackId: Int) async throws -> Lyrics { try await get("/api/tracks/\(trackId)/lyrics") }
    private struct Retried: Decodable {}
    func retry(_ trackId: Int) async throws { _ = try await call("POST", "/api/tracks/\(trackId)/retry", as: Retried.self) }

    private struct PlayBody: Encodable { let trackId: Int; let prevTrackId: Int?; let listenedSec: Double; let completed: Bool; let playedAt: String? }
    private struct Recorded: Decodable { let recorded: Bool }
    /// playedAt: 들은 때 (오프라인에서 모아 둔 기록을 나중에 보낼 때. 서버는 60일 안만 받고 같은 때는 한 번만 남긴다)
    @discardableResult
    func postPlay(_ p: PlayReport, prevTrackId: Int?, playedAt: String? = nil) async throws -> Bool {
        let body = PlayBody(trackId: p.trackId, prevTrackId: prevTrackId, listenedSec: p.listenedSec, completed: p.completed, playedAt: playedAt)
        return try await call("POST", "/api/plays", body, as: Recorded.self).recorded
    }

    // MARK: - 오프라인 저장 (apps/server/src/routes/offline.ts)

    private struct OfflineAsk: Encodable { let itunesIds: [Int]; let ingest: Bool }
    /// 곡들의 준비 상태 (ingest면 아직 없는 곡을 서버가 받기 시작한다)
    func offlineTracks(_ itunesIds: [Int], ingest: Bool) async throws -> [OfflineTrack] {
        try await call("POST", "/api/offline/tracks", OfflineAsk(itunesIds: itunesIds, ingest: ingest))
    }

    /// 로그인이 필요한 파일 그대로 (HLS 플레이리스트·조각: 곡 앞뒤 무음 재기, Core/Silence.swift)
    func bytes(_ path: String) async throws -> Data {
        let (data, resp) = try await URLSession.shared.data(for: try request(path))
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            throw APIError(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, message: "파일을 받지 못했어요")
        }
        return data
    }

    /// 바이트 범위 요청(앞 2바이트)에 서버가 답한 상태 코드: 206 = 범위를 안다 · 200 = 모르는 예전 서버. 못 닿으면 nil.
    /// 응답 머리만 보고 끊는다 (200이면 몸통이 곡 전체라서)
    func rangeStatus(_ path: String) async -> Int? {
        guard var r = try? request(path) else { return nil }
        r.setValue("bytes=0-1", forHTTPHeaderField: "Range")
        r.timeoutInterval = 15
        guard let (bytes, resp) = try? await URLSession.shared.bytes(for: r) else { return nil }
        bytes.task.cancel()
        return (resp as? HTTPURLResponse)?.statusCode
    }

    /// 곡 파일(m4a 하나)을 임시 파일로 받는다. 준비 전(404)·게이트웨이 오류 페이지는 곡으로 남기지 않게 상태·형식을 확인한다
    func downloadOffline(_ trackId: Int) async throws -> (file: URL, rev: Int?) {
        var r = try request("/api/offline/tracks/\(trackId)/file")
        r.timeoutInterval = 120
        let tmp: URL, resp: URLResponse
        do {
            (tmp, resp) = try await URLSession.shared.download(for: r)
        } catch {
            if Net.isNetworkError(error) { Net.report(ok: false) }
            throw error
        }
        guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: "응답 없음") }
        Net.report(ok: !Net.isGateway(http.statusCode))
        guard http.statusCode == 200, http.mimeType == "audio/mp4" else {
            try? FileManager.default.removeItem(at: tmp)
            throw APIError(status: http.statusCode == 200 ? 415 : http.statusCode, message: "곡 파일을 받지 못했어요")
        }
        return (tmp, Int(http.value(forHTTPHeaderField: "x-midify-rev") ?? ""))
    }
}

/// POST /api/offline/tracks 한 줄: 곡 요약 + 서버 준비 상태 + 음원 버전
struct OfflineTrack: Decodable, Sendable {
    let trackId: Int
    let itunesId: Int
    var source: String? = nil
    let title: String
    let artist: String
    let album: String?
    let durationMs: Int?
    let artworkUrl: String?
    let status: String
    let rev: Int
    let error: String?
    var loudnessDb: Double? = nil
}

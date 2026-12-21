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
    /// 서버가 준 말 (한국어) 또는 앱이 만든 오류의 문구
    let message: String
    /// 서버가 준 오류 코드 (error). 아는 코드면 앱이 번역한 문구를 보여 주고, 모르면 message 그대로.
    /// 한국어는 늘 message 그대로 (서버가 한국어로 준다. 기다릴 초처럼 더 자세할 때가 있다: 웹 lib/i18n.ts의 serverMessage와 같은 규칙)
    var code: ServerError? = nil
    var errorDescription: String? { Language.current == .ko ? message : code?.text ?? message }
}

/// 서버의 오류 코드 (apps/server/src/routes/*.ts의 error)
enum ServerError: String, Sendable {
    case badUsername = "bad_username"
    case exists
    case selfDelete = "self"
    case lastAdmin = "last_admin"
    case samePassword = "same_password"
    case badPassword = "bad_password"
    case badCredentials = "bad_credentials"
    case badLink = "bad_link"
    /// 같은 코드를 여러 곳이 다른 뜻으로 쓴다 → 주소로 가른다 (init(_:path:))
    case noAccount, loginBlocked, busy
    /// 코드 없이 짧은 영어만 오는 것 (init(plain:))
    case gone, emptyPlaylist, notReady, adminOnly

    init?(_ code: String?, path: String) {
        switch code {
        // QR 로그인(/api/auth/qr)의 429는 '요청이 몰림'이다: 로그인 실패가 잦아 막힌 게 아니다
        case "rate_limited": self = APIClient.loginBlockPaths.contains(path) ? .loginBlocked : .busy
        case "not_found":
            guard path.hasPrefix("/api/admin/") else { return nil }
            self = .noAccount
        case let c?: self.init(rawValue: c)
        case nil: return nil
        }
    }

    /// 서버가 문장 없이 'not found'처럼 영어 낱말만 보낸 답 (웹 lib/i18n.ts의 SERVER_TEXT와 같은 표)
    init?(plain body: String) {
        switch body {
        case "not found", "track not found", "bad index": self = .gone
        case "empty playlist": self = .emptyPlaylist
        case "not ready": self = .notReady
        case "forbidden": self = .adminOnly
        default: return nil
        }
    }

    var text: String {
        switch self {
        case .gone: String(localized: "이미 없어졌거나 찾을 수 없어요")
        case .emptyPlaylist: String(localized: "플레이리스트가 비어 있어요")
        case .notReady: String(localized: "아직 준비되지 않았어요")
        case .adminOnly: String(localized: "관리자만 할 수 있어요")
        case .badUsername: String(localized: "아이디는 영문 소문자·숫자·. _ - 로 2~32자")
        case .exists: String(localized: "이미 있는 아이디예요")
        case .selfDelete: String(localized: "내 계정은 지울 수 없어요")
        case .lastAdmin: String(localized: "마지막 관리자는 지울 수 없어요")
        case .samePassword: String(localized: "지금과 다른 비밀번호를 정해 주세요")
        case .badPassword: String(localized: "지금 비밀번호가 맞지 않아요")
        case .badCredentials: String(localized: "아이디나 비밀번호가 맞지 않아요")
        case .badLink: String(localized: "로그인 링크가 만료됐거나 이미 쓰였어요. 받은 아이디·비밀번호로 들어와 주세요")
        case .noAccount: String(localized: "없는 계정이에요")
        case .loginBlocked: String(localized: "로그인 시도가 너무 많아요. 잠시 후 다시 해 주세요")
        case .busy: String(localized: "지금 요청이 몰려 있어요. 잠시 후 다시 시도해 주세요")
        }
    }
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

    /// 429가 '실패가 잦아 잠깐 막힘'인 곳 (로그인·비밀번호 변경)
    static let loginBlockPaths: Set<String> = ["/api/auth/login", "/api/me/password"]
    /// 429면 기다렸다 다시 보내지 않고 바로 알리는 곳: 로그인·비밀번호 변경, QR 로그인 (QR은 1분을 기다려야 해서 화면이 멈춰 보인다)
    static let noRetryPaths: Set<String> = loginBlockPaths.union(["/api/auth/qr", "/api/auth/qr/poll"])
    /// 401이어도 '로그인이 풀렸다'가 아닌 곳 (아직 로그인 전: 로그인 화면이 부른다)
    static let preLoginPaths: Set<String> = ["/api/auth/login", "/api/auth/qr", "/api/auth/qr/poll"]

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
            guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: String(localized: "응답 없음")) }
            Net.report(ok: !Net.isGateway(http.statusCode))
            // 로그인·비밀번호 변경의 429는 '실패가 잦아 잠깐 막힘'이다: 기다렸다 다시 보내지 않고 서버 메시지를 그대로 보여준다 (QR 로그인도 바로)
            let path = r.url?.path ?? ""
            let auth = Self.noRetryPaths.contains(path)
            if http.statusCode == 429, attempt < 3, !auth {
                attempt += 1
                let wait = Double(http.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 3
                try await Task.sleep(for: .seconds(min(max(wait, 1), 15)))
                continue
            }
            if http.statusCode == 401, !Self.preLoginPaths.contains(path) {
                NotificationCenter.default.post(name: .midifyUnauthorized, object: nil)
            }
            guard (200..<300).contains(http.statusCode) else {
                let body = String(decoding: data.prefix(300), as: UTF8.self)
                let err = try? JSONDecoder().decode(ErrorBody.self, from: data)
                // 429는 코드가 없어도(서버 앞단이 준 것) 같은 말로
                let blocked = Self.loginBlockPaths.contains(path)
                let code = ServerError(err?.error ?? (http.statusCode == 429 && !blocked ? "rate_limited" : nil), path: path) ?? ServerError(plain: body)
                throw APIError(status: http.statusCode, message: err?.message ?? code?.text ?? body, code: code)
            }
            return try JSONDecoder().decode(T.self, from: data)
        }
    }

    private struct ErrorBody: Decodable { let error: String?; let message: String? }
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

    // MARK: - QR로 PC 로그인 (Steam처럼: 휴대폰 앱이 '나 → PC 로그인'에서 승인)

    /// QR 만들기 (로그인 없이). 너무 자주 만들면 429 (지금 요청이 몰려 있어요)
    func qrStart() async throws -> QrStart { try await call("POST", "/api/auth/qr") }
    private struct QrPollBody: Encodable { let secret: String; let client: String }
    /// 휴대폰 승인 기다리기: 늘 200 (pending · gone · approved + token)
    func qrPoll(secret: String) async throws -> QrPoll {
        try await call("POST", "/api/auth/qr/poll", QrPollBody(secret: secret, client: "midify for Mac"))
    }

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

    // MARK: - 플레이리스트 공유 · 팔로우 (링크 = <서버>/s/토큰)

    private struct ShareResult: Decodable { let shareToken: String }
    /// 공유 링크 만들기 (이미 있으면 그 토큰 그대로)
    func sharePlaylist(_ id: Int) async throws -> String {
        try await call("POST", "/api/playlists/\(id)/share", as: ShareResult.self).shareToken
    }
    /// 공유 끊기: 링크가 더는 안 열리고 팔로우한 사람들 보관함에서도 빠진다
    func unsharePlaylist(_ id: Int) async throws { _ = try await call("DELETE", "/api/playlists/\(id)/share", as: Ok.self) }
    func followed() async throws -> [SharedPlaylistInfo] { try await get("/api/followed") }
    /// 공유 링크의 플레이리스트. 끊겼거나 지워졌으면 404
    func shared(_ token: String) async throws -> SharedPlaylist { try await get("/api/shared/\(token)") }
    /// 팔로우하기·그만두기 (내 플레이리스트면 400)
    func setFollow(_ token: String, _ on: Bool) async throws {
        _ = try await call(on ? "PUT" : "DELETE", "/api/shared/\(token)/follow", as: Ok.self)
    }
    /// 내 플레이리스트로 복사 → 새로 생긴 내 플레이리스트
    func copyShared(_ token: String) async throws -> PlaylistInfo { try await call("POST", "/api/shared/\(token)/copy") }
    /// 공유 플레이리스트 재생 (만든 사람의 '나만 보기' 올린 곡도 이 링크로는 들린다)
    func playShared(_ token: String, startAt: Int? = nil, shuffle: Bool = false) async throws -> QueueState {
        try await call("POST", "/api/shared/\(token)/play", PlayPlaylist(startAt: startAt, shuffle: shuffle ? true : nil))
    }

    /// 공유 링크 주소 (웹과 같은 /s/토큰: 휴대폰·브라우저에서도 열린다)
    func shareURL(_ token: String) -> URL { url("/s/\(token)") }

    // MARK: - 올린 곡 (서버 routes/uploads.ts)

    func uploadConfig() async throws -> UploadConfig { try await get("/api/uploads/config") }
    func uploads() async throws -> [UploadInfo] { try await get("/api/uploads") }

    struct UploadPatch: Encodable {
        var title: String?
        var artist: String?
        var album: String?
        var isPublic: Bool?
    }
    func updateUpload(_ id: Int, _ patch: UploadPatch) async throws -> UploadInfo { try await call("PATCH", "/api/uploads/\(id)", patch) }
    func deleteUpload(_ id: Int) async throws { _ = try await call("DELETE", "/api/uploads/\(id)", as: Ok.self) }

    /// 파일 하나 올리기 (multipart: file + public). progress는 보낸 비율 0~1 (다 보내면 서버가 확인하는 동안 1).
    /// send()를 거치지 않는다: 429에 파일을 다시 보내지 않고, 큰 파일이라 기다리는 시간도 길게.
    /// 본문은 임시 파일로 만들어 그대로 보낸다 (90MB를 메모리에 올리지 않게)
    func upload(_ file: URL, isPublic: Bool, progress: @escaping @Sendable (Double) -> Void) async throws -> UploadInfo {
        let boundary = "midify-\(UUID().uuidString)"
        let body = try await Task.detached(priority: .userInitiated) {
            try Self.multipartFile(file, isPublic: isPublic, boundary: boundary)
        }.value
        defer { try? FileManager.default.removeItem(at: body) }
        var r = try request("/api/uploads", method: "POST")
        r.timeoutInterval = 180
        r.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        let data: Data, resp: URLResponse
        do {
            (data, resp) = try await URLSession.shared.upload(for: r, fromFile: body, delegate: UploadProgress(progress))
        } catch {
            if Net.isNetworkError(error) { Net.report(ok: false) }
            throw error
        }
        guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: String(localized: "응답 없음")) }
        Net.report(ok: !Net.isGateway(http.statusCode))
        if http.statusCode == 401 { NotificationCenter.default.post(name: .midifyUnauthorized, object: nil) }
        guard (200..<300).contains(http.statusCode) else {
            let err = try? JSONDecoder().decode(ErrorBody.self, from: data)
            let fallback = http.statusCode == 413 ? String(localized: "파일이 너무 커요") : String(decoding: data.prefix(300), as: UTF8.self)
            throw APIError(status: http.statusCode, message: err?.message ?? fallback)
        }
        return try JSONDecoder().decode(UploadInfo.self, from: data)
    }

    /// multipart 본문을 임시 파일로: 머리 · 파일 내용(1MB씩 옮겨 적기) · 공개 범위 · 끝
    private static func multipartFile(_ file: URL, isPublic: Bool, boundary: String) throws -> URL {
        let out = FileManager.default.temporaryDirectory.appending(path: "midify-upload-\(UUID().uuidString)")
        guard FileManager.default.createFile(atPath: out.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
        let w = try FileHandle(forWritingTo: out)
        defer { try? w.close() }
        let r = try FileHandle(forReadingFrom: file)
        defer { try? r.close() }
        // 파일 이름의 따옴표·줄바꿈은 머리를 깨뜨린다. 맥은 한글 이름을 자모로 풀어(NFD) 주니 합쳐서 (서버가 이름을 제목으로 쓴다)
        let name = file.lastPathComponent.precomposedStringWithCanonicalMapping.replacingOccurrences(of: "\"", with: "'").replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: "\n", with: " ")
        try w.write(contentsOf: Data((
            "--\(boundary)\r\n" +
            "Content-Disposition: form-data; name=\"public\"\r\n\r\n\(isPublic ? "true" : "false")\r\n" +
            "--\(boundary)\r\n" +
            "Content-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\n" +
            "Content-Type: application/octet-stream\r\n\r\n").utf8))
        while let chunk = try r.read(upToCount: 1 << 20), !chunk.isEmpty {
            try w.write(contentsOf: chunk)
        }
        try w.write(contentsOf: Data("\r\n--\(boundary)--\r\n".utf8))
        return out
    }

    /// 서버에서 오는 그림 (올린 곡의 커버: /hls/tracks/…/cover.jpg)은 로그인 쿠키가 있어야 받는다.
    /// 다른 곳(iTunes·YouTube 그림)엔 세션을 보내지 않는다
    func imageRequest(_ url: URL) -> URLRequest {
        var r = URLRequest(url: url)
        if TokenStore.origin(url) == TokenStore.origin(base), let cookieHeader {
            r.httpShouldHandleCookies = false
            r.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
        }
        return r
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
            throw APIError(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, message: String(localized: "파일을 받지 못했어요"))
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
        guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: String(localized: "응답 없음")) }
        Net.report(ok: !Net.isGateway(http.statusCode))
        guard http.statusCode == 200, http.mimeType == "audio/mp4" else {
            try? FileManager.default.removeItem(at: tmp)
            throw APIError(status: http.statusCode == 200 ? 415 : http.statusCode, message: String(localized: "곡 파일을 받지 못했어요"))
        }
        return (tmp, Int(http.value(forHTTPHeaderField: "x-midify-rev") ?? ""))
    }
}

/// 올리기 진행률 (보낸 바이트 / 전체). 이 요청 하나에만 붙는 대리자
private final class UploadProgress: NSObject, URLSessionTaskDelegate, Sendable {
    let report: @Sendable (Double) -> Void
    init(_ report: @escaping @Sendable (Double) -> Void) { self.report = report }
    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        report(min(1, Double(totalBytesSent) / Double(totalBytesExpectedToSend)))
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

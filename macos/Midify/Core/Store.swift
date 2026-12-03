import AppKit
import Foundation
import Observation
import SwiftUI

enum Route: Hashable {
    case home, search, trending, library, liked, queue, admin
    case playlist(Int)

    /// 사이드바 목록에 있는 화면 (재생 목록·관리는 다른 데서 연다)
    var inSidebar: Bool {
        switch self {
        case .home, .search, .trending, .library, .liked, .playlist: true
        case .queue, .admin: false
        }
    }
}

enum Panel: String { case queue, lyrics }

struct Toast: Identifiable, Equatable {
    let id = UUID()
    let text: String
    let isError: Bool
}

/// 확인 창·이름 입력 창 (웹의 askText / askConfirm)
struct Prompt: Identifiable {
    enum Kind { case text(initial: String, placeholder: String), confirm(danger: Bool) }
    let id = UUID()
    let kind: Kind
    let title: String
    let message: String?
    let confirm: String
    let resume: @MainActor (String?) -> Void

    var isDanger: Bool {
        if case .confirm(let d) = kind { return d }
        return false
    }
}

/// 앱 전체 상태 (웹의 lib/library.ts + lib/queue.ts + lib/ui.ts).
/// 창과 메뉴바가 같이 쓴다. 서버가 진실: 바꾸는 동작은 서버 응답으로 바로 반영한다.
@MainActor
@Observable
final class AppStore {
    let engine: PlayerEngine
    /// 자동 업데이트 (설정 · 메뉴바에서 보여 준다)
    let updater = Updater()

    var me: Me? {
        // 반복은 엔진이 실행한다 (웹 app.tsx의 engine.setRepeat effect와 같은 자리)
        didSet { engine.repeatMode = me?.settings.repeatMode ?? .off }
    }
    /// 로그인 화면을 보여야 함 (서버가 401)
    var needsLogin = false
    /// 첫 /api/me 응답을 받았음 (그 전엔 로그인 화면·본 화면 어느 쪽도 섣불리 보이지 않게)
    var authChecked = false
    var likedIds: Set<Int> = []
    var playlists: [PlaylistInfo] = []

    // 화면
    var route: Route = .home
    private(set) var history: [Route] = []
    var panel: Panel? {
        didSet { UserDefaults.standard.set(panel?.rawValue ?? "", forKey: "midify.panel") }
    }
    var showNow = false
    /// 재생 위치 막대를 끄는 중이면 놓았을 때 갈 위치(초, 가사 줄에 붙인 값). 가사가 이 줄로 따라간다 (웹 player/scrub.ts)
    var scrubTarget: Double?
    /// 지금 떠 있는 싱크 가사 화면들의 줄 시각 (LyricsView가 보일 때 등록, 사라지면 지움). 막대가 여기에 붙는다.
    /// 막대가 끌기 시작할 때만 읽으므로 화면을 다시 그리게 하지 않는다
    @ObservationIgnored var lyricTimes: [UUID: [Double]] = [:]
    var visibleLyricTimes: [Double] { lyricTimes.values.first { !$0.isEmpty } ?? [] }
    /// 키보드 단축키 창 (도움말 › 키보드 단축키, ⌘/)
    var showShortcuts = false
    var toasts: [Toast] = []
    var prompt: Prompt?
    /// 서버 데이터가 바뀌었음 (보고 있는 화면이 다시 불러온다)
    private(set) var revision = 0

    // 화면 상태 (웹에선 URL 검색 파라미터) — 다른 화면에 갔다 와도 그대로
    var searchText = ""
    var chartCountry: String?

    // 라이브 표시 (설정에서 끄고 켬)
    var liveMenuBar = UserDefaults.standard.object(forKey: "midify.liveMenuBar") as? Bool ?? true {
        didSet { UserDefaults.standard.set(liveMenuBar, forKey: "midify.liveMenuBar") }
    }
    var notchIsland = UserDefaults.standard.object(forKey: "midify.notchIsland") as? Bool ?? true {
        didSet { UserDefaults.standard.set(notchIsland, forKey: "midify.notchIsland") }
    }
    /// 메인 창 열기 (창을 닫아도 메뉴바·노치에서 다시 연다)
    @ObservationIgnored var openMainWindow: (() -> Void)?
    /// 설정 창 열기 (SwiftUI openSettings. RootView가 채운다)
    @ObservationIgnored var openSettingsWindow: (() -> Void)?

    func showMainWindow(now: Bool = false) {
        // 창을 닫으면 Dock에서 빠진다 (AppDelegate) → 다시 열 땐 Dock·메뉴 막대를 먼저 되살린다
        if NSApp.activationPolicy() != .regular { NSApp.setActivationPolicy(.regular) }
        openMainWindow?()
        NSApp.activate()
        if now { showNow = true }
    }

    init(engine: PlayerEngine) {
        self.engine = engine
        panel = Panel(rawValue: UserDefaults.standard.string(forKey: "midify.panel") ?? "")
        engine.onPlayRecorded = { [weak self] in self?.touch() }
        updater.onReady = { [weak self] v in self?.toast("새 버전 v\(v)을 받아 뒀어요 · 앱을 끌 때 설치돼요") }
        // 어떤 요청이든 401이면 (재발급·삭제로 로그인이 풀림) 로그인 화면으로
        NotificationCenter.default.addObserver(forName: .midifyUnauthorized, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.sessionExpired() }
        }
    }

    func bootstrap() async {
        do {
            me = try await APIClient.current.me()
        } catch let e as APIError where e.status == 401 {
            authChecked = true
            return sessionExpired()
        } catch {
            toastError(error) // 서버에 못 붙음: 본 화면은 그대로 (다시 붙으면 폴링이 살아남)
        }
        authChecked = true
        async let b: Void = loadLikes()
        async let c: Void = loadPlaylists()
        _ = await (b, c)
    }

    /// 서버 데이터가 바뀜 → 보고 있는 화면 갱신
    func touch() { revision += 1 }

    // MARK: - 이동

    func go(_ r: Route) {
        showNow = false
        guard r != route else { return }
        history.append(route)
        if history.count > 50 { history.removeFirst() }
        route = r
    }

    /// 뒤로 갈 곳: 크게 보기가 떠 있으면 그걸 닫는 게 뒤로
    var canGoBack: Bool { showNow || !history.isEmpty }

    func back() {
        if showNow {
            showNow = false
            return
        }
        guard let r = history.popLast() else { return }
        route = r
    }

    // MARK: - 알림 · 확인 창

    func toast(_ text: String, error: Bool = false) {
        let t = Toast(text: text, isError: error)
        withAnimation(.easeOut(duration: 0.18)) { toasts.append(t) }
        // 보이스오버: 알림은 눈으로만 보이므로 읽어 준다 (웹의 role=status / alert)
        var msg = AttributedString(text)
        msg.accessibilitySpeechAnnouncementPriority = error ? .high : .default
        AccessibilityNotification.Announcement(msg).post()
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(error ? 4 : 2.6))
            withAnimation(.easeIn(duration: 0.18)) { self?.toasts.removeAll { $0.id == t.id } }
        }
    }

    func toastError(_ e: Error, prefix: String = "") {
        if e is CancellationError || (e as? URLError)?.code == .cancelled { return }
        toast(prefix + e.localizedDescription, error: true)
    }

    func askText(_ title: String, initial: String = "", placeholder: String = "이름", confirm: String) async -> String? {
        await withCheckedContinuation { c in
            prompt = Prompt(kind: .text(initial: initial, placeholder: placeholder), title: title, message: nil, confirm: confirm) { c.resume(returning: $0) }
        }
    }

    func askConfirm(_ title: String, message: String, confirm: String, danger: Bool = false) async -> Bool {
        await withCheckedContinuation { c in
            prompt = Prompt(kind: .confirm(danger: danger), title: title, message: message, confirm: confirm) { c.resume(returning: $0 != nil) }
        }
    }

    // MARK: - 나

    func loadMe() async {
        do { me = try await APIClient.current.me() } catch { toastError(error) }
    }

    // MARK: - 로그인 (관리자가 발급한 아이디·비밀번호)

    /// 이 서버에 로그인 세션이 있음 (개발 쿠키로만 들어온 게 아니라)
    var hasSession: Bool { TokenStore.token(for: Settings.serverURL) != nil }

    /// 성공하면 nil, 실패하면 보여줄 메시지
    /// onSuccess: 로그인은 됐고 앱으로 넘어가기 직전 (첫 화면의 퇴장 연출)
    func login(server: String, username: String, password: String, onSuccess: @MainActor () async -> Void = {}) async -> String? {
        let s = server.trimmingCharacters(in: .whitespaces)
        guard let url = URL(string: s), url.scheme == "http" || url.scheme == "https", url.host != nil else {
            return "서버 주소를 확인해 주세요 (예: https://music.example.com)"
        }
        do {
            let r = try await APIClient(base: url, devUser: nil, token: nil).login(username: username, password: password)
            UserDefaults.standard.set(s, forKey: Settings.serverKey)
            TokenStore.save(r.token, for: url)
            await onSuccess()
            await restart()
            return nil
        } catch let e as APIError {
            return e.status == 0 ? "서버에 연결할 수 없어요" : e.message
        } catch {
            return "서버에 연결할 수 없어요 (\(error.localizedDescription))"
        }
    }

    /// 내 비밀번호 바꾸기 (웹 설정과 같은 규칙). 성공하면 nil, 실패하면 보여줄 메시지.
    /// 서버가 기존 세션을 모두 끊고 새 토큰을 주므로, 저장하고 재생 중인 스트림도 새 쿠키로 다시 연다
    func changePassword(current: String, next: String) async -> String? {
        do {
            let token = try await APIClient.current.changePassword(current: current, next: next)
            TokenStore.save(token, for: Settings.serverURL)
            engine.reloadStream()
            return nil
        } catch let e as APIError {
            return e.status == 0 ? "서버에 연결할 수 없어요" : e.message
        } catch {
            return "서버에 연결할 수 없어요 (\(error.localizedDescription))"
        }
    }

    func logout() async {
        try? await APIClient.current.logout()
        TokenStore.delete(for: Settings.serverURL)
        sessionExpired()
    }

    /// 로그인이 풀렸다: 재생·폴링을 멈추고 이 사람의 상태를 모두 비운 뒤 로그인 화면
    func sessionExpired() {
        guard !needsLogin else { return }
        TokenStore.delete(for: Settings.serverURL)
        clearState()
        engine.suspend()
        needsLogin = true
    }

    private func clearState() {
        ResponseCache.values = [:]
        searchText = ""
        chartCountry = nil
        me = nil
        likedIds = []
        playlists = []
        history = []
        route = .home
        showNow = false
        prompt = nil
    }

    /// 로그인·사용자 전환·서버 변경 뒤: 엔진과 상태를 새로 (웹은 페이지를 통째로 새로 고침)
    func restart() async {
        engine.reset()
        clearState()
        needsLogin = false
        await bootstrap()
        touch()
    }

    var repeatMode: RepeatMode { me?.settings.repeatMode ?? .off }
    var autoplayOn: Bool { me?.settings.autoplay ?? true }

    /// 반복 모드: 화면·엔진에 바로 반영하고(낙관적) 서버에 저장 (기기 간 공유)
    func setRepeat(_ mode: RepeatMode) async {
        me?.settings.repeatMode = mode
        toast(mode == .one ? "한 곡 반복" : mode == .all ? "전체 반복" : "반복 끔")
        await saveSettings(.init(repeatMode: mode))
    }

    /// 자동 재생 (끄면 큐·플레이리스트만 재생하고 멈춘다)
    func setAutoplay(_ on: Bool) async {
        me?.settings.autoplay = on
        toast(on ? "자동 재생 켬: 큐가 끝나면 어울리는 곡을 이어서" : "자동 재생 끔: 큐(플레이리스트)만 재생")
        await saveSettings(.init(autoplay: on))
    }

    private func saveSettings(_ s: APIClient.MePatch.S) async {
        do {
            me = try await APIClient.current.updateMe(.init(settings: s))
            touch()
        } catch {
            toastError(error)
            await loadMe() // 낙관적으로 바꾼 걸 서버 값으로 되돌린다
        }
    }

    func updateMe(name: String? = nil, autoplay: Bool? = nil, chartCountry: String? = nil) async {
        let s = (autoplay != nil || chartCountry != nil) ? APIClient.MePatch.S(autoplay: autoplay, chartCountry: chartCountry) : nil
        do {
            me = try await APIClient.current.updateMe(.init(name: name, settings: s))
            touch()
        } catch { toastError(error) }
    }

    /// 개발: 다른 사용자로 (웹은 페이지를 통째로 새로 고침 → 여기선 엔진·상태를 모두 초기화)
    func switchUser(_ identity: String) async {
        let v = identity.trimmingCharacters(in: .whitespaces)
        guard v.range(of: #"^[\p{L}\p{N}@._+-]{1,64}$"#, options: .regularExpression) != nil else { return }
        UserDefaults.standard.set(v, forKey: Settings.devUserKey)
        await restart()
    }

    // MARK: - 좋아요

    func loadLikes() async {
        if let ids = try? await APIClient.current.likeIds() { likedIds = Set(ids) }
    }

    func isLiked(_ itunesId: Int) -> Bool { likedIds.contains(itunesId) }

    func toggleLike(_ itunesId: Int) async {
        let liked = isLiked(itunesId)
        // 낙관적 반영: 하트가 바로 바뀐다
        if liked { likedIds.remove(itunesId) } else { likedIds.insert(itunesId) }
        do {
            let ok = try await APIClient.current.setLike(itunesId, !liked)
            if !ok { throw APIError(status: 404, message: "곡 정보를 찾지 못했어요") }
            touch()
        } catch {
            toastError(error)
        }
        await loadLikes()
    }

    // MARK: - 플레이리스트

    func loadPlaylists() async {
        if let pls = try? await APIClient.current.playlists() { playlists = pls }
    }

    private func refreshLibrary() async {
        await loadPlaylists()
        touch()
    }

    @discardableResult
    func createPlaylist(itunesIds: [Int]? = nil, fromQueue: Bool = false) async -> PlaylistInfo? {
        guard let name = await askText("새 플레이리스트", confirm: "만들기")?.trimmingCharacters(in: .whitespaces), !name.isEmpty else { return nil }
        do {
            let pl = try await APIClient.current.createPlaylist(name: name, itunesIds: itunesIds, fromQueue: fromQueue)
            await refreshLibrary()
            toast("'\(pl.name)' 만들었어요\(pl.count > 0 ? " · \(pl.count)곡" : "")")
            return pl
        } catch {
            toastError(error)
            return nil
        }
    }

    func addToPlaylist(_ pl: PlaylistInfo, itunesIds: [Int]) async {
        do {
            let added = try await APIClient.current.addToPlaylist(pl.id, itunesIds: itunesIds)
            await refreshLibrary()
            toast(added > 0 ? "'\(pl.name)'에 추가했어요" : "이미 '\(pl.name)'에 있어요")
        } catch { toastError(error) }
    }

    func renamePlaylist(id: Int, name current: String) async {
        guard let name = await askText("이름 바꾸기", initial: current, confirm: "저장")?.trimmingCharacters(in: .whitespaces),
              !name.isEmpty, name != current else { return }
        do {
            try await APIClient.current.renamePlaylist(id, name: name)
            await refreshLibrary()
        } catch { toastError(error) }
    }

    func deletePlaylist(id: Int, name: String) async -> Bool {
        guard await askConfirm("'\(name)' 삭제", message: "플레이리스트만 지워지고 곡은 그대로 남아요.", confirm: "삭제", danger: true) else { return false }
        do {
            try await APIClient.current.deletePlaylist(id)
            await refreshLibrary()
            return true
        } catch {
            toastError(error)
            return false
        }
    }

    func removeFromPlaylist(id: Int, index: Int) async {
        do {
            try await APIClient.current.removeFromPlaylist(id, index: index)
            await refreshLibrary()
        } catch { toastError(error) }
    }

    // MARK: - 큐 (웹 lib/queue.ts)

    /// 목록에서 곡을 눌렀을 때: 큐를 그 목록으로 바꾸고 누른 곡부터
    /// shuffle: 셔플을 켜고(true)/끄고(false) 재생, nil이면 지금 셔플 상태대로 (셔플 중이면 누른 곡부터, 나머지는 섞어서)
    func playTracks(_ itunesIds: [Int], startAt: Int? = nil, shuffle: Bool? = nil) async {
        guard !itunesIds.isEmpty else { return }
        do {
            let state = try await APIClient.current.addToQueue(itunesIds, mode: "replace", startAt: startAt, shuffle: shuffle)
            engine.setQueue(state, play: true, startIndex: state.cursorIndex)
        } catch { toastError(error, prefix: "재생 못 함: ") }
    }

    func playPlaylist(_ id: Int, startAt: Int? = nil, shuffle: Bool = false) async {
        do {
            let state = try await APIClient.current.playPlaylist(id, startAt: startAt, shuffle: shuffle)
            engine.setQueue(state, play: true, startIndex: state.cursorIndex)
        } catch { toastError(error, prefix: "재생 못 함: ") }
    }

    /// next: 지금 곡 바로 뒤에 / append: 큐 끝에
    func enqueue(_ itunesIds: [Int], mode: String) async {
        do {
            let after = mode == "next" && engine.currentIndex >= 0 ? engine.currentIndex : nil
            let state = try await APIClient.current.addToQueue(itunesIds, mode: mode, after: after)
            engine.setQueue(state)
            let n = itunesIds.count > 1 ? "\(itunesIds.count)곡" : "1곡"
            toast(mode == "next" ? "다음에 재생: \(n)" : "큐에 추가: \(n)")
        } catch { toastError(error) }
    }

    func removeAt(_ index: Int) async {
        guard let q = engine.latest else { return }
        do {
            engine.setQueue(try await APIClient.current.removeFromQueue(index: index, version: q.version))
        } catch {
            await engine.refresh() // 그새 큐가 바뀜(409) → 새로 받기
        }
    }

    /// 셔플 켜기/끄기: 지금 곡은 끊지 않고 나머지 순서만 (끄면 원래 순서로)
    func setShuffle(_ on: Bool) async {
        do {
            engine.setQueue(try await APIClient.current.setShuffle(on))
            toast(on ? "셔플 켬" : "셔플 끔: 원래 순서로")
        } catch { toastError(error) }
    }

    var shuffleOn: Bool { engine.latest?.isShuffled ?? false }

    func clearUpcoming() async {
        do { engine.setQueue(try await APIClient.current.clearQueue()) } catch { toastError(error) }
    }

    func retryTrack(_ trackId: Int) async {
        do {
            try await APIClient.current.retry(trackId)
            await engine.refresh()
            toast("다시 가져오는 중")
        } catch { toastError(error) }
    }
}

/// 화면 간 이동해도 바로 보여줄 마지막 응답 (웹의 쿼리 캐시 역할)
@MainActor
enum ResponseCache {
    static var values: [String: Any] = [:]
}

/// 화면 데이터: 마지막 응답을 바로 보여주고 뒤에서 새로 받는다.
/// 키가 바뀌었는데 캐시가 없으면 이전 데이터를 흐리게 보여준다 (웹 keepPreviousData)
@MainActor
@Observable
final class Remote<T> {
    private(set) var data: T?
    private(set) var error: Error?
    private(set) var loading = false
    /// 지금 보이는 데이터가 다른 키의 것 (새 키 응답을 기다리는 중)
    private(set) var placeholder = false
    private var key: String

    init(_ key: String) {
        self.key = key
        data = ResponseCache.values[key] as? T
    }

    func load(_ key: String? = nil, _ fetch: () async throws -> T) async {
        if let key, key != self.key {
            self.key = key
            if let c = ResponseCache.values[key] as? T { data = c; placeholder = false } else { placeholder = data != nil }
        }
        let k = self.key
        loading = true
        defer { if k == self.key { loading = false } }
        do {
            let v = try await fetch()
            guard k == self.key else { return }
            data = v
            error = nil
            placeholder = false
            ResponseCache.values[k] = v
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            if k == self.key { self.error = error }
        }
    }
}

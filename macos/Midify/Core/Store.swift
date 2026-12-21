import AppKit
import Foundation
import Observation
import SwiftUI
import UniformTypeIdentifiers

enum Route: Hashable {
    case home, search, trending, library, liked, queue, admin
    /// 재생 기록 (보관함 › 최근 재생 › 모두 보기). 사이드바에선 보관함 아래 화면으로 친다
    case history
    case playlist(Int)
    /// 공유 링크로 연 플레이리스트 (토큰). 팔로우한 것은 사이드바에도 있다
    case shared(String)
    /// 올린 곡 (보관함 › 올린 곡). 사이드바에선 보관함 아래 화면으로 친다
    case uploads
    /// iTunes 카탈로그: 아티스트(artistId) · 앨범(collectionId). 곡 메뉴와 아티스트 이름에서 연다
    case artist(Int), album(Int)

    /// 사이드바 목록에 있는 화면 (재생 목록·관리·카탈로그는 다른 데서 연다)
    var inSidebar: Bool {
        switch self {
        case .home, .search, .trending, .library, .liked, .playlist, .shared: true
        case .queue, .admin, .artist, .album, .history, .uploads: false
        }
    }

    /// 보관함 아래 화면 (사이드바에선 보관함을 골라 둔다)
    var underLibrary: Bool { self == .history || self == .uploads }
}

enum Panel: String { case queue, lyrics }

/// 기록 한 칸 = 한 번 들어간 화면. 같은 화면을 두 번 열어도 칸은 따로 (보던 자리도 따로)
struct Visit: Equatable {
    let id: UUID
    let route: Route
}

/**
 화면 하나(기록 한 칸)에서 보던 상태: 다른 화면에 갔다가 뒤로 돌아오면 그대로 (웹 lib/tabs.ts·routes/Catalog.tsx와 같은 규칙).
 새로 들어간 화면은 맨 위·처음 모습. 화면이 그릴 때마다 바뀌는 값이라 관찰하지 않는다 (다시 그리게 하지 않음)
 */
final class PageMemory: @unchecked Sendable {
    /// 어느 칸의 것인지: 떠나는 화면이 사라지는 동안 다음 칸에 덮어쓰지 않게 (RememberScroll)
    let visit: UUID
    /// 세로 스크롤 (맨 위 = 0)
    var scrollY: CGFloat = 0
    /// 가로 선반 스크롤 (Shelf의 id별)
    var shelves: [String: CGFloat] = [:]
    /// 펼친 것들 (아티스트 '모두 보기' 등)
    var flags: Set<String> = []

    init(visit: UUID) { self.visit = visit }
}

extension EnvironmentValues {
    /// 지금 화면의 PageMemory (RootView가 넣는다)
    @Entry var pageMemory = PageMemory(visit: UUID())
}

struct Toast: Identifiable, Equatable {
    let id = UUID()
    let text: String
    let isError: Bool
    /// 알림 안의 버튼 (되돌리기)
    var action: ToastAction?

    static func == (a: Toast, b: Toast) -> Bool { a.id == b.id }
}

struct ToastAction {
    let label: String
    let run: @MainActor () -> Void
}

/// 되돌릴 수 있는 동작 하나 (큐·플레이리스트에서 빼기, 큐 비우기). 알림의 '되돌리기'와 편집 › 실행 취소(⌘Z)가 같은 걸 실행한다
@MainActor
final class UndoEntry {
    let run: @MainActor () async -> Void
    var toast: UUID?
    var done = false
    init(_ run: @escaping @MainActor () async -> Void) { self.run = run }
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
    /// 공유받아 팔로우한 플레이리스트 (오프라인이면 비어 있다: 이 기기에 따로 저장하지 않는다)
    var followed: [SharedPlaylistInfo] = []
    /// 음원 올리기 설정 (이 서버에서 되는지·한도·쓴 양). 예전 서버면 nil → 보관함에 '올린 곡'이 없다
    var uploadConfig: UploadConfig?
    /// 지금 올리는 중인 파일들 (올린 곡 화면 위에 진행률로. 화면을 떠나도 계속 올린다)
    var sending: [UploadSending] = []

    // 화면
    /// 지금 화면. 바꾸는 건 go·back으로만 (기록·보던 자리가 같이 움직이게)
    private(set) var route: Route = .home
    /// 지금 기록 칸 (화면을 새로 그리는 기준: 같은 칸이면 그대로, 다른 칸이면 새로)
    private(set) var visitId = UUID()
    private(set) var history: [Visit] = []
    /// 기록 칸마다 보던 상태 (뒤로 돌아오면 되살린다). 기록에서 빠진 칸은 지운다
    @ObservationIgnored private var memories: [UUID: PageMemory] = [:]
    /// 지금 화면의 보던 상태
    var pageMemory: PageMemory {
        if let m = memories[visitId] { return m }
        let m = PageMemory(visit: visitId)
        memories[visitId] = m
        return m
    }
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
    /// 창의 실행 취소 관리자 (RootView가 채운다). 편집 › 실행 취소(⌘Z)에 '큐에서 빼기' 등이 올라간다.
    /// 검색창에 글을 쓰는 중이면 같은 ⌘Z가 글자를 되돌린다 (맥 기본 동작 그대로)
    @ObservationIgnored weak var undoManager: UndoManager?
    /// 알림의 '되돌리기'가 가리키는 마지막 동작
    @ObservationIgnored private var lastUndo: UndoEntry?
    /// 끌어서 순서를 바꾸는 중인 행 (놓을 자리 선을 어느 쪽에 그을지)
    @ObservationIgnored var dragRow: RowDrag?
    /// 곡 → 아티스트·앨범 id (곡마다 한 번만 묻는다)
    @ObservationIgnored private var linkCache: [Int: TrackLinks] = [:]
    /// 서버 데이터가 바뀌었음 (보고 있는 화면이 다시 불러온다)
    private(set) var revision = 0
    /// 곡을 30초 넘게 들어 기록이 남았음: 최근 재생(검색·보관함)과 재생 기록 화면이 다시 받는다 (웹은 ['history'] 무효화)
    private(set) var playsRevision = 0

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
        Self.bringToFront()
        if now { showNow = true }
    }

    /// 앱을 맨 앞으로 + 메인 창에 포커스.
    /// 노치 섬·메뉴바는 앱을 깨우지 않는 패널이라 거기서 누르면 다른 앱이 앞에 그대로 있다. 협조적 활성화(activate())는
    /// 그때 무시될 수 있어 다른 앱을 제치고 앞으로 나오게 하고, 창도 직접 앞으로 올려 키 창으로 만든다
    static func bringToFront() {
        NSApp.activate(ignoringOtherApps: true)
        for w in NSApp.windows where AppDelegate.isMainWindow(w) {
            if w.isMiniaturized { w.deminiaturize(nil) }
            w.makeKeyAndOrderFront(nil)
        }
        // 창이 방금 새로 열렸으면 다음 차례에 생긴다
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                NSApp.activate(ignoringOtherApps: true)
                NSApp.windows.first(where: AppDelegate.isMainWindow)?.makeKeyAndOrderFront(nil)
            }
        }
    }

    init(engine: PlayerEngine) {
        self.engine = engine
        panel = Panel(rawValue: UserDefaults.standard.string(forKey: "midify.panel") ?? "")
        engine.onPlayRecorded = { [weak self] in
            self?.playsRevision += 1
            self?.touch()
        }
        updater.onReady = { [weak self] v in self?.toast(String(localized: "새 버전 v\(v)을 받아 뒀어요 · 앱을 끌 때 설치돼요")) }
        // 오프라인 듣기: 저장한 파일·마지막 큐·재생 기록 우체통을 엔진에 잇는다
        let off = OfflineStore.shared
        engine.localFile = { off.file(for: $0.itunesId) }
        engine.onSession = { off.saveSession($0) }
        engine.recordPlay = { off.outbox.record($0, prevTrackId: $1) }
        off.outbox.onSent = { [weak self] in
            self?.playsRevision += 1
            self?.touch()
        }
        off.onMessage = { [weak self] t in self?.toast(t, error: true) }
        Net.shared.onChange { [weak self] offline in self?.netChanged(offline) }
        // 어떤 요청이든 401이면 (재발급·삭제로 로그인이 풀림) 로그인 화면으로
        NotificationCenter.default.addObserver(forName: .midifyUnauthorized, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.sessionExpired() }
        }
    }

    func bootstrap() async {
        let off = OfflineStore.shared
        off.useUser(nil) // 오프라인으로 켤 수도 있으니 이 서버의 마지막 사용자 것부터 (받기는 서버가 누군지 알려 준 뒤에)
        var fromCache = false
        do {
            me = try await APIClient.current.me()
        } catch let e as APIError where e.status == 401 {
            authChecked = true
            return sessionExpired()
        } catch {
            // 서버에 못 붙음: 지난번 내 정보로 열고 저장한 곡으로 듣는다 (다시 붙으면 Net이 알려 새로 받는다)
            if Net.isOfflineError(error), let cached = off.cachedMe() {
                me = cached
                fromCache = true
            } else {
                toastError(error)
            }
        }
        if let me {
            off.useUser(me.id, sync: !fromCache)
            if !fromCache {
                off.saveMe(me)
                Task { await off.outbox.flush() } // 지난번에 오프라인으로 들은 기록
            }
            if fromCache, let q = off.loadSession() { engine.restore(q) }
        }
        authChecked = true
        async let b: Void = loadLikes()
        async let c: Void = loadPlaylists()
        async let d: Void = loadFollowed()
        async let u: Void = loadUploadConfig()
        _ = await (b, c, d, u)
    }

    /// 서버에 닿는지 바뀜: 끊기면 엔진이 저장한 곡만으로, 다시 닿으면 밀린 기록을 보내고 화면·목록을 새로
    private func netChanged(_ offline: Bool) {
        engine.setOffline(offline)
        touch()
        guard !offline else { return }
        Task {
            if me == nil || OfflineStore.shared.uid == nil || needsMeRefresh {
                await loadMe()
                if let me {
                    needsMeRefresh = false
                    OfflineStore.shared.useUser(me.id)
                    OfflineStore.shared.saveMe(me)
                }
            }
            await OfflineStore.shared.outbox.flush()
            OfflineStore.shared.kick(lists: true)
            async let b: Void = loadLikes()
            async let c: Void = loadPlaylists()
            async let d: Void = loadFollowed()
            _ = await (b, c, d)
            await engine.refresh()
            touch()
        }
    }
    /// 오프라인으로 켜서 지난번 내 정보로 열었음: 다시 닿으면 서버에서 새로
    @ObservationIgnored private var needsMeRefresh = true

    /// 서버 데이터가 바뀜 → 보고 있는 화면 갱신
    func touch() { revision += 1 }

    // MARK: - 이동

    /// 새 화면으로 (맨 위·처음 모습으로 연다). 지금 화면은 기록에 남아 뒤로 오면 보던 그대로
    func go(_ r: Route) {
        showNow = false
        guard r != route else { return }
        history.append(Visit(id: visitId, route: route))
        if history.count > 50 { memories.removeValue(forKey: history.removeFirst().id) }
        visitId = UUID()
        route = r
    }

    /// 뒤로 갈 곳: 크게 보기가 떠 있으면 그걸 닫는 게 뒤로
    var canGoBack: Bool { showNow || !history.isEmpty }

    func back() {
        if showNow {
            showNow = false
            return
        }
        guard let v = history.popLast() else { return }
        memories.removeValue(forKey: visitId) // 떠나는 칸은 다시 갈 길이 없다 (앞으로 가기 없음)
        visitId = v.id
        route = v.route
    }

    // MARK: - 알림 · 확인 창

    /// seconds: 떠 있는 시간 (기본 2.6초, 오류 4초, 되돌리기 6초)
    @discardableResult
    func toast(_ text: String, error: Bool = false, action: ToastAction? = nil, seconds: Double? = nil) -> UUID {
        let t = Toast(text: text, isError: error, action: action)
        withAnimation(Motion.enter(0.2)) { toasts.append(t) }
        // 보이스오버: 알림은 눈으로만 보이므로 읽어 준다 (웹의 role=status / alert)
        announce(text, high: error)
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds ?? (error ? 4 : 2.6)))
            self?.dismissToast(t.id)
        }
        return t.id
    }

    func dismissToast(_ id: UUID) {
        guard toasts.contains(where: { $0.id == id }) else { return }
        withAnimation(Motion.exit(0.14)) { toasts.removeAll { $0.id == id } }
    }

    /// 보이스오버로 한 줄 읽어 주기
    func announce(_ text: String, high: Bool = false) {
        var msg = AttributedString(text)
        msg.accessibilitySpeechAnnouncementPriority = high ? .high : .default
        AccessibilityNotification.Announcement(msg).post()
    }

    // MARK: - 되돌리기 (웹 lib/ui.ts undoable)

    /// 빼기·비우기처럼 되돌릴 수 있는 동작을 알린다: 알림에 '되돌리기'(6초), 편집 메뉴에 '실행 취소 <name>'
    func undoable(_ text: String, name: String, _ undo: @escaping @MainActor () async -> Void) {
        if let prev = lastUndo?.toast { dismissToast(prev) }
        let entry = UndoEntry(undo)
        entry.toast = toast(text, action: ToastAction(label: String(localized: "되돌리기")) { [weak self] in self?.runUndo(entry) }, seconds: 6)
        lastUndo = entry
        if let um = undoManager {
            um.registerUndo(withTarget: entry) { [weak self] e in
                MainActor.assumeIsolated { self?.runUndo(e, fromManager: true) }
            }
            um.setActionName(name)
        }
    }

    private func runUndo(_ e: UndoEntry, fromManager: Bool = false) {
        guard !e.done else { return }
        e.done = true
        if lastUndo === e { lastUndo = nil }
        if let id = e.toast { dismissToast(id) }
        // 알림에서 되돌렸으면 실행 취소 메뉴에서도 뺀다 (두 번 되돌리지 않게)
        if !fromManager { undoManager?.removeAllActions(withTarget: e) }
        Task { [weak self] in
            await e.run()
            self?.announce(String(localized: "되돌렸어요"))
        }
    }

    /// line: 오류 문구를 넣은 한 문장 ("재생 못 함: …")
    func toastError(_ e: Error, line: (String) -> String = { $0 }) {
        if e is CancellationError || (e as? URLError)?.code == .cancelled { return }
        toast(line(e.localizedDescription), error: true)
    }

    func askText(_ title: String, initial: String = "", placeholder: String = String(localized: "이름"), confirm: String) async -> String? {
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

    /// 로그인 실패: 보여줄 메시지와, 서버 주소 탓인지 (그러면 첫 화면이 주소 칸을 연다)
    struct LoginFailure {
        let message: String
        var server = false
    }

    /// 성공하면 nil
    /// onSuccess: 로그인은 됐고 앱으로 넘어가기 직전 (첫 화면의 퇴장 연출)
    func login(server: String, username: String, password: String, onSuccess: @MainActor () async -> Void = {}) async -> LoginFailure? {
        let s = server.trimmingCharacters(in: .whitespaces)
        guard let url = Self.loginServer(s) else {
            return LoginFailure(message: String(localized: "서버 주소를 확인해 주세요 (예: https://music.example.com)"), server: true)
        }
        do {
            let r = try await APIClient(base: url, devUser: nil, token: nil).login(username: username, password: password)
            await enter(server: s, url: url, token: r.token, onSuccess: onSuccess)
            return nil
        } catch {
            return LoginFailure(message: Self.connectionMessage(error), server: (error as? APIError).map { $0.status == 0 } ?? true)
        }
    }

    /// 로그인 화면이 정한 서버 주소 (아니면 nil: 'https://…' 모양이 아님)
    static func loginServer(_ server: String) -> URL? {
        let s = server.trimmingCharacters(in: .whitespaces)
        guard let url = URL(string: s), url.scheme == "http" || url.scheme == "https", url.host != nil else { return nil }
        return url
    }

    /// 로그인 성공 (아이디·비밀번호 또는 휴대폰이 QR을 승인): 서버 주소와 토큰을 저장하고 앱으로
    func enter(server: String, url: URL, token: String, onSuccess: @MainActor () async -> Void = {}) async {
        UserDefaults.standard.set(server.trimmingCharacters(in: .whitespaces), forKey: Settings.serverKey)
        TokenStore.save(token, for: url)
        await onSuccess()
        await restart()
    }

    /// 내 비밀번호 바꾸기 (웹 설정과 같은 규칙). 성공하면 nil, 실패하면 보여줄 메시지.
    /// 서버가 기존 세션을 모두 끊고 새 토큰을 주므로, 저장하고 재생 중인 스트림도 새 쿠키로 다시 연다
    func changePassword(current: String, next: String) async -> String? {
        do {
            let token = try await APIClient.current.changePassword(current: current, next: next)
            TokenStore.save(token, for: Settings.serverURL)
            engine.reloadStream()
            return nil
        } catch { return Self.connectionMessage(error) }
    }

    /// 서버가 답한 오류면 그 이유, 아니면 못 붙었다고
    private static func connectionMessage(_ e: Error) -> String {
        guard let api = e as? APIError else { return String(localized: "서버에 연결할 수 없어요 (\(e.localizedDescription))") }
        return api.status == 0 ? String(localized: "서버에 연결할 수 없어요") : api.localizedDescription
    }

    func logout() async {
        try? await APIClient.current.logout()
        OfflineStore.shared.forgetUser() // 이 맥을 다른 사람이 쓸 수 있다: 저장한 곡·기록도 지운다
        TokenStore.delete(for: Settings.serverURL)
        sessionExpired()
    }

    /// 로그인이 풀렸다: 재생·폴링을 멈추고 이 사람의 상태를 모두 비운 뒤 로그인 화면
    func sessionExpired() {
        guard !needsLogin else { return }
        TokenStore.delete(for: Settings.serverURL)
        clearState()
        engine.suspend()
        OfflineStore.shared.suspend()
        needsLogin = true
    }

    private func clearState() {
        ResponseCache.values = [:]
        lastUndo = nil
        undoManager?.removeAllActions()
        searchText = ""
        chartCountry = nil
        me = nil
        likedIds = []
        playlists = []
        followed = []
        uploadConfig = nil
        history = []
        memories = [:]
        visitId = UUID()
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
    /// 유튜브 소스 사용 (검색에 YouTube 영상도 곡으로)
    var youtubeSource: Bool { me?.settings.youtube ?? false }

    /// 반복 모드: 화면·엔진에 바로 반영하고(낙관적) 서버에 저장 (기기 간 공유)
    func setRepeat(_ mode: RepeatMode) async {
        me?.settings.repeatMode = mode
        toast(mode.notice)
        await saveSettings(.init(repeatMode: mode))
    }

    /// 자동 재생 (끄면 큐·플레이리스트만 재생하고 멈춘다)
    func setAutoplay(_ on: Bool) async {
        me?.settings.autoplay = on
        toast(on ? String(localized: "자동 재생 켬: 큐가 끝나면 어울리는 곡을 이어서") : String(localized: "자동 재생 끔: 큐(플레이리스트)만 재생"))
        await saveSettings(.init(autoplay: on))
    }

    /// 유튜브 소스 사용: 켜면 검색 결과에 YouTube 영상도 곡으로 섞인다 (서버가 이 설정을 보고 검색 결과를 만든다: library/search.ts).
    /// 검색 화면은 이 값이 바뀌면 다시 찾으므로 낙관적으로 먼저 바꾸지 않는다 (저장 전에 다시 찾으면 예전 결과가 온다)
    func setYoutubeSource(_ on: Bool) async {
        await saveSettings(.init(youtube: on))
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
        if let ids = try? await APIClient.current.likeIds() {
            likedIds = Set(ids)
        } else if likedIds.isEmpty, let snap = OfflineStore.shared.likesSnapshot {
            likedIds = Set(snap.map(\.itunesId)) // 오프라인: 저장해 둔 좋아요 목록으로 하트만이라도
        }
    }

    func isLiked(_ itunesId: Int) -> Bool { likedIds.contains(itunesId) }

    func toggleLike(_ itunesId: Int) async {
        let liked = isLiked(itunesId)
        // 낙관적 반영: 하트가 바로 바뀐다
        if liked { likedIds.remove(itunesId) } else { likedIds.insert(itunesId) }
        do {
            let ok = try await APIClient.current.setLike(itunesId, !liked)
            if !ok { throw APIError(status: 404, message: String(localized: "곡 정보를 찾지 못했어요")) }
            if OfflineStore.shared.likesPinned { OfflineStore.shared.kick(lists: true) } // 저장하는 좋아요 목록이 바뀜
            touch()
        } catch {
            toastError(error)
        }
        await loadLikes()
    }

    // MARK: - 플레이리스트

    func loadPlaylists() async {
        if let pls = try? await APIClient.current.playlists() {
            playlists = pls
        } else if playlists.isEmpty {
            playlists = OfflineStore.shared.pinnedPlaylists // 오프라인: 이 기기에 저장한 플레이리스트만
        }
    }

    private func refreshLibrary() async {
        async let a: Void = loadPlaylists()
        async let b: Void = loadFollowed()
        _ = await (a, b)
        if !OfflineStore.shared.index.playlists.isEmpty { OfflineStore.shared.kick(lists: true) } // 저장하는 플레이리스트가 바뀌었을 수 있다
        touch()
    }

    @discardableResult
    func createPlaylist(itunesIds: [Int]? = nil, fromQueue: Bool = false) async -> PlaylistInfo? {
        guard let name = await askText(String(localized: "새 플레이리스트"), confirm: String(localized: "만들기"))?.trimmingCharacters(in: .whitespaces), !name.isEmpty else { return nil }
        do {
            let pl = try await APIClient.current.createPlaylist(name: name, itunesIds: itunesIds, fromQueue: fromQueue)
            await refreshLibrary()
            toast(pl.count > 0 ? String(localized: "'\(pl.name)' 만들었어요 · \(pl.count)곡") : String(localized: "'\(pl.name)' 만들었어요"))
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
            toast(added > 0 ? String(localized: "'\(pl.name)'에 추가했어요") : String(localized: "이미 '\(pl.name)'에 있어요"))
        } catch { toastError(error) }
    }

    func renamePlaylist(id: Int, name current: String) async {
        guard let name = await askText(String(localized: "이름 바꾸기"), initial: current, confirm: String(localized: "저장"))?.trimmingCharacters(in: .whitespaces),
              !name.isEmpty, name != current else { return }
        do {
            try await APIClient.current.renamePlaylist(id, name: name)
            await refreshLibrary()
        } catch { toastError(error) }
    }

    func deletePlaylist(id: Int, name: String) async -> Bool {
        guard await askConfirm(String(localized: "'\(name)' 삭제"), message: String(localized: "플레이리스트만 지워지고 곡은 그대로 남아요."),
                               confirm: String(localized: "삭제"), danger: true) else { return false }
        do {
            try await APIClient.current.deletePlaylist(id)
            await refreshLibrary()
            return true
        } catch {
            toastError(error)
            return false
        }
    }

    func removeFromPlaylist(id: Int, index: Int, track: Track) async {
        // 값으로 잡아 둔다: 빼고 나면 그 자리에 다음 곡이 온다
        let gone = (itunesId: track.itunesId, title: track.title)
        do {
            try await APIClient.current.removeFromPlaylist(id, index: index)
            await refreshLibrary()
            undoable(String(localized: "플레이리스트에서 뺌: \(gone.title)"), name: String(localized: "플레이리스트에서 빼기")) { [weak self] in
                do {
                    _ = try await APIClient.current.addToPlaylist(id, itunesIds: [gone.itunesId], at: index)
                    await self?.refreshLibrary()
                } catch { self?.toastError(error) }
            }
        } catch { toastError(error) }
    }

    /// 끌어서 순서 바꾸기: 화면은 PlaylistView가 먼저 옮겨 두고, 여기선 서버에 저장한 뒤 다시 받는다
    func moveInPlaylist(id: Int, from: Int, to: Int) async {
        guard from != to else { return }
        do { try await APIClient.current.moveInPlaylist(id, from: from, to: to) } catch { toastError(error) }
        await refreshLibrary()
    }

    // MARK: - 플레이리스트 공유 · 팔로우 (웹 lib/share.ts)

    /// 예전 서버(공유 없음)·오프라인이면 조용히 그대로
    func loadFollowed() async {
        if let list = try? await APIClient.current.followed() { followed = list }
    }

    /// 공유하기: 링크가 없으면 만들고, 주소를 복사한다
    func sharePlaylist(id: Int, token: String?) async {
        do {
            let t: String
            if let token {
                t = token
            } else {
                t = try await APIClient.current.sharePlaylist(id)
                await refreshLibrary()
            }
            copyShareLink(t)
        } catch { toastError(error) { String(localized: "공유 링크를 만들지 못했어요: \($0)") } }
    }

    /// 공유 링크를 클립보드로
    func copyShareLink(_ token: String) {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(APIClient.current.shareURL(token).absoluteString, forType: .string)
        toast(String(localized: "링크를 복사했어요. 링크를 받은 사람은 로그인하면 들을 수 있어요"))
    }

    /// 공유 끊기 (묻고): 링크가 더는 안 열리고 팔로우한 사람들 보관함에서도 빠진다
    func unsharePlaylist(id: Int, name: String) async {
        guard await askConfirm(String(localized: "'\(name)' 공유를 끊을까요?"),
                               message: String(localized: "링크가 더는 열리지 않고, 팔로우한 사람들의 보관함에서도 빠져요. 다시 공유하면 새 링크가 생겨요"),
                               confirm: String(localized: "공유 끊기"), danger: true) else { return }
        do {
            try await APIClient.current.unsharePlaylist(id)
            await refreshLibrary()
            toast(String(localized: "공유를 끊었어요"))
        } catch { toastError(error) }
    }

    /// 팔로우하기·그만두기. 됐으면 true
    @discardableResult
    func setFollow(_ token: String, _ on: Bool) async -> Bool {
        do {
            try await APIClient.current.setFollow(token, on)
            await refreshLibrary()
            toast(on ? String(localized: "보관함에 넣었어요. 만든 사람이 곡을 바꾸면 같이 바뀌어요") : String(localized: "팔로우를 그만뒀어요"))
            return true
        } catch {
            toastError(error)
            return false
        }
    }

    /// 내 플레이리스트로 복사 → 새 플레이리스트
    func copyShared(_ token: String) async -> PlaylistInfo? {
        do {
            let pl = try await APIClient.current.copyShared(token)
            await refreshLibrary()
            toast(pl.count > 0 ? String(localized: "'\(pl.name)' 만들었어요 · \(pl.count)곡") : String(localized: "'\(pl.name)' 만들었어요"))
            return pl
        } catch {
            toastError(error)
            return nil
        }
    }

    /// 공유 플레이리스트 재생 (서버가 큐를 만든다: 만든 사람의 '나만 보기' 올린 곡도 이 링크로는 들린다)
    func playShared(_ token: String, startAt: Int? = nil, shuffle: Bool = false) async {
        if Net.shared.offline { toast(String(localized: "오프라인이에요. 공유받은 플레이리스트는 연결되면 들을 수 있어요")); return }
        let seq = beginStart(nil)
        defer { endStart(seq) }
        do {
            let state = try await APIClient.current.playShared(token, startAt: startAt, shuffle: shuffle)
            guard seq == startSeq else { return }
            engine.setQueue(state, play: true, startIndex: state.cursorIndex)
        } catch { if seq == startSeq { toastError(error) { String(localized: "재생 못 함: \($0)") } } }
    }

    /// 받은 링크로 열기: 링크(또는 토큰)를 붙여 넣으면 그 플레이리스트로
    func openSharedLink() async {
        guard let text = await askText(String(localized: "받은 링크로 열기"), placeholder: String(localized: "링크를 붙여 넣으세요"), confirm: String(localized: "열기")),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        guard let token = shareToken(in: text) else {
            toast(String(localized: "midify 공유 링크가 아니에요"), error: true)
            return
        }
        go(.shared(token))
    }

    // MARK: - 올린 곡 (웹 lib/uploads.ts)

    func loadUploadConfig() async {
        if let c = try? await APIClient.current.uploadConfig() { uploadConfig = c }
    }

    /// 올리기: 공개 범위를 고른 뒤 파일 고르기 → 하나씩 올린다
    func pickAndUpload(isPublic: Bool) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.allowedContentTypes = UploadTypes.all
        panel.message = isPublic ? String(localized: "모두에게 공개로 올리기") : String(localized: "나만 보기로 올리기")
        panel.prompt = String(localized: "올리기")
        guard panel.runModal() == .OK, !panel.urls.isEmpty else { return }
        let files = panel.urls
        Task { await uploadFiles(files, isPublic: isPublic) }
    }

    /// 고른 파일들을 차례로 올린다. 크기는 먼저 여기서 본다 (서버 앞단이 큰 요청을 그냥 끊는다)
    func uploadFiles(_ files: [URL], isPublic: Bool) async {
        if uploadConfig == nil { await loadUploadConfig() }
        let max = uploadConfig?.maxBytes ?? 90 * 1024 * 1024
        var ok = 0
        for file in files {
            let name = file.lastPathComponent
            let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            if size > max {
                toast(String(localized: "'\(name)'은(는) 너무 커요 (\(Int((Double(max) / 1024 / 1024).rounded()))MB까지)"), error: true)
                continue
            }
            let item = UploadSending(name: name)
            sending.append(item)
            do {
                _ = try await APIClient.current.upload(file, isPublic: isPublic) { [weak self] p in
                    Task { @MainActor in self?.setSending(item.id, progress: p) }
                }
                ok += 1
                touch()
            } catch let e as APIError {
                // 서버가 알려 준 이유 (너무 큼 · 형식 · 용량 · 서버가 바쁨)
                toast(e.status == 0 ? String(localized: "'\(name)' 올리지 못했어요") : e.localizedDescription, error: true)
            } catch where Net.isNetworkError(error) {
                toast(String(localized: "서버에 올리지 못했어요. 연결을 확인해 주세요"), error: true)
            } catch {
                toastError(error) { _ in String(localized: "'\(name)' 올리지 못했어요") }
            }
            sending.removeAll { $0.id == item.id }
        }
        guard ok > 0 else { return }
        toast(String(localized: "\(ok)곡 올렸어요. 서버가 바꾸는 데 잠깐 걸려요"))
        await loadUploadConfig()
        touch()
    }

    private func setSending(_ id: UUID, progress p: Double) {
        guard let i = sending.firstIndex(where: { $0.id == id }), sending[i].progress < p else { return }
        sending[i].progress = p
    }

    /// 올린 곡을 바꾼 뒤: 목록·홈·큐(제목)·플레이리스트
    private func refreshUploads() async {
        await loadUploadConfig()
        await refreshLibrary()
        await engine.refresh()
    }

    func setUploadPublic(_ u: UploadInfo, _ isPublic: Bool) async {
        do {
            _ = try await APIClient.current.updateUpload(u.trackId, .init(isPublic: isPublic))
            toast(isPublic ? String(localized: "'\(u.track.title)' 모두에게 공개했어요") : String(localized: "'\(u.track.title)' 나만 보기로 바꿨어요"))
            await refreshUploads()
        } catch { toastError(error) }
    }

    /// 제목·아티스트 바꾸기 (artist: false면 제목)
    func editUpload(_ u: UploadInfo, artist: Bool) async {
        let current = artist ? u.track.artist : u.track.title
        guard let v = await askText(artist ? String(localized: "아티스트 바꾸기") : String(localized: "제목 바꾸기"), initial: current,
                                    placeholder: artist ? String(localized: "아티스트") : String(localized: "제목"), confirm: String(localized: "저장"))?
            .trimmingCharacters(in: .whitespaces), !v.isEmpty, v != current else { return }
        do {
            _ = try await APIClient.current.updateUpload(u.trackId, artist ? .init(artist: v) : .init(title: v))
            await refreshUploads()
        } catch { toastError(error) }
    }

    func deleteUpload(_ u: UploadInfo) async {
        guard await askConfirm(String(localized: "'\(u.track.title)' 지울까요?"),
                               message: String(localized: "서버에서 음원이 지워지고, 누구의 플레이리스트·좋아요에서도 빠져요. 되돌릴 수 없어요."),
                               confirm: String(localized: "삭제"), danger: true) else { return }
        do {
            try await APIClient.current.deleteUpload(u.trackId)
            toast(String(localized: "'\(u.track.title)' 지웠어요"))
            await loadLikes()
            await refreshUploads()
        } catch { toastError(error) }
    }

    // MARK: - 아티스트 · 앨범 (웹 lib/catalog.ts)

    private func links(_ itunesId: Int) async throws -> TrackLinks {
        if let l = linkCache[itunesId] { return l }
        let l = try await APIClient.current.links(itunesId)
        linkCache[itunesId] = l
        return l
    }

    func openArtist(_ itunesId: Int) async {
        do {
            if let id = try await links(itunesId).artistId { go(.artist(id)) } else { toast(String(localized: "아티스트 정보를 찾지 못했어요")) }
        } catch { toastError(error) }
    }

    func openAlbum(_ itunesId: Int) async {
        do {
            if let id = try await links(itunesId).collectionId { go(.album(id)) } else { toast(String(localized: "앨범 정보를 찾지 못했어요")) }
        } catch { toastError(error) }
    }

    // MARK: - 큐 (웹 lib/queue.ts)

    /// 목록에서 곡을 눌렀을 때: 큐를 그 목록으로 바꾸고 누른 곡부터
    /// shuffle: 셔플을 켜고(true)/끄고(false) 재생, nil이면 지금 셔플 상태대로 (셔플 중이면 누른 곡부터, 나머지는 섞어서)
    /// 누른 곡을 서버에 보내는 중 (그 곡의 itunesId, 어느 곡부터인지 모르면 0). 줄과 재생 버튼이 바로 로딩으로 바뀐다
    private(set) var starting: Int?
    @ObservationIgnored private var startSeq = 0

    /// 곡을 누른 순간: 지금 곡을 멈추고 '준비 중'으로 (서버가 느려도 누른 게 먹었는지 바로 안다).
    /// 연달아 누르면 마지막 것만 남는다 (앞선 응답이 늦게 와도 덮지 않게)
    private func beginStart(_ itunesId: Int?) -> Int {
        startSeq += 1
        starting = itunesId ?? 0
        if engine.isPlaying { engine.pause() }
        return startSeq
    }

    private func endStart(_ seq: Int) { if seq == startSeq { starting = nil } }

    func playTracks(_ itunesIds: [Int], startAt: Int? = nil, shuffle: Bool? = nil) async {
        guard !itunesIds.isEmpty else { return }
        if Net.shared.offline { return playOffline(itunesIds, startAt: startAt, shuffle: shuffle ?? shuffleOn) }
        let seq = beginStart(itunesIds[safe: startAt ?? (shuffle == true ? -1 : 0)])
        defer { endStart(seq) }
        do {
            let state = try await APIClient.current.addToQueue(itunesIds, mode: "replace", startAt: startAt, shuffle: shuffle)
            guard seq == startSeq else { return }
            engine.setQueue(state, play: true, startIndex: state.cursorIndex)
        } catch { if seq == startSeq { toastError(error) { String(localized: "재생 못 함: \($0)") } } }
    }

    func playPlaylist(_ id: Int, startAt: Int? = nil, shuffle: Bool = false) async {
        if Net.shared.offline {
            guard let d = OfflineStore.shared.playlistSnapshot(id) else { toast(String(localized: "오프라인이에요. 이 플레이리스트는 이 기기에 저장하지 않았어요")); return }
            return playOffline(d.tracks.map(\.itunesId), startAt: startAt, shuffle: shuffle)
        }
        let seq = beginStart(nil)
        defer { endStart(seq) }
        do {
            let state = try await APIClient.current.playPlaylist(id, startAt: startAt, shuffle: shuffle)
            guard seq == startSeq else { return }
            engine.setQueue(state, play: true, startIndex: state.cursorIndex)
        } catch { if seq == startSeq { toastError(error) { String(localized: "재생 못 함: \($0)") } } }
    }

    /// next: 지금 곡 바로 뒤에 / append: 큐 끝에. 넣었으면 true
    @discardableResult
    func enqueue(_ itunesIds: [Int], mode: String) async -> Bool {
        if engine.isLocal || Net.shared.offline {
            if Net.shared.offline { return enqueueOffline(itunesIds, mode: mode) }
            guard await handoff() else { return false }
        }
        do {
            let after = mode == "next" && engine.currentIndex >= 0 ? engine.currentIndex : nil
            let state = try await APIClient.current.addToQueue(itunesIds, mode: mode, after: after)
            engine.setQueue(state)
            let n = max(itunesIds.count, 1)
            toast(mode == "next" ? String(localized: "다음에 재생: \(n)곡") : String(localized: "큐에 추가: \(n)곡"))
            return true
        } catch {
            toastError(error)
            return false
        }
    }

    func removeAt(_ index: Int) async {
        if engine.isLocal {
            if Net.shared.offline { return engine.editLocal { if $0.indices.contains(index) { $0.remove(at: index) } } }
            guard await handoff() else { return }
        }
        guard let q = engine.latest, let it = q.items[safe: index] else { return }
        let gone = (itunesId: it.itunesId, title: it.title) // 빼고 나면 그 자리엔 다음 곡이 온다
        do {
            engine.setQueue(try await APIClient.current.removeFromQueue(index: index, version: q.version))
            undoable(String(localized: "큐에서 뺌: \(gone.title)"), name: String(localized: "큐에서 빼기")) { [weak self] in await self?.insertAt(index, [gone.itunesId]) }
        } catch {
            await engine.refresh() // 그새 큐가 바뀜(409) → 새로 받기
        }
    }

    /// 큐의 index 자리에 곡들을 끼운다 (빼기·비우기 되돌리기)
    private func insertAt(_ index: Int, _ itunesIds: [Int]) async {
        guard !itunesIds.isEmpty else { return }
        do {
            engine.setQueue(try await APIClient.current.addToQueue(itunesIds, mode: "next", after: index - 1))
        } catch { toastError(error) }
    }

    /// 끌어서 순서 바꾸기 (큐 인덱스: from 자리의 곡을 빼서 to 자리에)
    func moveInQueue(from: Int, to: Int) async {
        if engine.isLocal, from != to {
            if Net.shared.offline {
                return engine.editLocal { items in
                    guard items.indices.contains(from), items.indices.contains(to) else { return }
                    items.insert(items.remove(at: from), at: to)
                }
            }
            guard await handoff() else { return }
        }
        guard let q = engine.latest, from != to else { return }
        do {
            engine.setQueue(try await APIClient.current.moveInQueue(from: from, to: to, version: q.version))
        } catch {
            // 그사이 큐가 바뀜(자동 재생·다른 기기) → 최신 큐로
            await engine.refresh()
            toast(String(localized: "큐가 바뀌어서 다시 불러왔어요"))
        }
    }

    /// 셔플 켜기/끄기: 지금 곡은 끊지 않고 나머지 순서만 (끄면 원래 순서로)
    func setShuffle(_ on: Bool) async {
        if engine.isLocal {
            if Net.shared.offline {
                // 기기 큐: 지금 곡 뒤만 섞는다 (원래 순서는 기억하지 않아서 끌 땐 순서를 그대로 둔다)
                let cur = engine.currentIndex
                engine.editLocal(shuffle: on) { items in
                    guard on, cur >= 0, cur + 1 < items.count else { return }
                    items[(cur + 1)...].shuffle()
                }
                toast(on ? String(localized: "셔플 켬") : String(localized: "셔플 끔"))
                return
            }
            guard await handoff() else { return }
        }
        do {
            engine.setQueue(try await APIClient.current.setShuffle(on))
            toast(on ? String(localized: "셔플 켬") : String(localized: "셔플 끔: 원래 순서로"))
        } catch { toastError(error) }
    }

    var shuffleOn: Bool { engine.latest?.isShuffled ?? false }

    func clearUpcoming() async {
        if engine.isLocal {
            if Net.shared.offline {
                let cur = max(engine.currentIndex, 0)
                return engine.editLocal { items in items = items[safe: cur].map { [$0] } ?? items }
            }
            guard await handoff() else { return }
        }
        let q = engine.latest
        // 서버는 지금 곡 하나만 남긴다 (아직 아무것도 안 틀었으면 커서 자리)
        let cur = engine.currentIndex >= 0 ? engine.currentIndex : (q?.cursorIndex ?? 0)
        let before = q?.items.prefix(cur).map(\.itunesId) ?? []
        let after = q?.items.dropFirst(cur + 1).map(\.itunesId) ?? []
        do {
            engine.setQueue(try await APIClient.current.clearQueue())
            guard !before.isEmpty || !after.isEmpty else { return }
            undoable(String(localized: "큐를 비움: \(before.count + after.count)곡"), name: String(localized: "큐 비우기")) { [weak self] in
                // 남은 건 지금 곡 하나: 뒤에 다음 곡들, 앞에 들은 곡들을 제자리로
                await self?.insertAt(1, after)
                await self?.insertAt(0, before)
            }
        } catch { toastError(error) }
    }

    // MARK: - 오프라인 듣기

    /// 오프라인에서 목록을 눌렀을 때: 이 기기에 저장한 곡만으로 (누른 곡이 저장 안 됐으면 알리기만)
    private func playOffline(_ itunesIds: [Int], startAt: Int?, shuffle: Bool) {
        let off = OfflineStore.shared
        var items = off.queueItems(itunesIds)
        guard !items.isEmpty else { toast(String(localized: "오프라인이에요. 이 기기에 저장한 곡만 들을 수 있어요")); return }
        var start = 0
        if let s = startAt, let id = itunesIds[safe: s] {
            guard let i = items.firstIndex(where: { $0.itunesId == id }) else { toast(String(localized: "오프라인이에요. 이 곡은 이 기기에 저장하지 않았어요")); return }
            start = i
        }
        if shuffle {
            // 누른 곡(없으면 아무 곡)을 맨 앞에, 나머지는 섞어서
            let first = startAt != nil ? items.remove(at: start) : nil
            items.shuffle()
            if let first { items.insert(first, at: 0) }
            start = 0
        }
        engine.playLocal(items, start: start, shuffle: shuffle)
    }

    private func enqueueOffline(_ itunesIds: [Int], mode: String) -> Bool {
        let add = OfflineStore.shared.queueItems(itunesIds)
        guard !add.isEmpty else {
            toast(String(localized: "오프라인이에요. 이 기기에 저장한 곡만 넣을 수 있어요"))
            return false
        }
        if engine.isLocal {
            let cur = engine.currentIndex
            engine.editLocal { items in
                // 새 곡은 자리 번호가 겹치지 않게 (지금 곡을 자리 번호로 찾는다)
                let fresh = add.enumerated().map { $1.at(items.count + 1000 + $0) }
                if mode == "next", cur >= 0, cur < items.count { items.insert(contentsOf: fresh, at: cur + 1) } else { items.append(contentsOf: fresh) }
            }
        } else {
            engine.playLocal(add, start: 0, play: false)
        }
        let n = add.count
        let part = n < itunesIds.count // 저장 안 한 곡은 빠졌다
        toast(mode == "next"
            ? part ? String(localized: "다음에 재생: \(n)곡 (저장한 곡만)") : String(localized: "다음에 재생: \(n)곡")
            : part ? String(localized: "큐에 추가: \(n)곡 (저장한 곡만)") : String(localized: "큐에 추가: \(n)곡"))
        return true
    }

    /// 기기 큐로 듣다가 다시 연결된 뒤 큐를 고치면: 기기 큐를 서버 큐로 넘기고(같은 곡·같은 자리) 서버 스트림으로 이어 간다
    private func handoff() async -> Bool {
        guard let q = engine.latest, q.isLocal else { return true }
        let cur = max(engine.currentIndex, 0)
        let at = engine.position
        do {
            let state = try await APIClient.current.addToQueue(q.items.map(\.itunesId), mode: "replace", startAt: cur, shuffle: false) // 기기 큐 순서 그대로 (섞여 있었으면 섞인 그대로)
            engine.adopt(state, offset: at)
            return true
        } catch {
            toastError(error)
            return false
        }
    }

    /// 저장 켜고 끄기: 좋아요한 곡 전체
    func setSaveLikes(_ on: Bool, tracks: [Track]?) async {
        if on, !(await confirmSaveSize(tracks?.count)) { return }
        OfflineStore.shared.setLikes(on, tracks: tracks)
        toast(on ? String(localized: "좋아요한 곡을 이 기기에 저장해요") : String(localized: "좋아요한 곡 저장을 껐어요"))
    }

    func setSavePlaylist(_ id: Int, _ on: Bool, detail: PlaylistDetail?) async {
        if on, !(await confirmSaveSize(detail?.count)) { return }
        OfflineStore.shared.setPlaylist(id, on, detail: detail)
        toast(on ? String(localized: "이 플레이리스트를 이 기기에 저장해요") : String(localized: "이 플레이리스트 저장을 껐어요"))
    }

    func toggleSaveTrack(_ t: Track) {
        let off = OfflineStore.shared
        let on = !off.singlePinned(t.itunesId)
        off.toggleSingle(t.itunesId)
        toast(on ? String(localized: "이 기기에 저장해요: \(t.title)") : String(localized: "저장을 껐어요: \(t.title)"))
    }

    /// 곡이 많으면 한 번 묻는다 (한 곡 ≈ 4MB)
    private func confirmSaveSize(_ n: Int?) async -> Bool {
        guard let n, n > 200 else { return true }
        let size = n * 4 / 1000 > 0 ? "\(n * 4 / 1000)GB" : "\(n * 4)MB"
        return await askConfirm(String(localized: "\(n)곡을 이 기기에 저장할까요?"), message: String(localized: "약 \(size)를 써요. 설정에서 언제든 지울 수 있어요."),
                                confirm: String(localized: "저장"))
    }

    /// 오프라인이고 이 기기에 없는 곡 (흐리게, 눌러도 재생하지 않는다)
    func unavailable(_ itunesId: Int) -> Bool { Net.shared.offline && !OfflineStore.shared.isSaved(itunesId) }

    func retryTrack(_ trackId: Int) async {
        do {
            try await APIClient.current.retry(trackId)
            await engine.refresh()
            toast(String(localized: "다시 가져오는 중"))
        } catch { toastError(error) }
    }
}

/// 올리는 중인 파일 하나 (진행률 0~1. 1이면 다 보냈고 서버가 확인하는 중)
struct UploadSending: Identifiable, Equatable {
    let id = UUID()
    let name: String
    var progress: Double = 0
}

/// 올릴 수 있는 소리 파일 (열기 창·끌어 놓기). 시스템이 모르는 확장자(ogg·opus·wma)도 이름으로
enum UploadTypes {
    static let all: [UTType] = [.audio] + ["mp3", "m4a", "aac", "flac", "wav", "aif", "aiff", "ogg", "opus", "wma"].compactMap { UTType(filenameExtension: $0) }

    static func accepts(_ url: URL) -> Bool {
        let ext = url.pathExtension.lowercased()
        if ["mp3", "m4a", "aac", "flac", "wav", "aif", "aiff", "ogg", "opus", "wma"].contains(ext) { return true }
        return UTType(filenameExtension: ext)?.conforms(to: .audio) ?? false
    }
}

/// 화면 간 이동해도 바로 보여줄 마지막 응답 (웹의 쿼리 캐시 역할)
@MainActor
enum ResponseCache {
    static var values = Recent()

    /// 오래 켜 두면 검색어·가사·아티스트 화면 응답이 끝없이 쌓이므로 최근에 넣은 것만 남긴다
    /// (다시 받으면 맨 뒤로 가니 자주 보는 화면은 남는다)
    struct Recent: ExpressibleByDictionaryLiteral {
        static let limit = 200
        private var items: [String: Any] = [:]
        private var order: [String] = []

        init(dictionaryLiteral elements: (String, Any)...) {
            for (k, v) in elements { self[k] = v }
        }

        subscript(key: String) -> Any? {
            get { items[key] }
            set {
                if items[key] != nil { order.removeAll { $0 == key } }
                items[key] = newValue
                guard newValue != nil else { return }
                order.append(key)
                if order.count > Self.limit { items[order.removeFirst()] = nil }
            }
        }
    }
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

    /// 서버 응답 전에 화면을 먼저 바꾼다 (끌어서 순서 바꾸기)
    func update(_ change: (inout T) -> Void) {
        guard var v = data else { return }
        change(&v)
        data = v
        ResponseCache.values[key] = v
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

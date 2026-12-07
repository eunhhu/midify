import SwiftUI

/// midify 맥 앱: 창(웹과 같은 화면 전부) + 메뉴바 라이브 표시 · 미니 플레이어 + 노치 아일랜드. 모두 같은 엔진·상태를 쓴다.
/// 재생은 서버의 내 큐를 AVPlayer로 직접 (HLS), 미디어 키·제어 센터 연동.
@main
struct MidifyApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var store: AppStore

    init() {
        let s = AppStore(engine: PlayerEngine())
        _store = State(initialValue: s)
        AppDelegate.store = s
        E2E.start(s)
    }

    var body: some Scene {
        Window("midify", id: "main") {
            RootView()
                .environment(store)
                .frame(minWidth: 980, minHeight: 640)
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1320, height: 860)
        .commands { AppCommands(store: store) }

        // ⌘, 설정 창 (앱의 Settings(서버 주소 등)와 이름이 겹쳐 SwiftUI.Settings로)
        SwiftUI.Settings {
            SettingsView()
                .environment(store)
        }
    }
}

struct AppCommands: Commands {
    let store: AppStore
    @Environment(\.openSettings) private var openSettings

    var body: some Commands {
        CommandMenu("재생") {
            Button(store.engine.isPlaying ? "일시정지" : "재생") { store.engine.togglePlay() }
                .keyboardShortcut(.space, modifiers: [])
            Button("다음 곡") { store.engine.next() }.keyboardShortcut(.rightArrow, modifiers: .command)
            Button("이전 곡") { store.engine.prev() }.keyboardShortcut(.leftArrow, modifiers: .command)
            // 그냥 ← → (웹과 같음). 입력칸에선 입력칸이 먼저 받는다 (AppDelegate 입력칸 예절)
            Button("5초 앞으로") { store.engine.seekTrack(store.engine.position + 5) }.keyboardShortcut(.rightArrow, modifiers: [])
            Button("5초 뒤로") { store.engine.seekTrack(store.engine.position - 5) }.keyboardShortcut(.leftArrow, modifiers: [])
            Divider()
            // 음악 앱과 같은 자리: ⌘↑ ⌘↓
            Button("음량 높이기") { store.engine.setVolume(store.engine.audibleVolume + 0.1) }.keyboardShortcut(.upArrow, modifiers: .command)
            Button("음량 낮추기") { store.engine.setVolume(store.engine.audibleVolume - 0.1) }.keyboardShortcut(.downArrow, modifiers: .command)
            Button(store.engine.muted ? "음소거 해제" : "음소거") { store.engine.toggleMute() }.keyboardShortcut("m", modifiers: [.command, .shift])
            Divider()
            Button(store.shuffleOn ? "셔플 끄기" : "셔플") { Task { await store.setShuffle(!store.shuffleOn) } }
                .keyboardShortcut("s", modifiers: .command)
                .disabled(store.engine.latest?.items.isEmpty ?? true)
            Button("반복: \(store.repeatMode.label)\(store.repeatMode == .off ? " 끔" : "") → \(store.repeatMode.next.label)") {
                Task { await store.setRepeat(store.repeatMode.next) }
            }
            .keyboardShortcut("r", modifiers: .command)
            Divider()
            Button("좋아요") {
                if let id = store.engine.currentItem?.itunesId { Task { await store.toggleLike(id) } }
            }
            .keyboardShortcut("l", modifiers: .command)
            Button("크게 보기") { store.showNow.toggle() }.keyboardShortcut("f", modifiers: [.command, .shift])
            Button("가사") { store.panel = store.panel == .lyrics ? nil : .lyrics }.keyboardShortcut("l", modifiers: [.command, .option])
            Button("재생 목록") { store.panel = store.panel == .queue ? nil : .queue }.keyboardShortcut("q", modifiers: [.command, .option])
        }
        CommandMenu("이동") {
            Button("홈") { store.go(.home) }.keyboardShortcut("1", modifiers: .command)
            Button("검색") { store.go(.search) }.keyboardShortcut("f", modifiers: .command)
            Button("트렌딩") { store.go(.trending) }.keyboardShortcut("2", modifiers: .command)
            Button("보관함") { store.go(.library) }.keyboardShortcut("3", modifiers: .command)
            Button("좋아요한 곡") { store.go(.liked) }.keyboardShortcut("4", modifiers: .command)
            Divider()
            Button("뒤로") { store.back() }.keyboardShortcut("[", modifiers: .command)
            Button("새 플레이리스트") { Task { await store.createPlaylist() } }.keyboardShortcut("n", modifiers: .command)
        }
        CommandGroup(after: .appInfo) {
            Button("업데이트 확인…") {
                openSettings()
                Task { await store.updater.check(userInitiated: true) }
            }
        }
        CommandGroup(replacing: .appSettings) {
            SettingsLink { Text("설정…") }.keyboardShortcut(",", modifiers: .command)
        }
        CommandGroup(replacing: .help) {
            // 같은 키로 열고 닫는다 (열려 있을 땐 도움말 창 안의 ⌘/ 가 먼저 받아 닫는다)
            Button("키보드 단축키") {
                if store.showShortcuts { return store.showShortcuts = false }
                store.showMainWindow()
                store.showShortcuts = true
            }
            .keyboardShortcut("/", modifiers: .command)
        }
    }
}

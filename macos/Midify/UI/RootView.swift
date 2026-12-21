import SwiftUI

/// 창 전체: 맥 기본 분할 보기(사이드바 | 본문 | 오른쪽 패널) / 아래 플레이어 바. 재생 화면은 위에 덮는다
struct RootView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openWindow) private var openWindow
    @Environment(\.openSettings) private var openSettings
    /// 창의 실행 취소 관리자: 큐·플레이리스트에서 빼기를 편집 › 실행 취소(⌘Z)로 되돌린다
    @Environment(\.undoManager) private var undoManager
    @State private var mainWidth: CGFloat = 1000
    @State private var columns: NavigationSplitViewVisibility = .all
    /// 확인·이름 입력 알림창: 떠 있는지(SwiftUI가 닫을 때 직접 끈다)와 입력한 글자
    @State private var promptShown = false
    @State private var promptText = ""

    var body: some View {
        ZStack {
            if store.needsLogin {
                LoginView().transition(.opacity)
            } else if store.authChecked || store.me != nil {
                app
            } else {
                Theme.bg // 첫 /api/me 응답 전: 로그인 화면이 번쩍이지 않게
            }
        }
        .background(Theme.bg)
        .ignoresSafeArea(.container, edges: .top)
        .overlay(alignment: .top) { WindowDragArea().frame(height: 28).ignoresSafeArea(.container, edges: .top) }
        .animation(.easeOut(duration: 0.2), value: store.needsLogin)
        .foregroundStyle(Theme.fg)
        .font(.pd(14))
        .tint(Theme.accent)
        .preferredColorScheme(.dark)
        .task {
            store.openMainWindow = { [openWindow] in openWindow(id: "main") }
            store.openSettingsWindow = { [openSettings] in openSettings() }
            store.undoManager = undoManager
            await store.bootstrap()
        }
    }

    private var app: some View {
        VStack(spacing: 0) {
            NavigationSplitView(columnVisibility: $columns) {
                Sidebar()
                    .navigationSplitViewColumnWidth(min: 200, ideal: 240, max: 320)
                    // 크게 보기는 창 전체를 덮는다: 도구 막대 단추(사이드바 접기·뒤로)가 그 위에 떠 보이지 않게 뺀다.
                    // 막대 자체는 남겨 신호등 자리가 움직이지 않게
                    .toolbar(removing: store.showNow ? .sidebarToggle : nil)
            } detail: {
                HStack(spacing: 0) {
                    main
                    if let panel = store.panel {
                        SidePanel(panel: panel)
                            .transition(.move(edge: .trailing).combined(with: .opacity))
                    }
                }
                .background(Theme.bg)
                .ignoresSafeArea(.container, edges: .top) // 도구 막대 밑까지 그린다 (웹처럼 위 끝까지 그라데이션)
                // 뒤로: 맥 앱처럼 본문 위 도구 막대 맨 앞 (Finder·음악 앱 자리). 갈 곳이 없으면 흐리게, 크게 보기에선 그걸 닫는다
                .toolbar { backItem }
            }
            PlayerBar()
        }
        .background(Theme.bg)
        .overlay {
            if store.showNow {
                NowView()
                    .ignoresSafeArea(.container, edges: .top)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.98)))
            }
        }
        .overlay(alignment: .bottom) { ToastHost().padding(.bottom, 100) }
        .overlay(alignment: .top) { OfflinePill().padding(.top, 8).animation(.easeOut(duration: 0.2), value: Net.shared.offline) }
        .background { EscapeKey() }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: store.showNow)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: store.panel)
        .sheet(isPresented: Bindable(store).showShortcuts) { ShortcutHelp() }
        .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        // 확인·이름 입력: 맥 기본 알림창. 버튼이 답하고, 버튼 없이 닫히면 취소로 친다
        .alert(store.prompt?.title ?? "", isPresented: $promptShown, presenting: store.prompt) { p in
            if case .text(_, let placeholder) = p.kind {
                TextField(placeholder, text: $promptText)
                    .accessibilityIdentifier("prompt-field")
            }
            Button("취소", role: .cancel) { finishPrompt(nil) }
            Button(p.confirm, role: p.isDanger ? .destructive : nil) { finishPrompt(promptText) }
                .accessibilityIdentifier("prompt-confirm")
        } message: { p in
            if let m = p.message { Text(m) }
        }
        .onChange(of: store.prompt?.id) {
            if case .text(let initial, _) = store.prompt?.kind { promptText = initial } else { promptText = "" }
            promptShown = store.prompt != nil
        }
        .onChange(of: promptShown) { _, shown in
            guard !shown, let id = store.prompt?.id else { return }
            // 버튼을 눌러 닫혔으면 그 버튼이 이미 답했다. 다음 차례에도 같은 창이 남아 있으면 버튼 없이 닫힌 것
            DispatchQueue.main.async { if store.prompt?.id == id { finishPrompt(nil) } }
        }
    }

    /// 뒤로 단추 자리. 크게 보기에선 단추를 빼되 막대가 비어 접히지 않게 투명한 1pt를 둔다 (접히면 신호등이 위로 튄다).
    /// 맥OS 26은 막대 단추마다 유리 바탕을 깔아서 그 1pt가 세로줄로 보이니 바탕을 끈다
    @ToolbarContentBuilder private var backItem: some ToolbarContent {
        if #available(macOS 26.0, *) {
            ToolbarItem(placement: .navigation) { backButton }
                .sharedBackgroundVisibility(store.showNow ? .hidden : .automatic)
        } else {
            ToolbarItem(placement: .navigation) { backButton }
        }
    }

    @ViewBuilder private var backButton: some View {
        if store.showNow {
            Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
        } else {
            Button { store.back() } label: { Image(systemName: "chevron.left") }
                .disabled(!store.canGoBack || store.prompt != nil)
                .help("뒤로 (⌘[)")
                .accessibilityLabel("뒤로")
                .accessibilityIdentifier("back")
        }
    }

    private func finishPrompt(_ value: String?) {
        guard let p = store.prompt else { return }
        store.prompt = nil
        p.resume(value)
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var inApp: Bool { !store.needsLogin && (store.authChecked || store.me != nil) }

    private var main: some View {
        // 기록 칸마다 새로 그린다 (같은 화면을 두 번 열어도 따로). 그 칸에서 보던 자리·펼침은 pageMemory로 되살린다
        page
            .id(store.visitId)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .environment(\.contentWidth, mainWidth)
            .environment(\.pageMemory, store.pageMemory)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { mainWidth = $0 }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var page: some View {
        switch store.route {
        case .home: HomeView()
        case .search: SearchView(initial: store.searchText)
        case .trending: TrendingView()
        case .library: LibraryView()
        case .liked: LikedView()
        case .history: HistoryView()
        case .playlist(let id): PlaylistView(id: id)
        case .shared(let token): SharedPlaylistView(token: token)
        case .uploads: UploadsView()
        case .artist(let id): ArtistView(id: id, memory: store.pageMemory)
        case .album(let id): AlbumView(id: id)
        case .admin: AdminView()
        case .queue:
            PageScroll {
                VStack(alignment: .leading, spacing: 0) {
                    PageTitle("재생 목록")
                    QueueView().padding(.horizontal, 24)
                }
                .padding(.bottom, 40)
            }
        }
    }
}

/// Esc: 크게 보기 → 오른쪽 패널 순으로 닫는다 (웹과 같음). 확인 창이 떠 있으면 그쪽 취소 버튼이 Esc를 받는다.
/// 포커스와 상관없이 창 어디서나 먹도록 보이지 않는 버튼의 취소 단축키로 단다
private struct EscapeKey: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        if store.prompt == nil && (store.showNow || store.panel != nil) {
            Button("") {
                if store.showNow { store.showNow = false } else { store.panel = nil }
            }
            .keyboardShortcut(.cancelAction)
            .buttonStyle(.plain)
            .frame(width: 0, height: 0)
            .opacity(0)
            .accessibilityHidden(true)
        }
    }
}

/// 제목 막대를 숨겼으니 맨 위 띠를 잡고 창을 옮길 수 있게
struct WindowDragArea: View {
    var body: some View {
        Color.clear
            .contentShape(Rectangle())
            .gesture(WindowDragGesture())
            .allowsWindowActivationEvents(true)
    }
}

/// 오른쪽 패널: 재생 목록 / 가사
struct SidePanel: View {
    @Environment(AppStore.self) private var store
    let panel: Panel

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                HStack(spacing: 4) {
                    tab(.queue, "재생 목록", "list.bullet")
                    tab(.lyrics, "가사", "quote.bubble")
                }
                Spacer()
                IconButton(systemName: "xmark", icon: 13, help: "닫기") { store.panel = nil }
            }
            .padding(.horizontal, 16).padding(.top, 36).padding(.bottom, 8)

            switch panel {
            case .queue:
                ScrollView { QueueView(compact: true).padding(.horizontal, 8).padding(.bottom, 16) }
                    .environment(\.contentWidth, 340)
            case .lyrics:
                LyricsView(big: false)
                    .padding(.horizontal, 24)
                    .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.12), .init(color: .black, location: 0.88), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
            }
        }
        .frame(width: 360)
        .background(Theme.panel.opacity(0.6))
        .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 1) }
    }

    private func tab(_ p: Panel, _ label: LocalizedStringKey, _ icon: String) -> some View {
        Button { store.panel = p } label: {
            Label(label, systemImage: icon)
                .font(.pd(13, .medium))
                .foregroundStyle(panel == p ? Theme.fg : Theme.dim)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(Capsule().fill(panel == p ? Color.white.opacity(0.1) : .clear))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - 알림 · 확인 창

struct ToastHost: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        VStack(spacing: 8) {
            ForEach(store.toasts) { t in
                HStack(spacing: 14) {
                    Text(t.text)
                        .foregroundStyle(t.isError ? Color(hex: 0xFECACA) : Theme.fg)
                        .lineLimit(1)
                    // 되돌리기: 이 버튼이 있는 알림만 눌린다 (나머지는 아래 화면을 가리지 않게 통과)
                    if let a = t.action {
                        ToastButton(label: a.label, run: a.run)
                    }
                }
                .font(.pd(14, .medium))
                .padding(.leading, 16).padding(.trailing, t.action == nil ? 16 : 8).padding(.vertical, t.action == nil ? 10 : 6)
                .background(Capsule().fill(t.isError ? Color(hex: 0x2A1215) : Theme.raise))
                .overlay(Capsule().stroke(t.isError ? Theme.danger.opacity(0.3) : Theme.line))
                .shadow(color: .black.opacity(0.4), radius: 12, y: 6)
                .allowsHitTesting(t.action != nil)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .frame(maxWidth: 560)
    }
}

/// 알림 안 버튼 (되돌리기)
private struct ToastButton: View {
    let label: String
    let run: @MainActor () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: run) {
            Text(label).font(.pd(14, .semibold)).foregroundStyle(Theme.accent)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(Capsule().fill(hovering ? Theme.accent.opacity(0.15) : .clear))
                .contentShape(Capsule())
        }
        .buttonStyle(PressStyle(pressed: 0.94))
        .onHover { hovering = $0 }
        .help("\(label) (⌘Z)")
    }
}

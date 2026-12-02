import SwiftUI

/// 창 전체: 사이드바 | 본문 | (오른쪽 패널) / 아래 플레이어 바. 재생 화면은 위에 덮는다 (웹 데스크톱 레이아웃과 같음)
struct RootView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openWindow) private var openWindow
    @State private var mainWidth: CGFloat = 1000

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
        .overlay(alignment: .topLeading) {
            // 뒤로: 제목 막대 띠 안, 사이드바 바로 오른쪽. 창 옮기기 영역보다 위에 둬야 눌린다
            if inApp && store.canGoBack && !store.showNow && store.prompt == nil {
                BackButton { store.back() }
                    .padding(.leading, 252).padding(.top, 2)
                    .ignoresSafeArea(.container, edges: .top)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.15), value: store.canGoBack)
        .animation(.easeOut(duration: 0.2), value: store.needsLogin)
        .foregroundStyle(Theme.fg)
        .font(.pd(14))
        .tint(Theme.accent)
        .preferredColorScheme(.dark)
        .task {
            store.openMainWindow = { [openWindow] in openWindow(id: "main") }
            await store.bootstrap()
        }
    }

    private var app: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Sidebar()
                main
                if let panel = store.panel {
                    SidePanel(panel: panel)
                        .transition(.move(edge: .trailing).combined(with: .opacity))
                }
            }
            PlayerBar()
        }
        .background(Theme.bg)
        .overlay {
            if store.showNow {
                NowView().transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.98)))
            }
        }
        .ignoresSafeArea(.container, edges: .top) // 제목 막대 자리까지 그린다 (웹처럼 위 끝까지 그라데이션)
        .overlay(alignment: .bottom) { ToastHost().padding(.bottom, 100) }
        .overlay { PromptHost() }
        .background { EscapeKey() }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: store.showNow)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: store.panel)
        .sheet(isPresented: Bindable(store).showShortcuts) { ShortcutHelp() }
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var inApp: Bool { !store.needsLogin && (store.authChecked || store.me != nil) }

    private var main: some View {
        page
            .id(store.route)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .environment(\.contentWidth, mainWidth)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { mainWidth = $0 }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var page: some View {
        switch store.route {
        case .home: HomeView()
        case .search: SearchView()
        case .trending: TrendingView()
        case .library: LibraryView()
        case .liked: LikedView()
        case .playlist(let id): PlaylistView(id: id)
        case .settings: SettingsView()
        case .admin: AdminView()
        case .queue:
            ScrollView {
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

/// 뒤로 가기 (⌘[). 제목 막대 높이에 맞춘 둥근 칩
struct BackButton: View {
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            Image(systemName: "chevron.left")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(hovering ? Theme.fg : Theme.dim)
                .frame(width: 24, height: 24)
                .background(Circle().fill(Color.white.opacity(hovering ? 0.14 : 0.07)))
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle(pressed: 0.9))
        .onHover { hovering = $0 }
        .help("뒤로 (⌘[)")
        .accessibilityLabel("뒤로")
        .accessibilityIdentifier("back")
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

    private func tab(_ p: Panel, _ label: String, _ icon: String) -> some View {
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
                Text(t.text)
                    .font(.pd(14, .medium))
                    .foregroundStyle(t.isError ? Color(hex: 0xFECACA) : Theme.fg)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .background(Capsule().fill(t.isError ? Color(hex: 0x2A1215) : Theme.raise))
                    .overlay(Capsule().stroke(t.isError ? Theme.danger.opacity(0.3) : Theme.line))
                    .shadow(color: .black.opacity(0.4), radius: 12, y: 6)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .allowsHitTesting(false)
    }
}

/// 이름 입력 · 삭제 확인 (웹 DialogHost)
struct PromptHost: View {
    @Environment(AppStore.self) private var store
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        if let p = store.prompt {
            ZStack {
                Color.black.opacity(0.55).ignoresSafeArea().onTapGesture { finish(nil) }
                VStack(alignment: .leading, spacing: 14) {
                    Text(p.title).font(.pd(17, .semibold))
                    if let m = p.message { Text(m).font(.pd(14)).foregroundStyle(Theme.dim) }
                    if case .text(_, let placeholder) = p.kind {
                        TextField(placeholder, text: $text)
                            .textFieldStyle(.plain)
                            .font(.pd(15))
                            .padding(.horizontal, 12).padding(.vertical, 9)
                            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.raise))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(focused ? Theme.accent : Theme.line))
                            .focused($focused)
                            .onSubmit { finish(text) }
                            .accessibilityIdentifier("prompt-field")
                    }
                    HStack(spacing: 8) {
                        Spacer()
                        Button { finish(nil) } label: {
                            Text("취소").font(.pd(14, .medium)).padding(.horizontal, 14).padding(.vertical, 7)
                                .background(Capsule().fill(Theme.chip)).contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .keyboardShortcut(.cancelAction)
                        Button { finish(text) } label: {
                            Text(p.confirm).font(.pd(14, .semibold))
                                .foregroundStyle(isDanger(p) ? .white : Theme.bg)
                                .padding(.horizontal, 14).padding(.vertical, 7)
                                .background(Capsule().fill(isDanger(p) ? Theme.danger : Theme.fg)).contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("prompt-confirm")
                    }
                }
                .padding(20)
                .frame(width: 380)
                .background(RoundedRectangle(cornerRadius: 16).fill(Theme.panel))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(Theme.line))
                .shadow(color: .black.opacity(0.5), radius: 30, y: 12)
            }
            .onAppear {
                if case .text(let initial, _) = p.kind { text = initial } else { text = "" }
                focused = true
            }
            .onExitCommand { finish(nil) }
        }
    }

    private func isDanger(_ p: Prompt) -> Bool {
        if case .confirm(let d) = p.kind { return d }
        return false
    }

    private func finish(_ value: String?) {
        guard let p = store.prompt else { return }
        store.prompt = nil
        p.resume(value)
    }
}

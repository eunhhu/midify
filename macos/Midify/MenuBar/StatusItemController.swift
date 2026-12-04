import AppKit
import SwiftUI

/// 메뉴바 항목: 아이콘만이 아니라 지금 곡의 아트 · 제목 · 남은 시간 · 진행 막대를 실시간으로.
/// 누르면 미니 플레이어(MenuView)가 팝오버로 열린다.
@MainActor
final class StatusItemController: NSObject {
    private let store: AppStore
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    var button: NSStatusBarButton? { item.button }
    private let popover = NSPopover()
    private var host: PassthroughHostingView<AnyView>?

    init(store: AppStore) {
        self.store = store
        super.init()
        popover.behavior = .transient
        popover.animates = true
        popover.contentViewController = NSHostingController(rootView: MenuView().environment(store))

        guard let button = item.button else { return }
        button.target = self
        button.action = #selector(toggle)
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        button.setAccessibilityLabel("midify")

        let label = MenuBarLabel { [weak self] width in self?.resize(width) }.environment(store)
        let host = PassthroughHostingView(rootView: AnyView(label))
        host.translatesAutoresizingMaskIntoConstraints = true
        button.addSubview(host)
        self.host = host
        resize(host.fittingSize.width)
    }

    private func resize(_ width: CGFloat) {
        guard let button = item.button, let host else { return }
        let w = ceil(max(width, 18)) + 8
        item.length = w
        let h = NSStatusBar.system.thickness
        host.frame = NSRect(x: 4, y: 0, width: w - 8, height: max(button.bounds.height, h))
    }

    @objc private func toggle() {
        guard let button = item.button else { return }
        if popover.isShown {
            popover.performClose(nil)
        } else {
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
        }
    }
}

/// 클릭은 아래의 메뉴바 버튼이 받게 (그림만 그린다)
final class PassthroughHostingView<V: View>: NSHostingView<V> {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

/// 메뉴바에 들어가는 그림. 메뉴바 밝기(어두운/밝은)에 맞춰 글자색이 바뀐다
struct MenuBarLabel: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openWindow) private var openWindow
    let onWidth: (CGFloat) -> Void

    var body: some View {
        let e = store.engine
        content(e)
            .fixedSize()
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { onWidth($0) }
            .frame(maxHeight: .infinity)
            .onAppear {
                // 메인 창 여는 법을 여기서도 건넨다: 창을 닫은 채 꺼졌다 켜지면(상태 복원) 창(RootView)이 한 번도 안 떠
                // 메뉴바 '창 열기' · 노치 · Dock이 열 방법이 없었다. 메뉴바 항목은 켜자마자 늘 있으니 여기서
                if store.openMainWindow == nil { store.openMainWindow = { [openWindow] in openWindow(id: "main") } }
            }
    }

    @ViewBuilder private func content(_ e: PlayerEngine) -> some View {
        if store.liveMenuBar, let item = e.currentItem {
            // 노치 있는 맥은 메뉴바 오른쪽 자리가 좁고(붐비면 100pt 안팎), 항목이 넓으면 macOS가 통째로 « 안으로 숨긴다.
            // 그래서 한 줄로 늘어놓지 않고 두 줄로 쌓아 ~100pt 안에: 위엔 제목, 아래엔 진행 막대 + 남은 시간(준비 중이면 단계)
            HStack(spacing: 6) {
                Artwork(item.artworkUrl, size: 100, radius: 4)
                    .frame(width: 20, height: 20)
                    .overlay {
                        if !e.isPlaying && !e.waiting {
                            Image(systemName: "pause.fill").font(.system(size: 8, weight: .bold)).foregroundStyle(.white)
                                .frame(maxWidth: .infinity, maxHeight: .infinity).background(RoundedRectangle(cornerRadius: 4).fill(.black.opacity(0.45)))
                        }
                    }
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title).font(.system(size: 10.5, weight: .semibold)).lineLimit(1).truncationMode(.tail)
                        .frame(maxWidth: 64, alignment: .leading)
                    HStack(spacing: 4) {
                        ZStack(alignment: .leading) {
                            Capsule().fill(.primary.opacity(0.2))
                            Capsule().fill(e.waiting ? Theme.accent : Color.primary.opacity(0.85))
                                .frame(width: 26 * (e.waiting ? (Double(PrepSteps.step(e.preparingStatus)) + 0.5) / 4 : e.duration > 0 ? min(1, Double(e.wholeSecond) / e.duration) : 0))
                        }
                        .frame(width: 26, height: 2)
                        // 줄바꿈 없이 제 폭 그대로 ("-2:07"이 "-2:0 / 7"로 접히지 않게)
                        // 늘 떠 있는 곳이라 초 단위 값만 읽는다 (e.position을 읽으면 0.25초마다 메뉴바 항목을 다시 그린다)
                        Text(e.waiting ? STATUS_LABEL[e.preparingStatus ?? "pending"] ?? "준비 중" : "-" + fmtTime(max(0, e.duration - Double(e.wholeSecond))))
                            .font(.system(size: 9, weight: e.waiting ? .semibold : .regular).monospacedDigit())
                            .foregroundStyle(e.waiting ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(.secondary))
                            .lineLimit(1)
                            .fixedSize()
                    }
                }
            }
            .foregroundStyle(.primary)
        } else {
            Image(nsImage: MenuBarMark.image(playing: e.isPlaying))
        }
    }
}

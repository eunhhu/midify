import AppKit
import SwiftUI

/// 노치 '다이내믹 아일랜드': 화면 위 가운데(노치)에 붙어 있는 검은 섬.
/// - 평소: 노치 양옆에 아트 · 재생 막대 (곡을 준비 중이면 단계 점)
/// - 마우스를 올리면 / 곡이 바뀌면 / 곡을 준비하는 동안: 아래로 커지며 곡 정보 · 진행 · 조작 (준비 중이면 배달 현황처럼 단계)
@MainActor
@Observable
final class IslandModel {
    var hovering = false
    /// 곡이 바뀐 직후 잠깐 크게 보여주기
    var alertUntil: Date = .distantPast
    var forced: Bool?

    /// 노치 크기 (노치가 없는 화면이면 폭 0, 높이 = 메뉴바)
    var notch = CGSize(width: 0, height: 24)
}

@MainActor
final class IslandController {
    private let store: AppStore
    private let model = IslandModel()
    private let panel: IslandPanel
    private var lastTrack: Int?
    private var collapseTask: Task<Void, Never>?
    /// 마우스가 섬 위에 있는 동안 진짜 마우스 자리를 지켜본다 (hoverWatch)
    private var hoverTask: Task<Void, Never>?
    /// 섬이 가 있을(펼쳐지는 중이면 다 펼쳐질) 자리
    private var targetFrame: NSRect = .zero
    private var screenObserver: Any?

    static let wing: CGFloat = 44
    static let expandedWidth: CGFloat = 440
    static let expandedExtra: CGFloat = 168

    init(store: AppStore) {
        self.store = store
        panel = IslandPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 2)
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        panel.isMovable = false
        panel.hidesOnDeactivate = false
        panel.acceptsMouseMovedEvents = true
        panel.setAccessibilityIdentifier("island")

        let view = IslandView(model: model) { [weak self] in self?.hoverChanged($0) }.environment(store)
        let host = TrackingHostingView(rootView: AnyView(view))
        host.onHover = { [weak self] in self?.hoverChanged($0) }
        panel.contentView = host

        screenObserver = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.layout(animated: false) }
        }
        measureNotch()
        observe()
        layout(animated: false)
    }

    /// 펼침 상태를 바깥에서 (E2E)
    func force(_ expanded: Bool?) {
        model.forced = expanded
        layout(animated: true)
    }

    var window: NSWindow { panel }

    private var screen: NSScreen? { NSScreen.screens.first { $0.safeAreaInsets.top > 0 } ?? NSScreen.main }

    private func measureNotch() {
        guard let s = screen else { return }
        let h = s.safeAreaInsets.top > 0 ? s.safeAreaInsets.top : NSStatusBar.system.thickness
        var w: CGFloat = 0
        if let l = s.auxiliaryTopLeftArea, let r = s.auxiliaryTopRightArea { w = s.frame.width - l.width - r.width }
        model.notch = CGSize(width: w, height: h)
    }

    private var expanded: Bool {
        if let f = model.forced { return f }
        let e = store.engine
        return model.hovering || model.alertUntil > Date() || e.waiting
    }

    private var visible: Bool { store.notchIsland && store.engine.currentItem != nil }

    /// 바뀌면 다시 배치 (곡 · 재생 상태 · 펼침)
    private func observe() {
        withObservationTracking {
            _ = store.notchIsland
            _ = store.engine.currentItem?.trackId
            _ = store.engine.waiting
            _ = model.hovering
            _ = model.alertUntil
            _ = model.forced
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.trackChangeAlert()
                self.layout(animated: true)
                self.observe()
            }
        }
    }

    private func trackChangeAlert() {
        let id = store.engine.currentItem?.trackId
        defer { lastTrack = id }
        guard let id, lastTrack != nil, id != lastTrack, !store.engine.waiting else { return }
        // 곡이 바뀜 → 잠깐 크게 (배달 알림처럼)
        model.alertUntil = Date().addingTimeInterval(4)
        collapseTask?.cancel()
        collapseTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4.1))
            guard !Task.isCancelled else { return }
            self?.layout(animated: true)
        }
    }

    /// 마우스가 들어오면 펼치고, 나갔는지는 진짜 마우스 자리로 판단한다.
    /// 추적 영역(mouseExited)은 섬이 아래로 커지는 동안 작은 크기에 머물러 있어서, 펼치자마자 버튼 쪽으로 조금만 내려가도
    /// '나갔다'가 와서 다시 접혀 버렸다. 그래서 나감 알림은 무시하고, 펼쳐질 자리(+ 여유) 밖에 0.35초 넘게 있으면 접는다
    private func hoverChanged(_ inside: Bool) {
        guard inside else { return }
        if !model.hovering { model.hovering = true }
        hoverWatch()
    }

    private func hoverWatch() {
        guard hoverTask == nil else { return }
        hoverTask = Task { [weak self] in
            var outsideSince: Date?
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(80))
                guard let self else { return }
                let zone = self.targetFrame.insetBy(dx: -14, dy: -14)
                if zone.contains(NSEvent.mouseLocation) {
                    outsideSince = nil
                    continue
                }
                let since = outsideSince ?? Date()
                outsideSince = since
                if Date().timeIntervalSince(since) >= 0.35 {
                    self.model.hovering = false
                    break
                }
            }
            self?.hoverTask = nil
        }
    }

    private func layout(animated: Bool) {
        guard let s = screen else { return }
        guard visible else {
            panel.orderOut(nil)
            return
        }
        let n = model.notch
        let size: CGSize = expanded
            ? CGSize(width: max(Self.expandedWidth, n.width + Self.wing * 2), height: n.height + Self.expandedExtra)
            : CGSize(width: n.width + Self.wing * 2, height: n.height)
        let frame = NSRect(x: s.frame.midX - size.width / 2, y: s.frame.maxY - size.height, width: size.width, height: size.height)
        targetFrame = frame
        if !panel.isVisible { panel.setFrame(frame, display: true); panel.orderFrontRegardless() }
        if animated && panel.frame != frame {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.28
                ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.9, 0.25, 1.05)
                panel.animator().setFrame(frame, display: true)
            } completionHandler: { [weak self] in
                MainActor.assumeIsolated { self?.panel.invalidateShadow() }
            }
        } else {
            panel.setFrame(frame, display: true)
            panel.invalidateShadow()
        }
    }
}

/// 메뉴바 영역(노치 자리)에도 놓일 수 있게
final class IslandPanel: NSPanel {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// 다른 앱을 쓰는 중에도 마우스 올림을 알 수 있게 (activeAlways)
final class TrackingHostingView<V: View>: NSHostingView<V> {
    var onHover: ((Bool) -> Void)?
    private var area: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area { removeTrackingArea(area) }
        let a = NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(a)
        area = a
    }

    override func mouseEntered(with event: NSEvent) { onHover?(true) }
    override func mouseExited(with event: NSEvent) { onHover?(false) }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

struct IslandView: View {
    @Environment(AppStore.self) private var store
    let model: IslandModel
    let onHover: (Bool) -> Void

    var body: some View {
        GeometryReader { g in
            let n = model.notch
            let open = g.size.height > n.height + 20
            ZStack(alignment: .top) {
                IslandShape(radius: open ? 26 : 10)
                    .fill(.black)
                if open {
                    expandedContent
                        .padding(.top, n.height + 6)
                        .padding(.horizontal, 20)
                        .padding(.bottom, 16)
                        .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .top)))
                } else {
                    collapsedContent(notchWidth: n.width)
                        .frame(height: n.height)
                        .transition(.opacity)
                }
            }
            .animation(.easeOut(duration: 0.2), value: open)
        }
        .environment(\.colorScheme, .dark)
        .foregroundStyle(.white)
    }

    // 접힘: 노치 왼쪽엔 아트, 오른쪽엔 재생 막대 (준비 중이면 단계 점)
    @ViewBuilder private func collapsedContent(notchWidth: CGFloat) -> some View {
        let e = store.engine
        HStack(spacing: 0) {
            Artwork(e.currentItem?.artworkUrl, size: 100, radius: 6)
                .frame(width: 22, height: 22)
                .frame(width: IslandController.wing)
            Spacer(minLength: notchWidth)
            Group {
                if e.waiting {
                    ProgressView().controlSize(.mini).tint(Theme.accent)
                } else {
                    Eq(paused: !e.isPlaying, color: Color(hex: 0xC6FF3D))
                }
            }
            .frame(width: IslandController.wing)
        }
    }

    // 펼침: 곡 정보 · 진행 · 조작 (준비 중이면 배달 현황)
    @ViewBuilder private var expandedContent: some View {
        let e = store.engine
        if let item = e.currentItem {
            VStack(spacing: 12) {
                HStack(spacing: 12) {
                    Artwork(item.artworkUrl, size: 200, radius: 12)
                        .frame(width: 56, height: 56)
                        .onTapGesture { store.showMainWindow(now: true) }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(e.waiting ? "곡을 준비하는 중" : (model.alertUntil > Date() && !model.hovering ? "지금 재생" : "midify"))
                            .font(.pd(11, .semibold)).foregroundStyle(e.waiting ? Theme.accent : .white.opacity(0.5))
                        Text(item.title).font(.pd(15, .semibold)).lineLimit(1)
                        Text(item.artist).font(.pd(13)).foregroundStyle(.white.opacity(0.6)).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    if !e.waiting { Eq(paused: !e.isPlaying, color: Color(hex: 0xC6FF3D)) }
                }
                if e.waiting {
                    PrepSteps(status: e.preparingStatus, light: true).padding(.horizontal, 4)
                } else {
                    VStack(spacing: 4) {
                        IslandProgress(progress: e.progress) { e.seekTrack($0 * e.duration) }
                        HStack {
                            Text(fmtTime(e.position))
                            Spacer()
                            Text("-" + fmtTime(max(0, e.duration - e.position)))
                        }
                        .font(.pd(10).monospacedDigit()).foregroundStyle(.white.opacity(0.5))
                    }
                    HStack(spacing: 18) {
                        LikeButton(itunesId: item.itunesId, size: 30, icon: 15)
                        Spacer()
                        IslandButton(icon: "backward.end.fill") { e.prev() }
                        IslandButton(icon: e.isPlaying ? "pause.fill" : "play.fill", big: true) { e.togglePlay() }
                        IslandButton(icon: "forward.end.fill") { e.next() }
                        Spacer()
                        IslandButton(icon: "arrow.up.forward.app") { store.showMainWindow(now: true) }
                    }
                }
            }
        }
    }
}

/// 위는 평평(화면 끝에 붙음), 아래 모서리만 둥근 모양
struct IslandShape: Shape {
    var radius: CGFloat
    var animatableData: CGFloat {
        get { radius }
        set { radius = newValue }
    }
    func path(in r: CGRect) -> Path {
        let rad = min(radius, r.height / 2, r.width / 2)
        var p = Path()
        p.move(to: CGPoint(x: r.minX, y: r.minY))
        p.addLine(to: CGPoint(x: r.maxX, y: r.minY))
        p.addLine(to: CGPoint(x: r.maxX, y: r.maxY - rad))
        p.addQuadCurve(to: CGPoint(x: r.maxX - rad, y: r.maxY), control: CGPoint(x: r.maxX, y: r.maxY))
        p.addLine(to: CGPoint(x: r.minX + rad, y: r.maxY))
        p.addQuadCurve(to: CGPoint(x: r.minX, y: r.maxY - rad), control: CGPoint(x: r.minX, y: r.maxY))
        p.closeSubpath()
        return p
    }
}

private struct IslandButton: View {
    let icon: String
    var big = false
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: big ? 18 : 15, weight: .bold))
                .foregroundStyle(big ? .black : .white.opacity(hovering ? 1 : 0.8))
                .frame(width: big ? 38 : 30, height: big ? 38 : 30)
                .background(Circle().fill(big ? Color.white : (hovering ? Color.white.opacity(0.12) : .clear)))
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle(pressed: 0.88))
        .onHover { hovering = $0 }
    }
}

private struct IslandProgress: View {
    let progress: Double
    let onSeek: (Double) -> Void
    @State private var drag: Double?
    var body: some View {
        GeometryReader { g in
            let p = drag ?? progress
            ZStack(alignment: .leading) {
                Capsule().fill(.white.opacity(0.15)).frame(height: 4)
                Capsule().fill(LinearGradient(colors: [Theme.accentStrong, Color(hex: 0xC6FF3D)], startPoint: .leading, endPoint: .trailing))
                    .frame(width: max(4, g.size.width * p), height: 4)
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { drag = min(1, max(0, $0.location.x / max(g.size.width, 1))) }
                .onEnded { v in
                    onSeek(min(1, max(0, v.location.x / max(g.size.width, 1))))
                    drag = nil
                })
        }
        .frame(height: 12)
    }
}

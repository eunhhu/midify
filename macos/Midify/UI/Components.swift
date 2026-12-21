import AppKit
import ImageIO
import SwiftUI

// MARK: - 이미지

/// 앨범 아트 캐시 (스크롤해도 다시 받지 않게).
/// - 받은 그림은 뒤에서 미리 풀어 둔다: 예전엔 메인 스레드가 처음 그릴 때 JPEG를 풀어 목록을 넘길 때 걸렸다
/// - 캐시는 풀린 크기(가로×세로×4바이트)로 센다: 장 수로만 세면 큰 아트(1000px = 4MB)가 600장까지 쌓일 수 있었다
@MainActor
final class ImageLoader {
    static let shared = ImageLoader()
    private let cache = NSCache<NSURL, NSImage>()
    private var inflight: [URL: Task<Decoded?, Never>] = [:]

    struct Decoded: Sendable {
        let image: NSImage
        let bytes: Int
    }

    init() {
        cache.countLimit = 600
        cache.totalCostLimit = 64 << 20
    }

    func cached(_ url: URL) -> NSImage? { cache.object(forKey: url as NSURL) }

    func load(_ url: URL) async -> NSImage? {
        if let img = cached(url) { return img }
        if let t = inflight[url] { return await t.value?.image }
        // 오프라인 듣기로 저장해 둔 그림 (Core/Offline.swift): 오프라인이면 먼저, 아니면 받기에 실패했을 때
        let saved = OfflineArt.local(url)
        let offline = Net.shared.offline
        let t = Task<Decoded?, Never> {
            if offline, let saved, let data = try? Data(contentsOf: saved) { return await Self.decode(data) }
            // 서버의 그림(올린 곡 커버)은 로그인 쿠키를 붙여서. iTunes·YouTube 그림은 그대로 (APIClient.imageRequest)
            guard let (data, _) = try? await URLSession.shared.data(for: APIClient.current.imageRequest(url)) else {
                guard let saved, let data = try? Data(contentsOf: saved) else { return nil }
                return await Self.decode(data)
            }
            return await Self.decode(data)
        }
        inflight[url] = t
        let got = await t.value
        inflight[url] = nil
        if let got { cache.setObject(got.image, forKey: url as NSURL, cost: got.bytes) }
        return got?.image
    }

    private nonisolated static func decode(_ data: Data) async -> Decoded? {
        await Task.detached(priority: .userInitiated) { () -> Decoded? in
            let now = [kCGImageSourceShouldCacheImmediately as String: true] as CFDictionary
            guard let src = CGImageSourceCreateWithData(data as CFData, nil),
                  let cg = CGImageSourceCreateImageAtIndex(src, 0, now)
            else {
                // ImageIO가 못 읽는 형식이면 예전처럼 (그릴 때 푼다)
                guard let img = NSImage(data: data) else { return nil }
                return Decoded(image: img, bytes: data.count * 4)
            }
            return Decoded(image: NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height)), bytes: cg.bytesPerRow * cg.height)
        }.value
    }
}

/// iTunes CDN은 경로의 크기만 바꾸면 작은 이미지를 준다 → 목록에선 작게 (웹 Artwork와 같은 규칙).
/// YouTube 곡의 아트는 영상 썸네일: 작은 자리엔 320x180(mqdefault)이면 충분.
/// 올린 곡의 커버는 서버 주소('/hls/tracks/123/cover.jpg')로 온다 → 서버 주소에 붙인다 (받을 땐 로그인 쿠키가 필요: ImageLoader)
func artworkURL(_ s: String?, size: Int?) -> URL? {
    guard let s, !s.isEmpty else { return nil }
    if s.hasPrefix("/") { return URL(string: s, relativeTo: Settings.serverURL)?.absoluteURL }
    guard let size else { return URL(string: s) }
    let youtube = #"^(https://i\.ytimg\.com/vi/[A-Za-z0-9_-]{11}/)[a-z0-9_]+\.jpg$"#
    if s.range(of: youtube, options: .regularExpression) != nil {
        return URL(string: size <= 200 ? s.replacingOccurrences(of: youtube, with: "$1mqdefault.jpg", options: .regularExpression) : s)
    }
    return URL(string: s.replacingOccurrences(of: #"/\d+x\d+bb\.jpg$"#, with: "/\(size)x\(size)bb.jpg", options: .regularExpression))
}

/// 앨범 아트. 없거나 실패하면 차분한 자리표시.
/// fade (지금 곡을 보여 주는 자리: 하단 막대 · 사이드바 카드): 그림이 바뀌면 새 그림을 다 받은 뒤 옛 그림을 덮으며 또렷해진다
/// (받는 동안 빈칸이 번쩍이지 않게. 웹 Artwork.tsx의 fade와 같다)
struct Artwork: View {
    let url: URL?
    var radius: CGFloat = 6
    var fade = false
    @State private var image: NSImage?
    /// 그림을 바꿀 때마다 하나씩 (fade의 층 이름)
    @State private var serial = 0
    /// fade: 새 그림을 이만큼 기다리고, 그래도 안 오면 자리표시로 (느린 망에서 옛 곡 아트가 오래 남지 않게)
    private static let patience = 1.8

    init(_ s: String?, size: Int? = nil, radius: CGFloat = 6, fade: Bool = false) {
        url = artworkURL(s, size: size)
        self.radius = radius
        self.fade = fade
        _image = State(initialValue: url.flatMap { ImageLoader.shared.cached($0) })
    }

    var body: some View {
        Rectangle()
            .fill(Theme.raise)
            .overlay {
                if fade {
                    TurnStack(id: serial, value: image, dir: 1, shape: .cover) { img, _ in picture(img) }
                } else {
                    picture(image)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
            .task(id: url) {
                guard let url else { show(nil); return }
                if let c = ImageLoader.shared.cached(url) { show(c); return }
                if !fade { image = nil } // 받는 동안 이전 곡 아트를 띄워 두지 않게
                let late = fade ? Task {
                    try? await Task.sleep(for: .seconds(Self.patience))
                    if !Task.isCancelled { show(nil) }
                } : nil
                let img = await withTaskCancellationHandler { await ImageLoader.shared.load(url) } onCancel: { late?.cancel() }
                late?.cancel()
                // 곡이 빨리 바뀌면 늦게 끝난 이전 다운로드가 새 아트를 덮어쓰던 문제 (취소돼도 공유 다운로드는 끝까지 돈다)
                guard !Task.isCancelled else { return }
                show(img)
            }
    }

    private func show(_ next: NSImage?) {
        guard next !== image else { return }
        image = next
        serial += 1
    }

    @ViewBuilder private func picture(_ img: NSImage?) -> some View {
        if let img {
            Image(nsImage: img).resizable().scaledToFill()
        } else {
            ZStack {
                Theme.raise // 덮으며 바뀔 때 밑의 옛 그림이 비치지 않게
                Image(systemName: "opticaldisc").font(.system(size: 18, weight: .light)).foregroundStyle(Theme.faint)
            }
        }
    }
}

/// 플레이리스트 커버: 아트워크 4개 모자이크 (1~3개면 첫 장)
struct Mosaic: View {
    let urls: [String]
    var radius: CGFloat = 6
    var body: some View {
        if urls.count >= 4 {
            Grid(horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow { Artwork(urls[0], size: 300, radius: 0); Artwork(urls[1], size: 300, radius: 0) }
                GridRow { Artwork(urls[2], size: 300, radius: 0); Artwork(urls[3], size: 300, radius: 0) }
            }
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        } else {
            Artwork(urls.first, size: 300, radius: radius)
        }
    }
}

// MARK: - 작은 부품

/// 재생 중 표시 (막대 세 개).
/// 막대 춤은 Core Animation이 그린다 (반복 애니메이션을 한 번 걸어 두면 화면 서버가 돌린다): 앱은 매 프레임 아무것도 안 한다.
/// 예전엔 TimelineView가 초당 30번 뷰를 다시 만들고 창을 다시 배치해, 노치에 늘 떠 있는 것만으로 재생 중 CPU 8%를 먹었다 (2026-12)
struct Eq: View {
    var paused: Bool
    var color: Color = Theme.accent
    /// 움직임 줄이기: 막대 춤을 멈추고 서 있는 모양만 (웹 prefers-reduced-motion과 같음)
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        EqBars(paused: paused || reduceMotion, color: NSColor(color))
            .frame(width: 13, height: 14)
            .accessibilityHidden(true)
    }
}

private struct EqBars: NSViewRepresentable {
    let paused: Bool
    let color: NSColor
    func makeNSView(context: Context) -> EqView { EqView() }
    func updateNSView(_ view: EqView, context: Context) { view.update(paused: paused, color: color) }
}

/// 막대 셋 = 레이어 셋. 높이는 0.3 + 0.7·|sin(속도·t + i)| (예전 TimelineView와 같은 춤), 멈추면 서 있는 모양
final class EqView: NSView {
    private static let rest: [CGFloat] = [0.45, 0.8, 0.6]
    private static let speeds: [Double] = [5.1, 3.7, 4.4]
    private static let barWidth: CGFloat = 3
    private static let gap: CGFloat = 2
    private let bars = (0..<3).map { _ in CALayer() }
    private var paused = true
    private var color: NSColor = .white

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        for bar in bars {
            bar.anchorPoint = CGPoint(x: 0.5, y: 0) // 아래 끝을 붙이고 위로 자란다
            bar.cornerRadius = Self.barWidth / 2
            layer?.addSublayer(bar)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    private var laidOutHeight: CGFloat = -1

    override func layout() {
        super.layout()
        place()
        // 높이가 바뀔 때만 다시 건다 (다시 걸면 춤이 처음부터라 튄다)
        if bounds.height != laidOutHeight {
            laidOutHeight = bounds.height
            restart()
        }
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        restart() // 창에서 빠졌다 돌아오면(목록 재사용·노치 패널 다시 열기) 다시 건다
    }

    func update(paused: Bool, color: NSColor) {
        let changed = paused != self.paused
        self.paused = paused
        if color != self.color {
            self.color = color
            quietly { for bar in bars { bar.backgroundColor = color.cgColor } }
        }
        if changed { restart() }
    }

    private func quietly(_ body: () -> Void) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        body()
        CATransaction.commit()
    }

    private func place() {
        let total = Self.barWidth * 3 + Self.gap * 2
        let x0 = (bounds.width - total) / 2
        quietly {
            for (i, bar) in bars.enumerated() {
                bar.backgroundColor = color.cgColor
                bar.position = CGPoint(x: x0 + CGFloat(i) * (Self.barWidth + Self.gap) + Self.barWidth / 2, y: 0)
            }
        }
    }

    private func restart() {
        let full = bounds.height
        guard full > 0 else { return }
        quietly {
            for (i, bar) in bars.enumerated() {
                bar.removeAnimation(forKey: "eq")
                bar.bounds = CGRect(x: 0, y: 0, width: Self.barWidth, height: full * Self.rest[i])
            }
        }
        guard !paused, window != nil else { return }
        for (i, bar) in bars.enumerated() {
            // |sin| 한 주기(π/속도)를 점 몇 개로 그리고 부드럽게 잇는다. 막대마다 위상(+i)을 시간으로 옮겨 어긋나게
            let w = Self.speeds[i]
            let steps = 16
            let a = CAKeyframeAnimation(keyPath: "bounds.size.height")
            a.values = (0...steps).map { k in full * (0.3 + 0.7 * abs(sin(Double.pi * Double(k) / Double(steps)))) }
            a.calculationMode = .cubic
            a.duration = Double.pi / w
            a.timeOffset = (Double(i) / w).truncatingRemainder(dividingBy: a.duration)
            a.repeatCount = .infinity
            a.isRemovedOnCompletion = false
            bar.add(a, forKey: "eq")
        }
    }
}

struct LikeButton: View {
    @Environment(AppStore.self) private var store
    let itunesId: Int
    var size: CGFloat = 32
    var icon: CGFloat = 16
    @State private var hovering = false
    var body: some View {
        let liked = store.isLiked(itunesId)
        Button { Task { await store.toggleLike(itunesId) } } label: {
            Image(systemName: liked ? "heart.fill" : "heart")
                .font(.system(size: icon, weight: .medium))
                .foregroundStyle(liked ? Theme.accent : hovering ? Theme.fg : Theme.faint)
                .frame(width: size, height: size)
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle(pressed: 0.85))
        .onHover { hovering = $0 }
        .help(liked ? "좋아요 취소" : "좋아요")
        .accessibilityLabel(liked ? "좋아요 취소" : "좋아요")
    }
}

/// 서버가 아직 곡을 준비 중일 때 (찾는 중·받는 중·실패)
struct StatusBadge: View {
    let status: String
    var body: some View {
        let failed = status == "failed"
        HStack(spacing: 3) {
            if !failed && status != "pending" { ProgressView().controlSize(.mini).tint(Theme.accent) }
            Text(STATUS_LABEL[status] ?? status).lineLimit(1).fixedSize() // 좁은 줄에선 옆의 아티스트가 줄어든다 (두 줄로 접히지 않게)
        }
        .font(.pd(11, .medium))
        .foregroundStyle(failed ? Theme.danger : Theme.accent)
        .padding(.horizontal, 6).padding(.vertical, 1)
        .background(Capsule().fill((failed ? Theme.danger : Theme.accent).opacity(0.15)))
    }
}

/// 둥근 아이콘 버튼 (웹 grid size-8 place-items-center rounded-full text-dim hover:bg-white/10 hover:text-fg)
struct IconButton: View {
    let systemName: String
    var size: CGFloat = 32
    var icon: CGFloat = 16
    var tint: Color = Theme.dim
    var hoverTint: Color = Theme.fg
    var active = false
    var help: LocalizedStringKey = ""
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: icon, weight: .medium))
                .foregroundStyle(active ? Theme.accent : hovering ? hoverTint : tint)
                .frame(width: size, height: size)
                .background(Circle().fill(hovering ? Color.white.opacity(0.1) : .clear))
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle(pressed: 0.9))
        .onHover { hovering = $0 }
        .help(help)
        .accessibilityLabel(help)
    }
}

/// 흰 원형 재생 버튼 (카드·타일 위에 뜨는 것)
struct RoundPlay: View {
    var size: CGFloat = 40
    var body: some View {
        Image(systemName: "play.fill")
            .font(.system(size: size * 0.38, weight: .bold))
            .offset(x: size * 0.03)
            .foregroundStyle(Theme.bg)
            .frame(width: size, height: size)
            .background(Circle().fill(Theme.fg))
            .shadow(color: .black.opacity(0.4), radius: 8, y: 4)
    }
}

struct Chips: View {
    let options: [(value: String, label: String)]
    let value: String
    let onChange: (String) -> Void
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(options, id: \.value) { o in
                    ChipButton(label: o.label, selected: o.value == value) { onChange(o.value) }
                }
            }
        }
    }
}

struct ChipButton: View {
    let label: String
    let selected: Bool
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            Text(label)
                .font(.pd(13, .medium))
                .foregroundStyle(selected ? Theme.bg : Theme.fg)
                .padding(.horizontal, 14).padding(.vertical, 6)
                .background(Capsule().fill(selected ? Theme.fg : hovering ? Theme.chipHover : Theme.chip))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

struct PageTitle<Right: View>: View {
    let title: LocalizedStringKey
    var sub: LocalizedStringKey? = nil
    @ViewBuilder var right: Right
    var body: some View {
        HStack(alignment: .bottom, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.pd(36, .bold)).tracking(-0.5).lineLimit(1)
                if let sub { Text(sub).font(.pd(14)).foregroundStyle(Theme.dim) }
            }
            Spacer(minLength: 0)
            right
        }
        .padding(.horizontal, 32).padding(.top, 56).padding(.bottom, 16) // 56: 창 맨 위 도구 막대(뒤로 단추) 아래
    }
}

extension PageTitle where Right == EmptyView {
    init(_ title: LocalizedStringKey, sub: LocalizedStringKey? = nil) {
        self.title = title
        self.sub = sub
        right = EmptyView()
    }
}

struct ErrorNote: View {
    let error: Error?
    var retry: (() -> Void)? = nil
    var body: some View {
        HStack(spacing: 8) {
            Text(error?.localizedDescription ?? String(localized: "불러오지 못했어요"))
            if let retry { Button("다시 시도", action: retry).buttonStyle(.link) }
        }
        .font(.pd(14))
        .foregroundStyle(Color(hex: 0xFECACA))
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12).fill(Theme.danger.opacity(0.1)))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.danger.opacity(0.3)))
        .padding(.horizontal, 32)
    }
}

/// 반짝이며 기다리는 자리 (웹 .skeleton)
struct Skeleton: View {
    var radius: CGFloat = 4
    @State private var on = false
    var body: some View {
        RoundedRectangle(cornerRadius: radius)
            .fill(Color(hex: on ? 0x202027 : 0x17171C))
            .onAppear { withAnimation(.easeInOut(duration: 0.7).repeatForever(autoreverses: true)) { on = true } }
    }
}

struct EmptyNote: View {
    let text: LocalizedStringKey
    var body: some View {
        Text(text).font(.pd(15)).foregroundStyle(Theme.dim).frame(maxWidth: .infinity).padding(.top, 40)
    }
}

// MARK: - 선반 · 카드 (홈)

/// 가로로 넘기는 선반
/// 가로로 넘기는 선반 (홈). 머리 오른쪽 ‹ ›로 한 화면 가까이 넘긴다 (휠만 있는 마우스로는 가로로 못 넘긴다)
struct Shelf<Content: View, Action: View>: View {
    /// 넘겨 둔 자리를 기억하는 이름 (제목은 언어마다 다르다)
    let id: String
    let title: String
    var sub: String? = nil
    @ViewBuilder var action: Action
    @ViewBuilder var content: Content
    @State private var position = ScrollPosition(edge: .leading)
    @State private var geo = Geo()
    /// 넘기는 중인 목표 (움직이는 사이에 또 누르면 여기서부터 한 장 더)
    @State private var aim: (x: CGFloat, at: Date)?
    /// 넘겨 둔 자리를 기록 칸마다 기억 (뒤로 돌아오면 그대로. PageScroll과 같은 규칙)
    @Environment(AppStore.self) private var store
    @Environment(\.pageMemory) private var memory
    @State private var restored = Flag()
    private final class Flag { var on = false }

    /// 가로 스크롤 상태: 지금 위치 · 보이는 폭 · 전체 폭.
    /// 본문이 사이드바 밑까지 깔려서 왼쪽에 사이드바 폭만큼 여백(contentInsets)이 붙는다 → 그만큼 더해 0부터 세고, scrollTo(x:)도 같은 기준이다
    private struct Geo: Equatable {
        var x: CGFloat = 0
        var view: CGFloat = 0
        var content: CGFloat = 0
        var atStart: Bool { x <= 4 }
        var atEnd: Bool { x + view >= content - 4 }
    }


    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .bottom) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.pd(20, .bold)).tracking(-0.3)
                    if let sub { Text(sub).font(.pd(14)).foregroundStyle(Theme.faint).lineLimit(1) }
                }
                Spacer()
                action
                if geo.content > geo.view + 4 {
                    HStack(spacing: 4) {
                        ShelfArrow(systemName: "chevron.left", label: String(localized: "\(title) 앞으로 넘기기")) { page(-1) }.disabled(geo.atStart)
                        ShelfArrow(systemName: "chevron.right", label: String(localized: "\(title) 뒤로 넘기기")) { page(1) }.disabled(geo.atEnd)
                    }
                    .padding(.leading, 8)
                }
            }
            .padding(.horizontal, 32)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 16) { content }
                    .padding(.horizontal, 32).padding(.bottom, 4)
            }
            .scrollPosition($position)
            .onScrollGeometryChange(for: Geo.self) { g in
                Geo(x: g.contentOffset.x + g.contentInsets.leading, view: g.containerSize.width, content: g.contentSize.width)
            } action: { _, now in
                geo = now
                if E2E.enabled && memory.visit == store.visitId { E2E.liveShelves[id] = now.x }
                if restored.on && memory.visit == store.visitId { memory.shelves[id] = now.x }
            }
            .task {
                if let x = memory.shelves[id], x > 1 {
                    let until = Date().addingTimeInterval(1)
                    while geo.content - geo.view < x - 1 && Date() < until { try? await Task.sleep(for: .milliseconds(16)) }
                    position.scrollTo(x: min(x, max(0, geo.content - geo.view)))
                    try? await Task.sleep(for: .milliseconds(80))
                }
                restored.on = true
                if E2E.enabled { E2E.scrollShelf[id] = { x in position.scrollTo(x: x) } }
            }

        }
    }

    /// 한 화면의 85%쯤 넘기되 카드 시작에 맞춰 멈춘다 (웹 Shelf page와 같은 규칙, 이동 곡선)
    private func page(_ dir: CGFloat) {
        let from = aim.flatMap { Date().timeIntervalSince($0.at) < 0.45 ? $0.x : nil } ?? geo.x
        let want = from + dir * geo.view * 0.85
        let step: CGFloat = 164 + 16 // 카드 하나 + 사이 간격: 넘긴 뒤 카드 시작에 맞춰 멈춘다
        let snapped = (want / step).rounded() * step
        let x = min(max(0, geo.content - geo.view), max(0, snapped))
        aim = (x, Date())
        withAnimation(Motion.move(0.45)) { position.scrollTo(x: x) }
    }
}

/// 선반 머리의 ‹ › 버튼
private struct ShelfArrow: View {
    let systemName: String
    let label: String
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            Image(systemName: systemName).font(.system(size: 13, weight: .semibold))
                .foregroundStyle(hovering && enabled ? Theme.fg : Theme.dim)
                .frame(width: 32, height: 32)
                .background(Circle().fill(Color.white.opacity(hovering && enabled ? 0.12 : 0.06)))
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle(pressed: 0.9))
        .opacity(enabled ? 1 : 0.3)
        .onHover { hovering = $0 }
        .help(label)
        .accessibilityLabel(label)
    }
}

extension Shelf where Action == EmptyView {
    init(id: String, title: String, sub: String? = nil, @ViewBuilder content: () -> Content) {
        self.id = id
        self.title = title
        self.sub = sub
        action = EmptyView()
        self.content = content()
    }
}

/// 정사각 아트 카드 (곡)
struct TrackCard: View {
    @Environment(AppStore.self) private var store
    let track: Track
    var badge: String? = nil
    let onPlay: () -> Void
    @State private var hovering = false

    var body: some View {
        let active = store.engine.currentItem?.itunesId == track.itunesId
        // 오프라인이고 이 기기에 없는 곡: 흐리게, 눌러도 재생하지 않는다
        let off = store.unavailable(track.itunesId)
        let play = off ? { store.toast(String(localized: "오프라인이에요. 이 기기에 저장한 곡만 들을 수 있어요")) } : onPlay
        VStack(alignment: .leading, spacing: 0) {
            Artwork(track.artworkUrl, size: 400, radius: 12)
                .frame(width: 164, height: 164)
                .shadow(color: .black.opacity(0.3), radius: 10, y: 6)
                .overlay(alignment: .bottomTrailing) {
                    RoundPlay(size: 40).padding(8).opacity(hovering ? 1 : 0).offset(y: hovering ? 0 : 4)
                        .animation(.easeOut(duration: 0.15), value: hovering)
                }
                .overlay(alignment: .topLeading) {
                    if active {
                        Eq(paused: !store.engine.isPlaying).frame(width: 28, height: 28).background(Circle().fill(.black.opacity(0.6))).padding(8)
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if let badge {
                        Text(badge).font(.pd(11, .medium)).foregroundStyle(.white.opacity(0.9))
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .background(Capsule().fill(.black.opacity(0.6))).padding(8)
                    }
                }
            Text(track.title).font(.pd(14, .medium)).foregroundStyle(active ? Theme.accent : Theme.fg).lineLimit(1).padding(.top, 8)
            HStack(spacing: 6) {
                SourceBadge.of(youtube: track.isYoutube, upload: track.isUpload)
                Text(track.artist).font(.pd(13)).foregroundStyle(Theme.dim).lineLimit(1)
            }
        }
        .frame(width: 164, alignment: .leading)
        .opacity(off ? 0.4 : 1)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .onTapGesture(perform: play)
        .contextMenu { TrackMenuItems(track: track) }
        .trackAccess(track, active: active, radius: 14, inset: -4, onPlay: play)
        .accessibilityIdentifier("track-card")
    }
}

struct ShelfSkeleton: View {
    var body: some View {
        HStack(spacing: 16) {
            ForEach(0..<7, id: \.self) { _ in
                VStack(alignment: .leading, spacing: 6) {
                    Skeleton(radius: 12).frame(width: 164, height: 164)
                    Skeleton().frame(width: 120, height: 14)
                    Skeleton().frame(width: 80, height: 12)
                }
            }
        }
        .padding(.horizontal, 32)
        .frame(maxWidth: .infinity, alignment: .leading)
        .clipped()
    }
}

/// 앱 로고 = 워드마크 "midify." (Instrument Serif Italic + 라임 점). 웹 components/Brand.tsx와 같은 비율
struct Logo: View {
    var size: CGFloat = 28
    var body: some View {
        HStack(alignment: .lastTextBaseline, spacing: 0) {
            Text("midify").font(.serif(size, italic: true)).foregroundStyle(Brand.cream)
            BrandDot(size: size)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("midify")
    }
}

/// 워드마크의 라임 점 (마침표 자리): 지름 0.19em, 앞 글자에서 0.07em, 기준선 위
struct BrandDot: View {
    var size: CGFloat
    var body: some View {
        Circle().fill(Brand.lime)
            .frame(width: size * 0.19, height: size * 0.19)
            .padding(.leading, size * 0.07)
            .alignmentGuide(.lastTextBaseline) { $0[.bottom] }
    }
}

// MARK: - 접근성: 탭 제스처로 만든 카드·행을 버튼처럼

/// 보이스오버엔 이름 붙은 버튼 하나로, 키보드 탐색(시스템 설정 › 키보드 › 키보드 탐색)을 켜면 Tab으로 와서 Return으로 누른다.
/// 웹은 진짜 <button>·<a>라 저절로 되는 것. 포커스 테두리는 키보드로 왔을 때만 (웹 :focus-visible)
struct Pressable: ViewModifier {
    let label: String
    var value: LocalizedStringKey = ""
    var hint: LocalizedStringKey = ""
    var radius: CGFloat = 8
    var inset: CGFloat = 0
    let action: () -> Void
    @FocusState private var focused: Bool

    func body(content: Content) -> some View {
        content
            .focusable(interactions: .activate)
            .focused($focused)
            .focusEffectDisabled()
            .overlay {
                if focused {
                    RoundedRectangle(cornerRadius: radius).stroke(Theme.accent, lineWidth: 2).padding(inset).allowsHitTesting(false)
                }
            }
            .onKeyPress(.return) {
                action()
                return .handled
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityValue(value)
            .accessibilityHint(hint)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { action() }
    }
}

/// 곡 행·카드: 이름은 "제목, 아티스트", 누르면 재생, 곡 메뉴는 보이스오버 '동작'(VO-⌘-스페이스)으로도
private struct TrackAccess: ViewModifier {
    @Environment(AppStore.self) private var store
    let track: Track
    let active: Bool
    var extra: [MenuExtra] = []
    var radius: CGFloat
    var inset: CGFloat
    let onPlay: () -> Void

    func body(content: Content) -> some View {
        let id = track.itunesId
        let liked = store.isLiked(id)
        content
            .modifier(Pressable(label: "\(track.title), \(track.artist)",
                                value: active ? (store.engine.isPlaying ? "재생 중" : "일시정지됨") : "",
                                hint: "재생", radius: radius, inset: inset, action: onPlay))
            .accessibilityActions {
                Button("다음에 재생") { Task { await store.enqueue([id], mode: "next") } }
                Button("큐 맨 뒤에 추가") { Task { await store.enqueue([id], mode: "append") } }
                Button(liked ? "좋아요 취소" : "좋아요") { Task { await store.toggleLike(id) } }
                ForEach(extra) { e in Button(e.label) { e.run() } }
            }
    }
}

extension View {
    func pressable(_ label: String, value: LocalizedStringKey = "", hint: LocalizedStringKey = "", radius: CGFloat = 8, inset: CGFloat = 0,
                   action: @escaping () -> Void) -> some View {
        modifier(Pressable(label: label, value: value, hint: hint, radius: radius, inset: inset, action: action))
    }

    func trackAccess(_ track: Track, active: Bool, extra: [MenuExtra] = [], radius: CGFloat = 8, inset: CGFloat = 0,
                     onPlay: @escaping () -> Void) -> some View {
        modifier(TrackAccess(track: track, active: active, extra: extra, radius: radius, inset: inset, onPlay: onPlay))
    }
}

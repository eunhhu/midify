import AppKit
import SwiftUI

// MARK: - 이미지

/// 앨범 아트 캐시 (스크롤해도 다시 받지 않게)
@MainActor
final class ImageLoader {
    static let shared = ImageLoader()
    private let cache = NSCache<NSURL, NSImage>()
    private var inflight: [URL: Task<NSImage?, Never>] = [:]

    init() { cache.countLimit = 600 }

    func cached(_ url: URL) -> NSImage? { cache.object(forKey: url as NSURL) }

    func load(_ url: URL) async -> NSImage? {
        if let img = cached(url) { return img }
        if let t = inflight[url] { return await t.value }
        let t = Task<NSImage?, Never> {
            guard let (data, _) = try? await URLSession.shared.data(from: url) else { return nil }
            return NSImage(data: data)
        }
        inflight[url] = t
        let img = await t.value
        inflight[url] = nil
        if let img { cache.setObject(img, forKey: url as NSURL) }
        return img
    }
}

/// iTunes CDN은 경로의 크기만 바꾸면 작은 이미지를 준다 → 목록에선 작게 (웹 Artwork와 같은 규칙)
func artworkURL(_ s: String?, size: Int?) -> URL? {
    guard let s else { return nil }
    guard let size else { return URL(string: s) }
    return URL(string: s.replacingOccurrences(of: #"/\d+x\d+bb\.jpg$"#, with: "/\(size)x\(size)bb.jpg", options: .regularExpression))
}

/// 앨범 아트. 없거나 실패하면 차분한 자리표시
struct Artwork: View {
    let url: URL?
    var radius: CGFloat = 6
    @State private var image: NSImage?

    init(_ s: String?, size: Int? = nil, radius: CGFloat = 6) {
        url = artworkURL(s, size: size)
        self.radius = radius
        _image = State(initialValue: url.flatMap { ImageLoader.shared.cached($0) })
    }

    var body: some View {
        Rectangle()
            .fill(Theme.raise)
            .overlay {
                if let image {
                    Image(nsImage: image).resizable().scaledToFill()
                } else {
                    Image(systemName: "opticaldisc").font(.system(size: 18, weight: .light)).foregroundStyle(Theme.faint)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
            .task(id: url) {
                guard let url else { image = nil; return }
                if let c = ImageLoader.shared.cached(url) { image = c; return }
                image = nil // 받는 동안 이전 곡 아트를 띄워 두지 않게
                let img = await ImageLoader.shared.load(url)
                // 곡이 빨리 바뀌면 늦게 끝난 이전 다운로드가 새 아트를 덮어쓰던 문제 (취소돼도 공유 다운로드는 끝까지 돈다)
                guard !Task.isCancelled else { return }
                image = img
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

/// 재생 중 표시 (막대 세 개)
struct Eq: View {
    var paused: Bool
    var color: Color = Theme.accent
    /// 움직임 줄이기: 막대 춤을 멈추고 서 있는 모양만 (웹 prefers-reduced-motion과 같음)
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        let paused = paused || reduceMotion
        TimelineView(.animation(minimumInterval: 1 / 30, paused: paused)) { ctx in
            let t = ctx.date.timeIntervalSinceReferenceDate
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(0..<3, id: \.self) { i in
                    let h = paused ? [0.45, 0.8, 0.6][i] : 0.3 + 0.7 * abs(sin(t * [5.1, 3.7, 4.4][i] + Double(i)))
                    Capsule().fill(color).frame(width: 3, height: 14 * h)
                }
            }
            .frame(height: 14, alignment: .bottom)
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
            Text(STATUS_LABEL[status] ?? status)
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
    var help: String = ""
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
    let title: String
    var sub: String? = nil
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
    init(_ title: String, sub: String? = nil) {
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
            Text(error?.localizedDescription ?? "불러오지 못했어요")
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
    let text: String
    var body: some View {
        Text(text).font(.pd(15)).foregroundStyle(Theme.dim).frame(maxWidth: .infinity).padding(.top, 40)
    }
}

// MARK: - 선반 · 카드 (홈)

/// 가로로 넘기는 선반
/// 가로로 넘기는 선반 (홈). 머리 오른쪽 ‹ ›로 한 화면 가까이 넘긴다 (휠만 있는 마우스로는 가로로 못 넘긴다)
struct Shelf<Content: View, Action: View>: View {
    let title: String
    var sub: String? = nil
    @ViewBuilder var action: Action
    @ViewBuilder var content: Content
    @State private var position = ScrollPosition(edge: .leading)
    @State private var geo = Geo()
    /// 넘기는 중인 목표 (움직이는 사이에 또 누르면 여기서부터 한 장 더)
    @State private var aim: (x: CGFloat, at: Date)?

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
                        ShelfArrow(systemName: "chevron.left", label: "\(title) 앞으로 넘기기") { page(-1) }.disabled(geo.atStart)
                        ShelfArrow(systemName: "chevron.right", label: "\(title) 뒤로 넘기기") { page(1) }.disabled(geo.atEnd)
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
            } action: { _, now in geo = now }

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
    init(title: String, sub: String? = nil, @ViewBuilder content: () -> Content) {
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
            Text(track.artist).font(.pd(13)).foregroundStyle(Theme.dim).lineLimit(1)
        }
        .frame(width: 164, alignment: .leading)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .onTapGesture(perform: onPlay)
        .contextMenu { TrackMenuItems(track: track) }
        .trackAccess(track, active: active, radius: 14, inset: -4, onPlay: onPlay)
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
    var value: String = ""
    var hint: String = ""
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
    func pressable(_ label: String, value: String = "", hint: String = "", radius: CGFloat = 8, inset: CGFloat = 0,
                   action: @escaping () -> Void) -> some View {
        modifier(Pressable(label: label, value: value, hint: hint, radius: radius, inset: inset, action: action))
    }

    func trackAccess(_ track: Track, active: Bool, extra: [MenuExtra] = [], radius: CGFloat = 8, inset: CGFloat = 0,
                     onPlay: @escaping () -> Void) -> some View {
        modifier(TrackAccess(track: track, active: active, extra: extra, radius: radius, inset: inset, onPlay: onPlay))
    }
}

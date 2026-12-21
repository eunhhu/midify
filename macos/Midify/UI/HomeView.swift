import SwiftUI

struct HomeView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.contentWidth) private var width
    @State private var home = Remote<Home>("home")

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 36) {
                header

                if home.data == nil, Net.shared.offline {
                    // 오프라인이면 홈은 오지 않는다: 뼈대 대신 이 기기에 저장한 곡
                    SavedSection().padding(.horizontal, 24)
                    Text("오프라인이에요. 다시 연결되면 추천과 최근 들은 곡이 돌아와요.").font(.pd(14)).foregroundStyle(Theme.faint).padding(.horizontal, 32)
                } else if let e = home.error, home.data == nil { ErrorNote(error: e) { Task { await load() } } }

                if let d = home.data {
                    content(d)
                } else if home.error == nil && !Net.shared.offline {
                    VStack(spacing: 36) { ForEach(0..<3, id: \.self) { _ in ShelfSkeleton() } }
                }
            }
            .padding(.bottom, 40)
        }
        .scrollIndicators(.automatic)
        .task(id: store.revision) { await load() }
    }

    private func load() async { await home.load { try await APIClient.current.home() } }

    private var header: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(store.me.map { String(localized: "\($0.name)님,") } ?? " ").font(.pd(14)).foregroundStyle(Theme.dim)
            Text(greeting()).font(.pd(36, .bold)).tracking(-0.5)
            let cols = Array(repeating: GridItem(.flexible(), spacing: 8), count: width > 900 ? 4 : 2)
            LazyVGrid(columns: cols, spacing: 8) {
                QuickTile(title: String(localized: "좋아요한 곡"), onOpen: { store.go(.liked) }, onPlay: nil) {
                    ZStack {
                        Theme.likedGradient
                        Image(systemName: "heart.fill").font(.system(size: 18)).foregroundStyle(.white)
                    }
                }
                ForEach((home.data?.playlists ?? store.playlists).prefix(7)) { pl in
                    QuickTile(title: pl.name, onOpen: { store.go(.playlist(pl.id)) }, onPlay: { Task { await store.playPlaylist(pl.id) } }) {
                        Mosaic(urls: pl.artwork, radius: 0)
                    }
                }
            }
            .padding(.top, 24)
        }
        .padding(.horizontal, 32).padding(.top, 60).padding(.bottom, 8)
        .background(LinearGradient(colors: [Theme.accentStrong.opacity(0.15), .clear], startPoint: .top, endPoint: .bottom))
    }

    @ViewBuilder private func content(_ d: Home) -> some View {
        let ids = { (l: [Track]) in l.map(\.itunesId) }
        if !d.recent.isEmpty {
            Shelf(id: "recent", title: String(localized: "최근 들은 곡")) {
                ForEach(Array(d.recent.enumerated()), id: \.offset) { i, t in
                    TrackCard(track: t) { Task { await store.playTracks(ids(d.recent), startAt: i) } }
                }
            }
        }
        if !d.recommendations.isEmpty {
            Shelf(id: "recommended", title: String(localized: "추천"), sub: String(localized: "최근 들은 곡과 좋아요로 골랐어요")) {
                ForEach(Array(d.recommendations.enumerated()), id: \.offset) { _, t in
                    TrackCard(track: t, badge: t.reason.flatMap { REASON[$0] }) { Task { await store.playTracks([t.itunesId]) } }
                }
            }
        }
        // 회원들이 새로 올린 곡 (공개로 올린 것. 예전 서버는 없다)
        if let ups = d.uploads, !ups.isEmpty {
            Shelf(id: "uploads", title: String(localized: "새로 올라온 곡"), sub: String(localized: "회원들이 직접 올린 곡")) {
                ForEach(Array(ups.enumerated()), id: \.offset) { i, t in
                    TrackCard(track: t) { Task { await store.playTracks(ids(ups), startAt: i) } }
                }
            }
        }
        if let chart = d.chart, !chart.entries.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .bottom) {
                    Text(verbatim: "\(country(chart.country).flag) \(chartTitle(chart.country))").font(.pd(20, .bold)).tracking(-0.3)
                    Spacer()
                    LinkButton("모두 보기") { store.chartCountry = chart.country; store.go(.trending) }
                        .accessibilityLabel("인기 차트 모두 보기")
                }
                .padding(.horizontal, 8)
                // 넓으면 두 단: 1~5위 왼쪽, 6~10위 오른쪽 (웹과 같은 순서)
                let entries = Array(chart.entries.enumerated())
                let half = width > 1000 ? (entries.count + 1) / 2 : entries.count
                HStack(alignment: .top, spacing: 24) {
                    ForEach([entries.prefix(half), entries.dropFirst(half)].filter { !$0.isEmpty }, id: \.first!.offset) { col in
                        VStack(spacing: 0) {
                            ForEach(col, id: \.offset) { i, t in
                                TrackRow(track: t, rank: i + 1) { Task { await store.playTracks(ids(chart.entries), startAt: i) } }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .top)
                    }
                }
            }
            .padding(.horizontal, 24)
        }
        if d.recent.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text("처음 오셨네요 👋").font(.pd(18, .semibold))
                Text("곡을 검색해서 들어보세요. 들을수록 추천이 나에게 맞춰져요.").font(.pd(14)).foregroundStyle(Theme.dim)
                Button { store.go(.search) } label: {
                    Text("검색하러 가기").font(.pd(14, .semibold)).foregroundStyle(Theme.bg)
                        .padding(.horizontal, 20).padding(.vertical, 8).background(Capsule().fill(Theme.fg))
                }
                .buttonStyle(.plain).padding(.top, 12)
            }
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 16).fill(Theme.panel))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(Theme.line))
            .padding(.horizontal, 32)
        }
    }
}

/// 홈 위쪽 바로가기 타일 (좋아요 · 플레이리스트)
private struct QuickTile<Icon: View>: View {
    let title: String
    let onOpen: () -> Void
    let onPlay: (() -> Void)?
    @ViewBuilder var icon: Icon
    @State private var hovering = false
    var body: some View {
        HStack(spacing: 12) {
            icon.frame(width: 56, height: 56).clipped()
            Text(title).font(.pd(14, .semibold)).lineLimit(1)
            Spacer(minLength: 0)
            if let onPlay, hovering {
                Button(action: onPlay) {
                    Image(systemName: "play.fill").font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.bg)
                        .frame(width: 32, height: 32).background(Circle().fill(Theme.fg)).shadow(radius: 6)
                }
                .buttonStyle(PressStyle()).padding(.trailing, 12)
                .help("\(title) 재생")
            }
        }
        .background(RoundedRectangle(cornerRadius: 8).fill(Color.white.opacity(hovering ? 0.1 : 0.06)))
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .onTapGesture(perform: onOpen)
        .pressable(title, hint: "열기", action: onOpen)
        .accessibilityActions { if let onPlay { Button("재생", action: onPlay) } }
    }
}

/// '더 보기' 같은 글자 버튼
struct LinkButton: View {
    let label: LocalizedStringKey
    var size: CGFloat = 14
    let action: () -> Void
    @State private var hovering = false
    init(_ label: LocalizedStringKey, size: CGFloat = 14, action: @escaping () -> Void) {
        self.label = label
        self.size = size
        self.action = action
    }
    var body: some View {
        Button(action: action) {
            Text(label).font(.pd(size, .medium)).foregroundStyle(hovering ? Theme.fg : Theme.dim)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
    }
}

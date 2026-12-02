import SwiftUI

struct Sidebar: View {
    @Environment(AppStore.self) private var store

    private let nav: [(Route, String, String)] = [
        (.home, "홈", "house"),
        (.search, "검색", "magnifyingglass"),
        (.trending, "트렌딩", "chart.line.uptrend.xyaxis"),
        (.library, "보관함", "books.vertical"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Logo(size: 30).padding(.horizontal, 12).padding(.top, 40).padding(.bottom, 12)

            VStack(spacing: 2) {
                ForEach(nav, id: \.1) { route, label, icon in
                    NavRow(label: label, icon: icon, active: store.route == route) { store.go(route) }
                }
            }

            HStack {
                Text("내 플레이리스트").font(.pd(12, .semibold)).tracking(0.3).foregroundStyle(Theme.faint)
                Spacer()
                IconButton(systemName: "plus", size: 24, icon: 13, tint: Theme.faint, help: "새 플레이리스트") {
                    Task { await store.createPlaylist() }
                }
            }
            .padding(.horizontal, 12).padding(.top, 16)

            ScrollView {
                VStack(spacing: 2) {
                    LibraryRow(active: store.route == .liked, action: { store.go(.liked) }) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 6).fill(Theme.likedGradient)
                            Image(systemName: "heart.fill").font(.system(size: 14)).foregroundStyle(.white)
                        }
                        .frame(width: 36, height: 36)
                    } text: {
                        Text("좋아요한 곡").font(.pd(14))
                    }
                    ForEach(store.playlists) { pl in
                        LibraryRow(active: store.route == .playlist(pl.id), action: { store.go(.playlist(pl.id)) }) {
                            Mosaic(urls: pl.artwork).frame(width: 36, height: 36)
                        } text: {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(pl.name).font(.pd(14)).lineLimit(1)
                                Text("\(pl.count)곡").font(.pd(12)).foregroundStyle(Theme.faint)
                            }
                        }
                    }
                }
            }
            .scrollIndicators(.never)

            NowPlayingCard()

            Button { store.go(.settings) } label: {
                HStack(spacing: 12) {
                    Text(String((store.me?.name ?? "?").prefix(1)).uppercased())
                        .font(.pd(12, .semibold))
                        .frame(width: 24, height: 24)
                        .background(Circle().fill(Theme.raise))
                    Text(store.me?.name ?? "…").font(.pd(14)).lineLimit(1)
                    Spacer()
                    Image(systemName: "gearshape").font(.system(size: 14))
                }
                .foregroundStyle(store.route == .settings ? Theme.fg : Theme.dim)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .contentShape(Rectangle())
                .hoverBackground(active: store.route == .settings)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("설정 · \(store.me?.name ?? "")")
            .padding(.top, 4)
        }
        .padding(12)
        .frame(width: 240)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Theme.panel.opacity(0.6))
        .overlay(alignment: .trailing) { Rectangle().fill(Theme.line).frame(width: 1) }
    }
}

private struct NavRow: View {
    let label: String
    let icon: String
    let active: Bool
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).font(.system(size: 17)).frame(width: 22)
                Text(label).font(.pd(15, .medium))
                Spacer()
            }
            .foregroundStyle(active || hovering ? Theme.fg : Theme.dim)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 8).fill(active ? Color.white.opacity(0.06) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityIdentifier("nav-\(label)")
    }
}

private struct LibraryRow<Icon: View, Label: View>: View {
    let active: Bool
    let action: () -> Void
    @ViewBuilder var icon: Icon
    @ViewBuilder var text: Label
    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                icon
                text
                Spacer(minLength: 0)
            }
            .padding(6)
            .contentShape(Rectangle())
            .hoverBackground(active: active)
        }
        .buttonStyle(.plain)
    }
}

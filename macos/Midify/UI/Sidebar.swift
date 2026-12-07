import SwiftUI

/// 맥 기본 사이드바 (RootView의 NavigationSplitView 왼쪽 열).
/// 반투명 바탕·선택 표시·방향키 이동·접기(도구 막대 버튼, ⌃⌘S)는 시스템이 그린다.
/// 위: 이동 4개 · 가운데: 좋아요한 곡 + 내 플레이리스트 · 맨 아래: 지금 곡 카드 + 내 이름(설정 창)
struct Sidebar: View {
    @Environment(AppStore.self) private var store

    private let nav: [(Route, String, String)] = [
        (.home, "홈", "house"),
        (.search, "검색", "magnifyingglass"),
        (.trending, "트렌딩", "chart.line.uptrend.xyaxis"),
        (.library, "보관함", "books.vertical"),
    ]

    /// 목록 선택 = 지금 화면. 사이드바에 없는 화면(재생 목록·관리)이면 아무것도 고르지 않은 상태.
    /// 재생 기록은 보관함 아래 화면이라 보관함을 골라 둔다
    private var selection: Binding<Route?> {
        Binding(
            get: { store.route == .history ? .library : store.route.inSidebar ? store.route : nil },
            set: { if let r = $0 { store.go(r) } }
        )
    }

    var body: some View {
        List(selection: selection) {
            Section {
                ForEach(nav, id: \.1) { route, label, icon in
                    Label(label, systemImage: icon)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                        // 재생 기록에선 보관함이 이미 골라져 있어 목록 선택이 바뀌지 않는다 → 눌러도 보관함으로 가게
                        .simultaneousGesture(TapGesture().onEnded { if route == .library && store.route == .history { store.go(.library) } })
                        .tag(route)
                        .accessibilityIdentifier("nav-\(label)")
                }
            }

            Section {
                Label {
                    Text("좋아요한 곡")
                } icon: {
                    RoundedRectangle(cornerRadius: 4).fill(Theme.likedGradient)
                        .overlay { Image(systemName: "heart.fill").font(.system(size: 9)).foregroundStyle(.white) }
                        .frame(width: 20, height: 20)
                }
                .tag(Route.liked)

                ForEach(store.playlists) { pl in
                    Label {
                        Text(pl.name).lineLimit(1)
                    } icon: {
                        Mosaic(urls: pl.artwork).frame(width: 20, height: 20).clipShape(RoundedRectangle(cornerRadius: 4))
                    }
                    .badge(pl.count)
                    .tag(Route.playlist(pl.id))
                }
            } header: {
                HStack {
                    Text("내 플레이리스트")
                    Spacer()
                    Button { Task { await store.createPlaylist() } } label: { Image(systemName: "plus") }
                        .buttonStyle(.borderless)
                        .help("새 플레이리스트 (⌘N)")
                        .accessibilityLabel("새 플레이리스트")
                }
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 4) {
                NowPlayingCard()
                SettingsLink {
                    HStack(spacing: 10) {
                        Text(String((store.me?.name ?? "?").prefix(1)).uppercased())
                            .font(.pd(11, .semibold))
                            .frame(width: 22, height: 22)
                            .background(Circle().fill(Theme.raise))
                        Text(store.me?.name ?? "…").lineLimit(1)
                        Spacer()
                        Image(systemName: "gearshape").foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("설정 (⌘,)")
                .accessibilityLabel("설정 · \(store.me?.name ?? "")")
            }
            .padding(10)
        }
    }
}

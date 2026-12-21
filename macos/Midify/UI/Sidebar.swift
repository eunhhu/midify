import SwiftUI

/// 맥 기본 사이드바 (RootView의 NavigationSplitView 왼쪽 열).
/// 반투명 바탕·선택 표시·방향키 이동·접기(도구 막대 버튼, ⌃⌘S)는 시스템이 그린다.
/// 위: 이동 4개 · 가운데: 좋아요한 곡 + 내 플레이리스트 · 맨 아래: 지금 곡 카드 + 내 이름(설정 창)
struct Sidebar: View {
    @Environment(AppStore.self) private var store

    private let nav: [(Route, LocalizedStringKey, String)] = [
        (.home, "홈", "house"),
        (.search, "검색", "magnifyingglass"),
        (.trending, "트렌딩", "chart.line.uptrend.xyaxis"),
        (.library, "보관함", "books.vertical"),
    ]

    /// 목록 선택 = 지금 화면. 사이드바에 없는 화면(재생 목록·관리)이면 아무것도 고르지 않은 상태.
    /// 재생 기록·올린 곡은 보관함 아래 화면이라 보관함을 골라 둔다
    private var selection: Binding<Route?> {
        Binding(
            get: { store.route.underLibrary ? .library : store.route.inSidebar ? store.route : nil },
            set: { if let r = $0 { store.go(r) } }
        )
    }

    var body: some View {
        List(selection: selection) {
            Section {
                ForEach(nav, id: \.0) { route, label, icon in
                    Label(label, systemImage: icon)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                        // 재생 기록·올린 곡에선 보관함이 이미 골라져 있어 목록 선택이 바뀌지 않는다 → 눌러도 보관함으로 가게
                        .simultaneousGesture(TapGesture().onEnded { if route == .library && store.route.underLibrary { store.go(.library) } })
                        .tag(route)
                        .accessibilityIdentifier("nav-\(route)")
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
                        HStack(spacing: 4) {
                            Text(pl.name).lineLimit(1)
                            // 공유 중 (링크를 가진 회원이 듣고 팔로우할 수 있다)
                            if pl.shareToken != nil {
                                Image(systemName: "link").font(.system(size: 9, weight: .semibold)).foregroundStyle(.secondary)
                                    .help("공유 중").accessibilityLabel("공유 중")
                            }
                        }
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

            // 공유받아 팔로우한 플레이리스트: 만든 사람이 곡을 바꾸면 같이 바뀐다
            if !store.followed.isEmpty {
                Section("공유받은 플레이리스트") {
                    ForEach(store.followed, id: \.shareToken) { pl in
                        Label {
                            VStack(alignment: .leading, spacing: 0) {
                                Text(pl.name).lineLimit(1)
                                Text("\(pl.owner)님의 플레이리스트").font(.system(size: 10.5)).foregroundStyle(.secondary).lineLimit(1)
                            }
                        } icon: {
                            Mosaic(urls: pl.artwork).frame(width: 20, height: 20).clipShape(RoundedRectangle(cornerRadius: 4))
                        }
                        .tag(Route.shared(pl.shareToken))
                        .contextMenu { FollowedMenuItems(pl: pl) }
                    }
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

/// 공유받은 플레이리스트 메뉴 (사이드바·보관함 우클릭): 재생 · 셔플 · 복사 · 팔로우 그만두기
struct FollowedMenuItems: View {
    @Environment(AppStore.self) private var store
    let pl: SharedPlaylistInfo
    var body: some View {
        Button { Task { await store.playShared(pl.shareToken) } } label: { Label("재생", systemImage: "play") }
        Button { Task { await store.playShared(pl.shareToken, shuffle: true) } } label: { Label("셔플 재생", systemImage: "shuffle") }
        Button { Task { if let c = await store.copyShared(pl.shareToken) { store.go(.playlist(c.id)) } } } label: {
            Label("내 플레이리스트로 복사", systemImage: "plus.square.on.square")
        }
        Divider()
        Button(role: .destructive) { Task { await store.setFollow(pl.shareToken, false) } } label: { Label("팔로우 그만두기", systemImage: "xmark") }
    }
}

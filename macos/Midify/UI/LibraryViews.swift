import SwiftUI

struct LibraryView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle(title: "보관함") {
                    HStack(spacing: 8) {
                        // 받은 공유 링크를 붙여 넣어 열기 (메신저에서 받은 /s/토큰 링크)
                        PillButton(label: "받은 링크로 열기", icon: "link") { Task { await store.openSharedLink() } }
                            .accessibilityIdentifier("open-shared-link")
                        PillButton(label: "새 플레이리스트", icon: "plus") { Task { await store.createPlaylist() } }
                    }
                }
                LazyVGrid(columns: Self.grid, alignment: .leading, spacing: 24) {
                    CoverTile(title: String(localized: "좋아요한 곡"), sub: nil, onOpen: { store.go(.liked) }, onPlay: nil) {
                        ZStack {
                            Theme.likedGradientWide
                            Image(systemName: "heart.fill").font(.system(size: 46)).foregroundStyle(.white).shadow(radius: 4)
                        }
                    }
                    // 직접 올린 음원 (서버에 ffmpeg가 있을 때만)
                    if store.uploadConfig?.enabled == true {
                        CoverTile(title: String(localized: "올린 곡"), sub: nil, onOpen: { store.go(.uploads) }, onPlay: nil) {
                            ZStack {
                                LinearGradient(colors: [Color(hex: 0x10B981), Color(hex: 0x14B8A6), Color(hex: 0x22D3EE)], startPoint: .topLeading, endPoint: .bottomTrailing)
                                Image(systemName: "square.and.arrow.up").font(.system(size: 44, weight: .medium)).foregroundStyle(.white).shadow(radius: 4)
                            }
                        }
                        .accessibilityIdentifier("uploads-tile")
                    }
                    ForEach(store.playlists) { pl in
                        CoverTile(title: pl.name, sub: String(localized: "\(pl.count)곡"), onOpen: { store.go(.playlist(pl.id)) }, onPlay: { Task { await store.playPlaylist(pl.id) } },
                                  shared: pl.shareToken != nil) {
                            Mosaic(urls: pl.artwork, radius: 0)
                        }
                    }
                }
                .padding(.horizontal, 32)
                // 공유받은 플레이리스트: 만든 사람이 곡을 바꾸면 같이 바뀐다
                if !store.followed.isEmpty {
                    Text("공유받은 플레이리스트").font(.pd(20, .bold)).tracking(-0.3)
                        .padding(.horizontal, 32).padding(.top, 40).padding(.bottom, 12)
                    LazyVGrid(columns: Self.grid, alignment: .leading, spacing: 24) {
                        ForEach(store.followed, id: \.shareToken) { pl in
                            CoverTile(title: pl.name, sub: String(localized: "\(pl.owner)님의 플레이리스트"), onOpen: { store.go(.shared(pl.shareToken)) },
                                      onPlay: { Task { await store.playShared(pl.shareToken) } }) {
                                Mosaic(urls: pl.artwork, radius: 0)
                            }
                            .contextMenu { FollowedMenuItems(pl: pl) }
                        }
                    }
                    .padding(.horizontal, 32)
                }
                // 최근 들은 곡 10개, 더 길게는 '모두 보기' → 재생 기록. 곡을 누르면 홈의 '최근 들은 곡'처럼 이 목록을 그 곡부터
                // 이 기기에 저장한 곡 (오프라인이면 여기서 바로 듣는다)
                SavedSection().padding(.horizontal, 24).padding(.top, 40)
                RecentPlays { items, i in Task { await store.playTracks(items.map(\.itunesId), startAt: i) } }
                    .padding(.horizontal, 24).padding(.top, 40)
            }
            .padding(.bottom, 40)
        }
        .task(id: store.revision) {
            async let a: Void = store.loadPlaylists()
            async let b: Void = store.loadFollowed()
            async let c: Void = store.loadUploadConfig()
            _ = await (a, b, c)
        }
    }

    private static let grid = [GridItem(.adaptive(minimum: 170, maximum: 240), spacing: 16, alignment: .top)]
}

/// 둥근 글자 단추 (보관함 머리의 '새 플레이리스트' 같은 것)
struct PillButton: View {
    let label: LocalizedStringKey
    let icon: String
    var active = false
    let action: () -> Void
    @State private var hovering = false
    @Environment(\.compactActions) private var compact
    var body: some View {
        Button(action: action) {
            if compact {
                Image(systemName: icon).font(.system(size: 16, weight: .medium))
                    .foregroundStyle(active ? Theme.accent : Theme.fg)
                    .frame(width: 44, height: 44)
                    .background(Circle().fill(Color.white.opacity(hovering ? 0.12 : 0.08)))
                    .contentShape(Circle())
                    .help(Text(label)) // 글자가 없으니 이름은 도움말로 (단추 밖의 도움말이 있으면 그게 먼저)
            } else {
                Label(label, systemImage: icon)
                    .font(.pd(14, .medium))
                    .foregroundStyle(active ? Theme.accent : Theme.fg)
                    .padding(.horizontal, 16).padding(.vertical, 8)
                    .background(Capsule().fill(Color.white.opacity(hovering ? 0.12 : 0.08)))
                    .contentShape(Capsule())
            }
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityLabel(Text(label))
    }
}

/// 정사각 커버 + 제목 (보관함의 플레이리스트, 아티스트 화면의 앨범)
struct CoverTile<Cover: View>: View {
    let title: String
    let sub: String?
    let onOpen: () -> Void
    let onPlay: (() -> Void)?
    /// 공유 중인 내 플레이리스트 (제목 옆에 고리 표시)
    var shared = false
    @ViewBuilder var cover: Cover
    @State private var hovering = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Color.clear
                .aspectRatio(1, contentMode: .fit)
                .overlay { cover }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .shadow(color: .black.opacity(0.3), radius: 10, y: 6)
                .overlay(alignment: .bottomTrailing) {
                    if let onPlay {
                        Button(action: onPlay) { RoundPlay(size: 44) }
                            .buttonStyle(PressStyle())
                            .padding(8)
                            .opacity(hovering ? 1 : 0).offset(y: hovering ? 0 : 4)
                            .animation(.easeOut(duration: 0.15), value: hovering)
                            .help("\(title) 재생")
                    }
                }
            HStack(spacing: 4) {
                Text(title).font(.pd(14, .semibold)).lineLimit(1)
                if shared {
                    Image(systemName: "link").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.faint)
                        .help("공유 중").accessibilityLabel("공유 중")
                }
            }
            .padding(.top, 8)
            if let sub { Text(sub).font(.pd(13)).foregroundStyle(Theme.dim).lineLimit(1) }
        }
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .onTapGesture(perform: onOpen)
        .pressable([title, sub].compactMap { $0 }.joined(separator: ", "), hint: "열기", radius: 14, inset: -4, action: onOpen)
        .accessibilityActions { if let onPlay { Button("재생", action: onPlay) } }
    }
}

/// 큰 커버 + 제목 + 재생/셔플 버튼
struct CollectionHeader<Cover: View, Extra: View>: View {
    let kind: LocalizedStringKey
    let title: String
    let sub: String
    var disabled = false
    /// 둥근 커버 (아티스트)
    var round = false
    /// 부제 맨 앞의 링크 (앨범 화면의 아티스트 이름)
    var lead: (label: String, open: () -> Void)? = nil
    let onPlay: () -> Void
    let onShuffle: () -> Void
    @ViewBuilder var cover: Cover
    @ViewBuilder var extra: Extra

    var body: some View {
        HStack(alignment: .bottom, spacing: 24) {
            Color.clear.frame(width: 208, height: 208)
                .overlay { cover }
                .clipShape(round ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: 12, style: .continuous)))
                .shadow(color: .black.opacity(0.5), radius: 24, y: 12)
            VStack(alignment: .leading, spacing: 0) {
                Text(kind).font(.pd(12, .semibold)).foregroundStyle(Theme.dim)
                Text(title).font(.pd(48, .bold)).tracking(-1).lineLimit(2).minimumScaleFactor(0.5).padding(.top, 4)
                HStack(spacing: 0) {
                    if let lead {
                        ArtistLink(lead.label, action: lead.open)
                        if !sub.isEmpty { Text(" · ") }
                    }
                    Text(sub)
                }
                .font(.pd(14)).foregroundStyle(Theme.dim).lineLimit(1).padding(.top, 8)
                // 단추 줄은 자리에 맞춘다: 다 들어가면 그대로 → 아니면 글자 단추를 아이콘만 → 그래도 넘치면 이 줄만 옆으로 밀어 본다.
                // 줄이 고정 폭이면 오른쪽 패널을 연 좁은 창에서 화면이 창보다 넓어져 창 내용 전체(사이드바까지)가 양옆으로 잘린다
                ViewThatFits(in: .horizontal) {
                    actions(compact: false)
                    actions(compact: true)
                    ScrollView(.horizontal, showsIndicators: false) {
                        actions(compact: true).padding(.vertical, 14).padding(.trailing, 4) // 재생 단추 그림자가 잘리지 않게
                    }
                    .padding(.vertical, -14)
                }
                .padding(.top, 20)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 32).padding(.top, 64).padding(.bottom, 20)
        .background(LinearGradient(colors: [Color.white.opacity(0.07), .clear], startPoint: .top, endPoint: .bottom))
    }

    private func actions(compact: Bool) -> some View {
                HStack(spacing: 12) {
                    Button(action: onPlay) {
                        Image(systemName: "play.fill").font(.system(size: 22, weight: .bold)).offset(x: 1)
                            .foregroundStyle(.white)
                            .frame(width: 56, height: 56)
                            .background(Circle().fill(Theme.accentStrong))
                            .shadow(color: Theme.accentStrong.opacity(0.3), radius: 10, y: 4)
                    }
                    .buttonStyle(PressStyle(pressed: 0.95))
                    .help("재생")
                    .accessibilityLabel("재생")
                    .disabled(disabled)
                    .opacity(disabled ? 0.4 : 1)
                    IconButton(systemName: "shuffle", size: 44, icon: 18, help: "셔플 재생", action: onShuffle)
                        .disabled(disabled)
                        .opacity(disabled ? 0.4 : 1)
                    extra // 이름 바꾸기·삭제는 빈 플레이리스트에서도 된다
                }
                .environment(\.compactActions, compact)
    }
}

extension EnvironmentValues {
    /// 머리 단추 줄이 좁을 때 글자 단추(오프라인 저장·공유 중·팔로우)를 아이콘만으로 (CollectionHeader가 켠다)
    @Entry var compactActions = false
}

struct PlaylistView: View {
    @Environment(AppStore.self) private var store
    let id: Int
    @State private var pl: Remote<PlaylistDetail>

    init(id: Int) {
        self.id = id
        _pl = State(initialValue: Remote<PlaylistDetail>("playlist:\(id)"))
    }

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                // 오프라인이면 이 기기에 저장해 둔 사본으로
                let saved = pl.data == nil && Net.shared.offline ? OfflineStore.shared.playlistSnapshot(id) : nil
                if pl.data == nil, saved == nil, Net.shared.offline {
                    Text("오프라인이에요. 이 플레이리스트는 이 기기에 저장하지 않았어요.").font(.pd(15)).foregroundStyle(Theme.dim).padding(.top, 64).padding(.horizontal, 32)
                } else if let e = pl.error, pl.data == nil, saved == nil {
                    ErrorNote(error: e).padding(.top, 64)
                } else if let d = pl.data ?? saved {
                    let total = d.tracks.reduce(0.0) { $0 + Double($1.durationMs ?? 0) / 1000 }
                    CollectionHeader(kind: "플레이리스트", title: d.name, sub: String(localized: "\(d.count)곡") + (d.count > 0 ? " · \(fmtTotal(total))" : ""),
                                     disabled: d.count == 0,
                                     onPlay: { Task { await store.playPlaylist(id) } },
                                     onShuffle: { Task { await store.playPlaylist(id, shuffle: true) } }) {
                        Mosaic(urls: d.artwork, radius: 0)
                    } extra: {
                        SaveToggle(on: OfflineStore.shared.playlistPinned(id), ids: d.tracks.map(\.itunesId)) {
                            Task { await store.setSavePlaylist(id, !OfflineStore.shared.playlistPinned(id), detail: pl.data) }
                        }
                        // 보관함 목록이 먼저 새로 받는다 (공유·끊기 뒤 바로 바뀌게). 목록에 없으면(오프라인 사본) 상세의 것
                        let token = store.playlists.first { $0.id == id }.map(\.shareToken) ?? d.shareToken
                        if !Net.shared.offline || token != nil { ShareButton(id: id, name: d.name, token: token) }
                        IconButton(systemName: "pencil", size: 44, icon: 16, help: "이름 바꾸기") {
                            Task { await store.renamePlaylist(id: id, name: d.name) }
                        }
                        IconButton(systemName: "trash", size: 44, icon: 16, hoverTint: Theme.danger, help: "삭제") {
                            Task { if await store.deletePlaylist(id: id, name: d.name) { store.go(.library) } }
                        }
                    }
                    Group {
                        if d.tracks.isEmpty {
                            Text("아직 곡이 없어요. 곡 메뉴(⋯)에서 '플레이리스트에 추가'를 눌러보세요.").font(.pd(15)).foregroundStyle(Theme.dim).padding(.top, 24).padding(.horizontal, 8)
                        } else {
                            TrackList(tracks: d.tracks, ranked: true, extra: { t, i in
                                [MenuExtra(label: "이 플레이리스트에서 빼기", icon: "xmark", danger: true) { Task { await store.removeFromPlaylist(id: id, index: i, track: t) } }]
                            }, reorder: (list: "playlist:\(id)", move: move)) { i in Task { await store.playPlaylist(id, startAt: i) } }
                        }
                    }
                    .padding(.horizontal, 24)
                } else {
                    TrackListSkeleton().padding(.horizontal, 32).padding(.top, 64)
                }
            }
            .padding(.bottom, 40)
        }
        .task(id: store.revision) { await pl.load { try await APIClient.current.playlist(id) } }
    }

    /// 화면에서 먼저 옮기고(낙관적) 서버에 저장 → 다시 받는다
    private func move(_ from: Int, _ to: Int) {
        guard from != to else { return }
        pl.update { d in
            guard d.tracks.indices.contains(from), d.tracks.indices.contains(to) else { return }
            d.tracks.insert(d.tracks.remove(at: from), at: to)
        }
        Task { await store.moveInPlaylist(id: id, from: from, to: to) }
    }
}

/// 플레이리스트 공유 단추: 공유 전이면 링크를 만들어 복사, 공유 중이면 '공유 중' 메뉴 (링크 복사 · 공유 끊기)
private struct ShareButton: View {
    @Environment(AppStore.self) private var store
    let id: Int
    let name: String
    let token: String?
    @State private var hovering = false
    @Environment(\.compactActions) private var compact

    var body: some View {
        if let token {
            Menu {
                Button { store.copyShareLink(token) } label: { Label("링크 복사", systemImage: "doc.on.doc") }
                Divider()
                Button(role: .destructive) { Task { await store.unsharePlaylist(id: id, name: name) } } label: { Label("공유 끊기", systemImage: "xmark") }
            } label: {
                if compact {
                    Image(systemName: "link").font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Theme.accent)
                        .frame(width: 44, height: 44)
                        .background(Circle().fill(Theme.accent.opacity(hovering ? 0.2 : 0.12)))
                        .contentShape(Circle())
                } else {
                    Label("공유 중", systemImage: "link")
                        .font(.pd(14, .medium))
                        .foregroundStyle(Theme.accent)
                        .padding(.horizontal, 16).frame(height: 36)
                        .background(Capsule().fill(Theme.accent.opacity(hovering ? 0.2 : 0.12)))
                        .contentShape(Capsule())
                }
            }
            .menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
            .fixedSize()
            .onHover { hovering = $0 }
            .help("공유 중: 링크를 가진 회원은 로그인하면 들을 수 있어요")
            .accessibilityIdentifier("share-menu")
        } else {
            IconButton(systemName: "square.and.arrow.up", size: 44, icon: 16, help: "공유 (링크 복사)") {
                Task { await store.sharePlaylist(id: id, token: nil) }
            }
            .accessibilityIdentifier("share-button")
        }
    }
}

/// 공유 링크로 연 플레이리스트 (/s/토큰). 듣기 · 팔로우 · 내 플레이리스트로 복사 (웹 routes/Library.tsx SharedPage)
struct SharedPlaylistView: View {
    @Environment(AppStore.self) private var store
    let token: String
    @State private var pl: Remote<SharedPlaylist>

    init(token: String) {
        self.token = token
        _pl = State(initialValue: Remote<SharedPlaylist>("shared:\(token)"))
    }

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                // 끊겼거나 지워짐(404): 받아 둔 예전 내용이 있어도 보이지 않는다
                if (pl.error as? APIError)?.status == 404 {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("열 수 없는 링크예요").font(.pd(28, .bold)).tracking(-0.5)
                        Text("만든 사람이 공유를 끊었거나 플레이리스트를 지웠어요").font(.pd(15)).foregroundStyle(Theme.dim)
                    }
                    .padding(.horizontal, 32).padding(.top, 72)
                    .accessibilityIdentifier("shared-gone")
                } else if pl.data == nil, Net.shared.offline {
                    Text("오프라인이에요. 공유받은 플레이리스트는 연결되면 들을 수 있어요").font(.pd(15)).foregroundStyle(Theme.dim).padding(.top, 64).padding(.horizontal, 32)
                } else if let e = pl.error, pl.data == nil {
                    ErrorNote(error: e) { Task { await load() } }.padding(.top, 64)
                } else if let d = pl.data {
                    let total = d.tracks.reduce(0.0) { $0 + Double($1.durationMs ?? 0) / 1000 }
                    CollectionHeader(kind: "\(d.owner)님의 플레이리스트", title: d.name, sub: String(localized: "\(d.count)곡") + (d.count > 0 ? " · \(fmtTotal(total))" : ""),
                                     disabled: d.count == 0,
                                     onPlay: { Task { await store.playShared(token) } },
                                     onShuffle: { Task { await store.playShared(token, shuffle: true) } }) {
                        Mosaic(urls: d.artwork, radius: 0)
                    } extra: {
                        if d.mine {
                            PillButton(label: "내 플레이리스트에서 열기", icon: "music.note.list") { store.go(.playlist(d.id)) }
                        } else {
                            PillButton(label: d.following ? "팔로우 중" : "팔로우", icon: d.following ? "checkmark" : "person.badge.plus", active: d.following) {
                                Task {
                                    let on = !d.following
                                    if await store.setFollow(token, on) { pl.update { $0.following = on } }
                                }
                            }
                            .help(d.following ? "팔로우 그만두기" : "보관함에 넣어 두기 (만든 사람이 곡을 바꾸면 같이 바뀌어요)")
                            .accessibilityIdentifier("follow-toggle")
                            IconButton(systemName: "plus.square.on.square", size: 44, icon: 17, help: "내 플레이리스트로 복사") {
                                Task { if let c = await store.copyShared(token) { store.go(.playlist(c.id)) } }
                            }
                        }
                    }
                    Group {
                        if d.tracks.isEmpty {
                            Text("아직 곡이 없어요.").font(.pd(15)).foregroundStyle(Theme.dim).padding(.top, 24).padding(.horizontal, 8)
                        } else {
                            // 곡을 누르면 이 플레이리스트를 그 곡부터 (서버가 큐를 만든다: 만든 사람의 '나만 보기' 올린 곡도 들린다)
                            TrackList(tracks: d.tracks, ranked: true) { i in Task { await store.playShared(token, startAt: i) } }
                        }
                    }
                    .padding(.horizontal, 24)
                } else {
                    TrackListSkeleton().padding(.horizontal, 32).padding(.top, 64)
                }
            }
            .padding(.bottom, 40)
        }
        .task(id: store.revision) { await load() }
    }

    private func load() async { await pl.load { try await APIClient.current.shared(token) } }
}

struct LikedView: View {
    @Environment(AppStore.self) private var store
    @State private var liked = Remote<[Track]>("liked")

    var body: some View {
        // 오프라인이면 이 기기에 저장해 둔 좋아요 목록으로
        let saved = liked.data == nil && Net.shared.offline ? OfflineStore.shared.likesSnapshot : nil
        let tracks = liked.data ?? saved ?? []
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                CollectionHeader(kind: "모음", title: String(localized: "좋아요한 곡"), sub: String(localized: "\(tracks.count)곡"), disabled: tracks.isEmpty,
                                 onPlay: { Task { await store.playTracks(tracks.map(\.itunesId)) } },
                                 onShuffle: { Task { await store.playTracks(tracks.map(\.itunesId), shuffle: true) } }) {
                    ZStack {
                        Theme.likedGradientWide
                        Image(systemName: "heart.fill").font(.system(size: 60)).foregroundStyle(.white).shadow(radius: 4)
                    }
                } extra: {
                    SaveToggle(on: OfflineStore.shared.likesPinned, ids: tracks.map(\.itunesId)) {
                        Task { await store.setSaveLikes(!OfflineStore.shared.likesPinned, tracks: liked.data) }
                    }
                }
                Group {
                    if liked.data == nil && saved == nil && Net.shared.offline {
                        Text("오프라인이에요. 좋아요한 곡을 이 기기에 저장하지 않았어요.").font(.pd(15)).foregroundStyle(Theme.dim).padding(.top, 24).padding(.horizontal, 8)
                    } else if liked.data == nil && saved == nil {
                        TrackListSkeleton()
                    } else if tracks.isEmpty {
                        Text("하트를 누른 곡이 여기 모여요.").font(.pd(15)).foregroundStyle(Theme.dim).padding(.top, 24).padding(.horizontal, 8)
                    } else {
                        TrackList(tracks: tracks, ranked: true) { i in Task { await store.playTracks(tracks.map(\.itunesId), startAt: i) } }
                    }
                }
                .padding(.horizontal, 24)
            }
            .padding(.bottom, 40)
        }
        .task(id: store.revision) { await liked.load { try await APIClient.current.likes() } }
    }
}

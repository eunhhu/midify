import SwiftUI

struct LibraryView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle(title: "보관함") {
                    Button { Task { await store.createPlaylist() } } label: {
                        Label("새 플레이리스트", systemImage: "plus")
                            .font(.pd(14, .medium))
                            .padding(.horizontal, 16).padding(.vertical, 8)
                            .background(Capsule().fill(Color.white.opacity(0.08)))
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 170, maximum: 240), spacing: 16, alignment: .top)], alignment: .leading, spacing: 24) {
                    CoverTile(title: "좋아요한 곡", sub: nil, onOpen: { store.go(.liked) }, onPlay: nil) {
                        ZStack {
                            Theme.likedGradientWide
                            Image(systemName: "heart.fill").font(.system(size: 46)).foregroundStyle(.white).shadow(radius: 4)
                        }
                    }
                    ForEach(store.playlists) { pl in
                        CoverTile(title: pl.name, sub: "\(pl.count)곡", onOpen: { store.go(.playlist(pl.id)) }, onPlay: { Task { await store.playPlaylist(pl.id) } }) {
                            Mosaic(urls: pl.artwork, radius: 0)
                        }
                    }
                }
                .padding(.horizontal, 32)
                // 최근 들은 곡 10개, 더 길게는 '모두 보기' → 재생 기록. 곡을 누르면 홈의 '최근 들은 곡'처럼 이 목록을 그 곡부터
                // 이 기기에 저장한 곡 (오프라인이면 여기서 바로 듣는다)
                SavedSection().padding(.horizontal, 24).padding(.top, 40)
                RecentPlays { items, i in Task { await store.playTracks(items.map(\.itunesId), startAt: i) } }
                    .padding(.horizontal, 24).padding(.top, 40)
            }
            .padding(.bottom, 40)
        }
        .task(id: store.revision) { await store.loadPlaylists() }
    }
}

/// 정사각 커버 + 제목 (보관함의 플레이리스트, 아티스트 화면의 앨범)
struct CoverTile<Cover: View>: View {
    let title: String
    let sub: String?
    let onOpen: () -> Void
    let onPlay: (() -> Void)?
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
            Text(title).font(.pd(14, .semibold)).lineLimit(1).padding(.top, 8)
            if let sub { Text(sub).font(.pd(13)).foregroundStyle(Theme.dim) }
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
    let kind: String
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
                .padding(.top, 20)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 32).padding(.top, 64).padding(.bottom, 20)
        .background(LinearGradient(colors: [Color.white.opacity(0.07), .clear], startPoint: .top, endPoint: .bottom))
    }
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
                    CollectionHeader(kind: "플레이리스트", title: d.name, sub: "\(d.count)곡" + (d.count > 0 ? " · \(fmtTotal(total))" : ""),
                                     disabled: d.count == 0,
                                     onPlay: { Task { await store.playPlaylist(id) } },
                                     onShuffle: { Task { await store.playPlaylist(id, shuffle: true) } }) {
                        Mosaic(urls: d.artwork, radius: 0)
                    } extra: {
                        SaveToggle(on: OfflineStore.shared.playlistPinned(id), ids: d.tracks.map(\.itunesId)) {
                            Task { await store.setSavePlaylist(id, !OfflineStore.shared.playlistPinned(id), detail: pl.data) }
                        }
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

struct LikedView: View {
    @Environment(AppStore.self) private var store
    @State private var liked = Remote<[Track]>("liked")

    var body: some View {
        // 오프라인이면 이 기기에 저장해 둔 좋아요 목록으로
        let saved = liked.data == nil && Net.shared.offline ? OfflineStore.shared.likesSnapshot : nil
        let tracks = liked.data ?? saved ?? []
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                CollectionHeader(kind: "모음", title: "좋아요한 곡", sub: "\(tracks.count)곡", disabled: tracks.isEmpty,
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

import SwiftUI

/// 아티스트 · 앨범 화면 (iTunes 카탈로그. 웹 routes/Catalog.tsx).
/// 곡 메뉴의 '아티스트로 가기' · '앨범 보기', 재생 중인 곡의 아티스트 이름에서 연다

struct ArtistView: View {
    @Environment(AppStore.self) private var store
    let id: Int
    @State private var page: Remote<ArtistPage>
    /// 인기곡을 10곡 넘게 펼쳤음 (뒤로 돌아오면 그대로: 접혀 버리면 보던 자리가 없어진다)
    @State private var all: Bool
    private let memory: PageMemory

    init(id: Int, memory: PageMemory) {
        self.id = id
        self.memory = memory
        _page = State(initialValue: Remote<ArtistPage>("artist:\(id)"))
        _all = State(initialValue: memory.flags.contains(Self.allFlag))
    }

    private static let allFlag = "artist.all"

    private func toggleAll() {
        withAnimation(Motion.move(0.3)) { all.toggle() }
        if all { memory.flags.insert(Self.allFlag) } else { memory.flags.remove(Self.allFlag) }
    }

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                if let e = page.error, page.data == nil {
                    ErrorNote(error: e) { Task { await load() } }.padding(.top, 64)
                } else if let a = page.data {
                    content(a)
                } else {
                    TrackListSkeleton().padding(.horizontal, 32).padding(.top, 64)
                }
            }
            .padding(.bottom, 40)
        }
        .task { await load() } // 카탈로그는 자주 안 바뀐다: 열 때 한 번
        .onAppear { if E2E.enabled { E2E.expand = toggleAll } }
    }

    private func load() async { await page.load { try await APIClient.current.artist(id) } }

    @ViewBuilder private func content(_ a: ArtistPage) -> some View {
        let ids = a.songs.map(\.itunesId)
        CollectionHeader(kind: "아티스트", title: a.name,
                         sub: "인기곡 \(a.songs.count)곡" + (a.albums.isEmpty ? "" : " · 앨범 \(a.albums.count)장"),
                         disabled: a.songs.isEmpty, round: true,
                         onPlay: { Task { await store.playTracks(ids) } },
                         onShuffle: { Task { await store.playTracks(ids, shuffle: true) } }) {
            Artwork(a.albums.first?.artworkUrl ?? a.songs.first?.artworkUrl, size: 600, radius: 0)
        } extra: { EmptyView() }

        if !a.songs.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text("인기곡").font(.pd(20, .bold)).tracking(-0.3).padding(.horizontal, 8).padding(.top, 8)
                TrackList(tracks: all ? a.songs : Array(a.songs.prefix(10)), ranked: true) { i in
                    Task { await store.playTracks(ids, startAt: i) }
                }
                if a.songs.count > 10 {
                    LinkButton(all ? "접기" : "\(a.songs.count)곡 모두 보기", action: toggleAll)
                    .padding(.horizontal, 8).padding(.top, 8)
                    .accessibilityValue(all ? "펼쳐짐" : "접힘")
                }
            }
            .padding(.horizontal, 24)
        }

        if !a.albums.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                Text("앨범").font(.pd(20, .bold)).tracking(-0.3)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 220), spacing: 16, alignment: .top)], alignment: .leading, spacing: 24) {
                    ForEach(a.albums) { al in
                        CoverTile(title: al.title, sub: [al.year, al.trackCount.map { "\($0)곡" } ?? ""].filter { !$0.isEmpty }.joined(separator: " · "),
                                  onOpen: { store.go(.album(al.collectionId)) }, onPlay: nil) {
                            Artwork(al.artworkUrl, size: 400, radius: 0)
                        }
                    }
                }
            }
            .padding(.horizontal, 32).padding(.top, 32)
        }
    }
}

struct AlbumView: View {
    @Environment(AppStore.self) private var store
    let id: Int
    @State private var page: Remote<AlbumPage>

    init(id: Int) {
        self.id = id
        _page = State(initialValue: Remote<AlbumPage>("album:\(id)"))
    }

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                if let e = page.error, page.data == nil {
                    ErrorNote(error: e) { Task { await load() } }.padding(.top, 64)
                } else if let al = page.data {
                    content(al)
                } else {
                    TrackListSkeleton().padding(.horizontal, 32).padding(.top, 64)
                }
            }
            .padding(.bottom, 40)
        }
        .task { await load() }
    }

    private func load() async { await page.load { try await APIClient.current.album(id) } }

    @ViewBuilder private func content(_ al: AlbumPage) -> some View {
        let ids = al.tracks.map(\.itunesId)
        let total = al.tracks.reduce(0.0) { $0 + Double($1.durationMs ?? 0) / 1000 }
        let facts = [al.year, "\(al.tracks.count)곡", al.tracks.isEmpty ? "" : fmtTotal(total)].filter { !$0.isEmpty }.joined(separator: " · ")
        CollectionHeader(kind: "앨범", title: al.title,
                         sub: al.artistId == nil ? ([al.artist, facts].joined(separator: " · ")) : facts,
                         disabled: al.tracks.isEmpty,
                         lead: al.artistId.map { aid in (label: al.artist, open: { store.go(.artist(aid)) }) },
                         onPlay: { Task { await store.playTracks(ids) } },
                         onShuffle: { Task { await store.playTracks(ids, shuffle: true) } }) {
            Artwork(al.artworkUrl, size: 600, radius: 0)
        } extra: { EmptyView() }

        TrackList(tracks: al.tracks, ranked: true) { i in Task { await store.playTracks(ids, startAt: i) } }
            .padding(.horizontal, 24)
    }
}

/// 아티스트 이름 링크: 평소엔 글과 같은 모양, 마우스를 올리면 밑줄
struct ArtistLink: View {
    let label: String
    var color: Color? = nil
    let action: () -> Void
    @State private var hovering = false

    init(_ label: String, color: Color? = nil, action: @escaping () -> Void) {
        self.label = label
        self.color = color
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(label).underline(hovering).foregroundStyle(hovering ? Theme.fg : (color ?? Theme.fg))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help("\(label) 아티스트 화면")
    }
}

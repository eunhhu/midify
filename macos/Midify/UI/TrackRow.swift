import SwiftUI

/// 화면별로 곡 메뉴에 덧붙이는 항목 (큐에서 빼기, 플레이리스트에서 빼기 등)
struct MenuExtra: Identifiable {
    let id = UUID()
    let label: LocalizedStringKey
    let icon: String
    var danger = false
    let run: @MainActor () -> Void
}

/// 곡 공통 메뉴: 다음에 재생 · 큐 맨 뒤에 · 플레이리스트에 · 좋아요 · 아티스트 · 앨범 (+ 화면별 추가 항목). 우클릭과 ⋯ 버튼이 같이 쓴다
struct TrackMenuItems: View {
    @Environment(AppStore.self) private var store
    let track: Track
    var extra: [MenuExtra] = []

    var body: some View {
        let id = track.itunesId
        Button { Task { await store.enqueue([id], mode: "next") } } label: { Label("다음에 재생", systemImage: "text.line.first.and.arrowtriangle.forward") }
        Button { Task { await store.enqueue([id], mode: "append") } } label: { Label("큐 맨 뒤에 추가", systemImage: "text.append") }
        Menu {
            Button { Task { await store.createPlaylist(itunesIds: [id]) } } label: { Label("새 플레이리스트", systemImage: "plus") }
            if !store.playlists.isEmpty { Divider() }
            ForEach(store.playlists) { pl in
                Button("\(pl.name)  ·  \(pl.count)곡") { Task { await store.addToPlaylist(pl, itunesIds: [id]) } }
            }
        } label: { Label("플레이리스트에 추가", systemImage: "music.note.list") }
        Button { Task { await store.toggleLike(id) } } label: {
            Label(store.isLiked(id) ? "좋아요 취소" : "좋아요", systemImage: store.isLiked(id) ? "heart.slash" : "heart")
        }
        // 오프라인 저장: 한 곡씩. 좋아요·플레이리스트 저장으로 이미 받아 둔 곡은 그쪽에서 끈다
        let single = OfflineStore.shared.singlePinned(id)
        if single || !OfflineStore.shared.isSaved(id) {
            Button { store.toggleSaveTrack(track) } label: {
                Label(single ? "오프라인 저장 해제" : "오프라인 저장", systemImage: single ? "xmark.circle" : "arrow.down.circle")
            }
        }
        // YouTube 곡·올린 곡은 아티스트·앨범 화면이 없다
        if !track.noCatalog {
            Divider()
            Button { Task { await store.openArtist(id) } } label: { Label("아티스트로 가기", systemImage: "person") }
            Button { Task { await store.openAlbum(id) } } label: { Label("앨범 보기", systemImage: "square.stack") }
        }
        if !extra.isEmpty {
            Divider()
            ForEach(extra) { e in
                Button(role: e.danger ? .destructive : nil) { e.run() } label: { Label(e.label, systemImage: e.icon) }
            }
        }
    }
}

/// 큐 맨 뒤에 추가: 메뉴를 열지 않고 한 번에. 넣으면 잠깐 체크로 바뀐다 (웹 QueueAddButton)
struct QueueAddButton: View {
    @Environment(AppStore.self) private var store
    let itunesId: Int
    let title: String
    @State private var done = false
    @State private var hovering = false
    @State private var resetTask: Task<Void, Never>?

    var body: some View {
        Button {
            Task {
                guard await store.enqueue([itunesId], mode: "append") else { return }
                withAnimation(Motion.enter(0.2)) { done = true }
                resetTask?.cancel()
                resetTask = Task {
                    try? await Task.sleep(for: .seconds(1.4))
                    guard !Task.isCancelled else { return }
                    withAnimation(Motion.exit(0.14)) { done = false }
                }
            }
        } label: {
            Image(systemName: done ? "checkmark" : "text.append")
                .contentTransition(.symbolEffect(.replace))
                .symbolEffect(.bounce, value: done)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(done ? Theme.accent : hovering ? Theme.fg : Theme.faint)
                .frame(width: 32, height: 32)
                .background(Circle().fill(hovering ? Color.white.opacity(0.1) : .clear))
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle(pressed: 0.9))
        .onHover { hovering = $0 }
        .help("큐 맨 뒤에 추가")
        .accessibilityLabel("\(title) 큐 맨 뒤에 추가")
    }
}

/// 본문 너비 (좁으면 앨범·길이 열을 숨긴다 — 웹 sm: 브레이크포인트 역할)
private struct ContentWidthKey: EnvironmentKey { static let defaultValue: CGFloat = 1000 }
extension EnvironmentValues {
    var contentWidth: CGFloat {
        get { self[ContentWidthKey.self] }
        set { self[ContentWidthKey.self] = newValue }
    }
}

struct TrackRow<Trailing: View>: View {
    @Environment(AppStore.self) private var store
    @Environment(\.contentWidth) private var width
    let track: Track
    /// 왼쪽 번호 (순위 등). 없으면 아트만
    var rank: Int? = nil
    /// 아래 줄에 덧붙일 정보 (재생 수, 장르 등)
    var meta: String? = nil
    var showStatus = false
    /// 이 행이 지금 곡인지 직접 지정 (큐 화면: 같은 곡이 두 번 있을 수 있음)
    var active: Bool? = nil
    var dim = false
    var extra: [MenuExtra] = []
    let onPlay: () -> Void
    @ViewBuilder var trailing: Trailing
    @State private var hovering = false
    /// 이 행이 실제로 받은 폭 (패널·두 단 차트처럼 본문보다 좁은 자리에서도 열이 맞게)
    @State private var measured: CGFloat?

    var body: some View {
        let width = measured ?? self.width
        // 방금 눌러 서버에 보내는 중인 곡: 응답이 오기 전에 이 줄이 바로 '준비 중'으로
        let isStarting = store.starting == track.itunesId
        let isActive = isStarting || (active ?? (store.starting == nil && store.engine.currentItem?.itunesId == track.itunesId))
        let paused = !store.engine.isPlaying
        // 오프라인이고 이 기기에 없는 곡: 흐리게, 눌러도 재생하지 않는다 (메뉴는 연다: 저장 예약 등)
        let off = store.unavailable(track.itunesId)
        let play = off ? { store.toast(String(localized: "오프라인이에요. 이 기기에 저장한 곡만 들을 수 있어요")) } : onPlay
        HStack(spacing: 12) {
            if let rank {
                Group {
                    if isStarting { ProgressView().controlSize(.small).tint(Theme.accent) }
                    else if isActive { Eq(paused: paused) } else { Text("\(rank)").font(.pd(14).monospacedDigit()).foregroundStyle(Theme.faint) }
                }
                .frame(width: 24)
            }
            Artwork(track.artworkUrl, size: 120)
                .frame(width: 44, height: 44)
                .overlay {
                    if rank == nil && isStarting {
                        ProgressView().controlSize(.small).tint(.white)
                            .frame(maxWidth: .infinity, maxHeight: .infinity).background(RoundedRectangle(cornerRadius: 6).fill(.black.opacity(0.55)))
                    } else if hovering {
                        Image(systemName: "play.fill").font(.system(size: 14)).foregroundStyle(.white)
                            .frame(maxWidth: .infinity, maxHeight: .infinity).background(RoundedRectangle(cornerRadius: 6).fill(.black.opacity(0.5)))
                    } else if rank == nil && isActive {
                        Eq(paused: paused).frame(maxWidth: .infinity, maxHeight: .infinity).background(RoundedRectangle(cornerRadius: 6).fill(.black.opacity(0.55)))
                    }
                }
            VStack(alignment: .leading, spacing: 2) {
                Text(track.title).font(.pd(15, isActive ? .medium : .regular)).foregroundStyle(isActive ? Theme.accent : Theme.fg).lineLimit(1)
                HStack(spacing: 6) {
                    if showStatus, let s = track.status, s != "ready" { StatusBadge(status: s) }
                    SourceBadge.of(youtube: track.isYoutube, upload: track.isUpload)
                    if OfflineStore.shared.isSaved(track.itunesId) {
                        Image(systemName: "arrow.down.circle.fill").font(.system(size: 11)).foregroundStyle(Theme.accent)
                            .help("이 기기에 저장됨").accessibilityLabel("오프라인 저장됨")
                    }
                    Text(track.artist).foregroundStyle(Theme.dim).lineLimit(1)
                    if let meta, !meta.isEmpty {
                        Text("·").foregroundStyle(Theme.faint)
                        Text(meta).foregroundStyle(Theme.faint).lineLimit(1).fixedSize()
                    }
                }
                .font(.pd(13))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if width > 640 {
                Text(track.album ?? "").font(.pd(14)).foregroundStyle(Theme.faint).lineLimit(1)
                    .frame(width: width > 1000 ? 224 : 160, alignment: .leading)
            }
            if width > 480 {
                LikeButton(itunesId: track.itunesId)
                Text(fmtMs(track.durationMs)).font(.pd(13).monospacedDigit()).foregroundStyle(Theme.faint).frame(width: 40, alignment: .trailing)
            }
            QueueAddButton(itunesId: track.itunesId, title: track.title)
            trailing
            Menu { TrackMenuItems(track: track, extra: extra) } label: {
                Image(systemName: "ellipsis").font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.dim).frame(width: 32, height: 32).contentShape(Circle())
            }
            .menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("더 보기")
            .accessibilityLabel("더 보기")
        }
        .padding(.horizontal, 8).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { measured = $0 }
        .contentShape(Rectangle())
        .background(RoundedRectangle(cornerRadius: 8).fill(hovering ? Theme.hover : .clear))
        .opacity(off ? 0.4 : dim ? 0.5 : 1)
        .onHover { hovering = $0 }
        .onTapGesture(perform: play)
        .contextMenu { TrackMenuItems(track: track, extra: extra) }
        .trackAccess(track, active: isActive, extra: extra, onPlay: play)
        .accessibilityIdentifier("track-row")
    }
}

extension TrackRow where Trailing == EmptyView {
    init(track: Track, rank: Int? = nil, meta: String? = nil, showStatus: Bool = false, active: Bool? = nil, dim: Bool = false,
         extra: [MenuExtra] = [], onPlay: @escaping () -> Void) {
        self.init(track: track, rank: rank, meta: meta, showStatus: showStatus, active: active, dim: dim, extra: extra, onPlay: onPlay) { EmptyView() }
    }
}

/// 목록 전체: 곡을 누르면 이 목록을 큐로, 누른 곡부터
struct TrackList: View {
    let tracks: [Track]
    var ranked = false
    var meta: ((Track, Int) -> String?)? = nil
    var extra: ((Track, Int) -> [MenuExtra])? = nil
    /// 끌어서 순서 바꾸기 (플레이리스트): from 자리의 곡을 to 자리로. list는 끌기를 받을 목록 이름
    var reorder: (list: String, move: @MainActor (Int, Int) -> Void)? = nil
    let onPlay: (Int) -> Void

    var body: some View {
        LazyVStack(spacing: 0) {
            ForEach(Array(tracks.enumerated()), id: \.offset) { i, t in
                let moves = reorder.map { r in moveItems(i, in: 0...max(0, tracks.count - 1), onMove: r.move) } ?? []
                TrackRow(track: t, rank: ranked ? i + 1 : nil, meta: meta?(t, i), extra: (extra?(t, i) ?? []) + moves) { onPlay(i) }
                    .reorderable(reorder?.list ?? "", index: i, enabled: reorder != nil && tracks.count > 1) { reorder?.move($0, $1) }
            }
        }
    }
}

struct TrackListSkeleton: View {
    var rows = 8
    var body: some View {
        VStack(spacing: 0) {
            ForEach(0..<rows, id: \.self) { _ in
                HStack(spacing: 12) {
                    Skeleton(radius: 6).frame(width: 44, height: 44)
                    VStack(alignment: .leading, spacing: 8) {
                        Skeleton().frame(width: 180, height: 13)
                        Skeleton().frame(width: 110, height: 11)
                    }
                    Spacer()
                }
                .padding(.horizontal, 8).padding(.vertical, 6)
            }
        }
    }
}

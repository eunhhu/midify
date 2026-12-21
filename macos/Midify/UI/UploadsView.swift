import SwiftUI
import UniformTypeIdentifiers

/// 올린 곡 (보관함 › 올린 곡): 올리기 · 공개 범위 · 이름 고치기 · 지우기 (웹 routes/Uploads.tsx · lib/uploads.ts).
/// 공개: 회원 누구나 듣고 검색·홈에 나온다. 나만: 나, 그리고 내가 공유 중인 플레이리스트로 받은 사람
struct UploadsView: View {
    @Environment(AppStore.self) private var store
    @State private var list = Remote<[UploadInfo]>("uploads")
    /// 끌어 놓은 소리 파일들 (공개 범위를 고르면 올린다)
    @State private var dropped: [URL] = []
    @State private var askDropped = false
    @State private var dropTargeted = false

    var body: some View {
        let cfg = store.uploadConfig
        let items = list.data ?? []
        // 서버가 바꾸는 중인 곡이 있으면 2초마다 다시 본다
        let processing = items.contains { $0.status == "processing" }
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle(title: "올린 곡", sub: usage(cfg)) {
                    if cfg?.enabled == true { uploadMenu }
                }
                VStack(alignment: .leading, spacing: 8) {
                    if let cfg, !cfg.enabled {
                        Text("이 서버에선 음원을 올릴 수 없어요 (ffmpeg가 없어요)").font(.pd(14)).foregroundStyle(Theme.dim)
                    }
                    Text("mp3·m4a·flac·wav 등을 올리면 서버가 스트리밍용으로 바꿔요. 파일 하나에 90MB, 30분까지예요.")
                        .font(.pd(13)).foregroundStyle(Theme.faint).lineSpacing(3)
                        .frame(maxWidth: 560, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                    ForEach(store.sending) { SendingRow(item: $0) }
                }
                .padding(.horizontal, 32).padding(.bottom, 12)

                Group {
                    if let e = list.error, list.data == nil {
                        ErrorNote(error: e) { Task { await load() } }
                    } else if list.data == nil {
                        TrackListSkeleton(rows: 4)
                    } else if items.isEmpty {
                        Text("아직 올린 곡이 없어요").font(.pd(15)).foregroundStyle(Theme.dim).padding(.top, 12).padding(.horizontal, 8)
                    } else {
                        rows(items)
                    }
                }
                .padding(.horizontal, 24)
            }
            .padding(.bottom, 40)
        }
        .overlay {
            // 끌어 놓는 중: 여기 놓으면 올린다
            if dropTargeted {
                RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.accent, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                    .background(RoundedRectangle(cornerRadius: 16).fill(Theme.accent.opacity(0.06)))
                    .overlay { Label("여기에 놓으면 올려요", systemImage: "square.and.arrow.up").font(.pd(16, .semibold)).foregroundStyle(Theme.accent) }
                    .padding(16)
                    .allowsHitTesting(false)
            }
        }
        .onDrop(of: [.fileURL], isTargeted: $dropTargeted) { providers in
            guard cfg?.enabled == true else { return false }
            Task { await take(providers) }
            return true
        }
        .confirmationDialog("음원 올리기", isPresented: $askDropped) {
            Button("나만 보기로 올리기") { send(isPublic: false) }
            Button("모두에게 공개로 올리기") { send(isPublic: true) }
            Button("취소", role: .cancel) { dropped = [] }
        } message: {
            Text("나만 보기: 내가 공유한 플레이리스트로는 들을 수 있어요\n모두에게 공개: 회원 누구나 듣고 검색·홈에 나와요")
        }
        .task(id: store.revision) {
            async let a: Void = load()
            async let b: Void = store.loadUploadConfig()
            _ = await (a, b)
        }
        .task(id: processing) {
            guard processing else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled else { return }
                await load()
            }
        }
    }

    private func load() async { await list.load { try await APIClient.current.uploads() } }

    /// "5.0GB 중 12MB 사용"
    private func usage(_ cfg: UploadConfig?) -> LocalizedStringKey? {
        guard let cfg, cfg.enabled else { return nil }
        let quota = fmtBytes(cfg.quotaBytes), used = fmtBytes(cfg.usedBytes)
        return "\(quota) 중 \(used) 사용"
    }

    /// 올리기: 공개 범위부터 고르고 파일 고르기
    private var uploadMenu: some View {
        Menu {
            Section("음원 올리기") {
                Button { store.pickAndUpload(isPublic: false) } label: {
                    Label { Text("나만 보기로 올리기"); Text("내가 공유한 플레이리스트로는 들을 수 있어요") } icon: { Image(systemName: "lock") }
                }
                Button { store.pickAndUpload(isPublic: true) } label: {
                    Label { Text("모두에게 공개로 올리기"); Text("회원 누구나 듣고 검색·홈에 나와요") } icon: { Image(systemName: "globe") }
                }
            }
        } label: {
            Label("올리기", systemImage: "square.and.arrow.up")
                .font(.pd(14, .medium)).foregroundStyle(.white)
                .padding(.horizontal, 16).padding(.vertical, 8)
                .background(Capsule().fill(Theme.accentStrong))
                .contentShape(Capsule())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityIdentifier("upload-button")
    }

    private func rows(_ items: [UploadInfo]) -> some View {
        // 누르면 준비된 곡들만 목록으로, 누른 곡부터 (바꾸는 중·실패한 곡은 건너뛴다)
        let ready = items.filter { $0.status == "ready" }
        return LazyVStack(spacing: 0) {
            ForEach(items) { u in
                TrackRow(track: u.track, showStatus: true, dim: u.status == "failed", extra: menu(u), onPlay: {
                    guard let i = ready.firstIndex(where: { $0.id == u.id }) else { return }
                    Task { await store.playTracks(ready.map(\.track.itunesId), startAt: i) }
                }) {
                    HStack(spacing: 6) {
                        if u.status == "failed", let err = u.error, !err.isEmpty {
                            Text(err).font(.pd(12)).foregroundStyle(Theme.danger).lineLimit(1).frame(maxWidth: 160, alignment: .trailing)
                                .help(err)
                        }
                        Image(systemName: u.isPublic ? "globe" : "lock")
                            .font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.faint)
                            .frame(width: 20)
                            .help(u.isPublic ? "모두에게 공개" : "나만 (공유한 플레이리스트로는 들을 수 있어요)")
                            .accessibilityLabel(u.isPublic ? "모두에게 공개" : "나만 (공유한 플레이리스트로는 들을 수 있어요)")
                    }
                }
            }
        }
    }

    /// 곡 메뉴에 덧붙이는 것: 공개 범위 · 제목 · 아티스트 · 삭제
    private func menu(_ u: UploadInfo) -> [MenuExtra] {
        [
            u.isPublic
                ? MenuExtra(label: "나만 보기로 바꾸기", icon: "lock") { Task { await store.setUploadPublic(u, false) } }
                : MenuExtra(label: "모두에게 공개하기", icon: "globe") { Task { await store.setUploadPublic(u, true) } },
            MenuExtra(label: "제목 바꾸기", icon: "pencil") { Task { await store.editUpload(u, artist: false) } },
            MenuExtra(label: "아티스트 바꾸기", icon: "person") { Task { await store.editUpload(u, artist: true) } },
            MenuExtra(label: "삭제", icon: "trash", danger: true) { Task { await store.deleteUpload(u) } },
        ]
    }

    private func send(isPublic: Bool) {
        let files = dropped
        dropped = []
        Task { await store.uploadFiles(files, isPublic: isPublic) }
    }

    /// 끌어 놓은 것 중 소리 파일만 → 공개 범위를 묻는다
    private func take(_ providers: [NSItemProvider]) async {
        var urls: [URL] = []
        for p in providers where p.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            if let url = await Self.fileURL(p), UploadTypes.accepts(url) { urls.append(url) }
        }
        guard !urls.isEmpty else {
            store.toast(String(localized: "소리 파일만 올릴 수 있어요"), error: true)
            return
        }
        dropped = urls
        askDropped = true
    }

    private static func fileURL(_ p: NSItemProvider) async -> URL? {
        await withCheckedContinuation { c in
            _ = p.loadObject(ofClass: URL.self) { url, _ in c.resume(returning: url) }
        }
    }
}

/// 올리는 중인 파일 한 줄 (진행률. 다 보냈으면 서버가 확인하는 중)
private struct SendingRow: View {
    let item: UploadSending
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Text(item.name).lineLimit(1)
                Spacer(minLength: 0)
                Text(item.progress < 1 ? "\(Int((item.progress * 100).rounded()))%" : String(localized: "확인 중…"))
                    .monospacedDigit().foregroundStyle(Theme.dim)
            }
            .font(.pd(13))
            ProgressView(value: item.progress).progressViewStyle(.linear).tint(Theme.accent)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(RoundedRectangle(cornerRadius: 12).fill(Color.white.opacity(0.05)))
        .frame(maxWidth: 560)
        .accessibilityElement(children: .combine)
    }
}

/// 1.2GB · 340MB 같은 모양 (웹 fmtBytes와 같은 규칙)
func fmtBytes(_ n: Double) -> String {
    n >= 1e9 ? String(format: "%.1fGB", n / 1e9) : "\(max(0, Int((n / 1e6).rounded())))MB"
}

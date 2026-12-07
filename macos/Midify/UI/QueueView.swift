import SwiftUI

/// 지금 곡 + 다음 곡들. 오른쪽 패널(compact)과 재생 목록 화면에서 같이 쓴다
struct QueueView: View {
    @Environment(AppStore.self) private var store
    var compact = false

    var body: some View {
        let items = store.engine.latest?.items ?? []
        let cur = store.engine.currentIndex
        let upcoming = items.filter { $0.index > cur }
        let played = items.filter { $0.index < cur }
        let remaining = upcoming.reduce(0.0) { $0 + Double($1.durationMs ?? 0) / 1000 }

        VStack(alignment: .leading, spacing: 20) {
            if items.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "music.note.list").font(.system(size: 36, weight: .light)).foregroundStyle(Theme.faint)
                    Text("큐가 비어 있어요").foregroundStyle(Theme.dim)
                    Text("곡을 누르면 여기서부터 이어서 재생돼요").font(.pd(13)).foregroundStyle(Theme.faint)
                }
                .frame(maxWidth: .infinity).padding(.vertical, 64)
            } else {
                if let now = items[safe: cur] {
                    section("지금 재생 중") { row(now, cur: cur) }
                }

                modes

                if store.engine.isLocal {
                    Label("이 기기에 저장한 곡만으로 재생 중이에요" + (Net.shared.offline ? "" : " (큐를 고치면 서버 큐로 넘어가요)"), systemImage: "arrow.down.circle")
                        .font(.pd(12)).foregroundStyle(Theme.dim).padding(.horizontal, 8)
                }

                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("다음 곡" + (upcoming.isEmpty ? "" : " · \(upcoming.count)곡 · \(fmtTotal(remaining))"))
                            .font(.pd(12, .semibold)).foregroundStyle(Theme.faint)
                        Spacer()
                        if !upcoming.isEmpty { LinkButton("비우기") { Task { await store.clearUpcoming() } } }
                    }
                    .padding(.horizontal, 8)
                    let movable = (upcoming.first?.index ?? 0)...(upcoming.last?.index ?? 0)
                    ForEach(upcoming) { row($0, cur: cur, movable: upcoming.count > 1 ? movable : nil) }
                }

                if !compact && !played.isEmpty {
                    section("들은 곡") { ForEach(played) { row($0, cur: cur, dim: true) } }
                }

                Button { Task { await store.createPlaylist(fromQueue: true) } } label: {
                    Text("지금 큐를 플레이리스트로 저장").font(.pd(14)).foregroundStyle(Theme.dim)
                        .padding(.horizontal, 16).padding(.vertical, 8)
                        .overlay(Capsule().stroke(Theme.line))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .padding(.leading, 8)
            }
        }
        .accessibilityIdentifier("queue-view")
    }

    private func section<C: View>(_ title: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.pd(12, .semibold)).foregroundStyle(Theme.faint).padding(.horizontal, 8)
            content()
        }
    }

    /// movable: 끌어서 옮길 수 있는 자리 (다음 곡들의 큐 인덱스). nil이면 못 옮김
    private func row(_ it: QueueItem, cur: Int, dim: Bool = false, movable: ClosedRange<Int>? = nil) -> some View {
        let failed = it.status == "failed"
        let move = { (from: Int, to: Int) in Task { await store.moveInQueue(from: from, to: to) } }
        var extra = [MenuExtra(label: "큐에서 빼기", icon: "xmark") { Task { await store.removeAt(it.index) } }]
        if failed { extra.append(MenuExtra(label: "다시 가져오기", icon: "arrow.clockwise") { Task { await store.retryTrack(it.trackId) } }) }
        if let movable { extra += moveItems(it.index, in: movable) { _ = move($0, $1) } }
        return TrackRow(track: it.track, showStatus: true, active: it.index == cur, dim: dim, extra: extra, onPlay: {
            if failed { Task { await store.retryTrack(it.trackId) } } else { store.engine.jumpTo(it.index) }
        }) {
            RemoveButton { Task { await store.removeAt(it.index) } }
        }
        .reorderable("queue", index: it.index, enabled: movable != nil) { _ = move($0, $1) }
    }

    /// 재생 방식: 셔플 · 반복 · 자동 재생(끄면 큐·플레이리스트만). 큐가 끝나면 어떻게 되는지 한 줄로 (웹 QueueView와 같은 자리)
    private var modes: some View {
        let shuffle = store.shuffleOn
        let rep = store.repeatMode
        let auto = store.autoplayOn
        let note = rep == .one ? "지금 곡을 계속 반복해요"
            : rep == .all ? "큐가 끝나면 처음부터 다시 재생해요"
            : auto ? "큐가 끝나가면 어울리는 곡을 이어 붙여요"
            : "큐(플레이리스트)만 재생하고 끝나면 멈춰요"
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                ModeChip(icon: "shuffle", label: "셔플", on: shuffle) { Task { await store.setShuffle(!shuffle) } }
                    .accessibilityIdentifier("shuffle-chip")
                ModeChip(icon: rep == .one ? "repeat.1" : "repeat", label: rep.label, on: rep != .off) { Task { await store.setRepeat(rep.next) } }
                    .accessibilityIdentifier("repeat-chip")
                // 반복 중엔 큐가 끝나지 않으니 자동 재생이 끼어들 자리가 없다 (서버도 반복 중엔 이어 붙이지 않는다)
                ModeChip(icon: "sparkles", label: "자동 재생", on: auto && rep == .off, pressed: auto) { Task { await store.setAutoplay(!auto) } }
                    .disabled(rep != .off)
                    .accessibilityIdentifier("autoplay-toggle")
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("재생 방식")
            Text(note).font(.pd(12)).foregroundStyle(Theme.faint)
                .accessibilityAddTraits(.updatesFrequently)
        }
        .padding(.horizontal, 8)
    }
}

/// 큐 패널의 재생 방식 칩 (켜지면 보라빛)
private struct ModeChip: View {
    let icon: String
    let label: String
    let on: Bool
    /// 보이스오버에 알릴 켜짐 상태 (자동 재생은 반복 중에 흐리게 보여도 설정은 켜져 있을 수 있다)
    var pressed: Bool?
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: icon).font(.system(size: 11, weight: .semibold))
                Text(label).font(.pd(13, .medium))
            }
            .foregroundStyle(on ? Theme.accent : hovering && enabled ? Theme.fg : Theme.dim)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(Capsule().fill(on ? Theme.accent.opacity(0.15) : Color.white.opacity(0.06)))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .opacity(enabled ? 1 : 0.4)
        .onHover { hovering = $0 }
        .accessibilityAddTraits((pressed ?? on) ? .isSelected : [])
    }
}

/// 행에 마우스를 올리면 보이는 X (큐에서 빼기)
private struct RemoveButton: View {
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark").font(.system(size: 12, weight: .semibold))
                .foregroundStyle(hovering ? Theme.fg : Theme.faint)
                .frame(width: 28, height: 28)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help("큐에서 빼기")
        .accessibilityLabel("큐에서 빼기")
    }
}

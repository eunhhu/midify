import SwiftUI

// 오프라인 듣기 화면 조각 (웹 components/Offline.tsx와 같은 모양·문구). 저장·재생 규칙은 Core/Offline.swift

/// 좋아요한 곡·플레이리스트 머리의 '오프라인 저장' 단추: 끔 → 저장 중 n/N → 저장됨
struct SaveToggle: View {
    let on: Bool
    let ids: [Int]
    let action: () -> Void
    @State private var hovering = false
    @Environment(\.compactActions) private var compact

    var body: some View {
        let off = OfflineStore.shared
        let done = off.savedCount(ids)
        let total = ids.count
        let complete = on && done >= total
        let fill = on ? Theme.accent.opacity(0.15) : hovering ? Color.white.opacity(0.1) : Color.white.opacity(0.05)
        Button(action: action) {
            // 머리 단추 줄이 좁으면 아이콘만 (CollectionHeader의 compactActions). 저장 중 몇 곡인지는 도움말로
            if compact {
                icon(complete: complete, syncing: on && !complete && off.syncing)
                    .foregroundStyle(on ? Theme.accent : hovering ? Theme.fg : Theme.dim)
                    .frame(width: 44, height: 44)
                    .background(Circle().fill(fill))
                    .contentShape(Circle())
            } else {
                HStack(spacing: 6) {
                    icon(complete: complete, syncing: on && !complete && off.syncing)
                    Text(!on ? "오프라인 저장" : complete ? "저장됨" : "저장 중 \(done)/\(total)").monospacedDigit()
                }
                .font(.pd(13, .medium))
                .foregroundStyle(on ? Theme.accent : hovering ? Theme.fg : Theme.dim)
                .padding(.horizontal, 14).frame(height: 36)
                .background(Capsule().fill(fill))
                .contentShape(Capsule())
                .fixedSize()
            }
        }
        .buttonStyle(PressStyle(pressed: 0.95))
        .onHover { hovering = $0 }
        .help(compact && on && !complete ? Text("저장 중 \(done)/\(total)") : on ? Text("이 기기 저장 끄기") : Text("인터넷 없이 들을 수 있게 이 기기에 저장"))
        .accessibilityLabel(on ? "오프라인 저장 끄기" : "오프라인 저장")
        .accessibilityIdentifier("save-toggle")
    }
}

extension SaveToggle {
    @ViewBuilder func icon(complete: Bool, syncing: Bool) -> some View {
        if syncing {
            ProgressView().controlSize(.small).tint(Theme.accent)
        } else {
            Image(systemName: complete ? "checkmark.circle.fill" : "arrow.down.circle").font(.system(size: 15, weight: .medium))
        }
    }
}

/// 보관함 아래: 이 기기에 저장한 곡 (오프라인이면 여기서 바로 듣는다)
struct SavedSection: View {
    @Environment(AppStore.self) private var store
    @State private var all = false

    var body: some View {
        let off = OfflineStore.shared
        let list = off.savedTracks
        if !list.isEmpty {
            let shown = all ? list : Array(list.prefix(10))
            let ids = list.map(\.itunesId)
            let total = list.reduce(0.0) { $0 + Double($1.durationMs ?? 0) / 1000 }
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .bottom) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("이 기기에 저장한 곡").font(.pd(20, .bold)).tracking(-0.3)
                        Text([String(localized: "\(list.count)곡"), fmtTotal(total), fmtBytes(off.bytes), off.syncing ? String(localized: "받는 중") : nil].compactMap { $0 }.joined(separator: " · "))
                            .font(.pd(13)).foregroundStyle(Theme.dim)
                    }
                    Spacer()
                    IconButton(systemName: "play.fill", size: 40, icon: 15, tint: Theme.fg, help: "저장한 곡 재생") {
                        Task { await store.playTracks(ids) }
                    }
                    IconButton(systemName: "shuffle", size: 40, icon: 15, help: "저장한 곡 셔플 재생") {
                        Task { await store.playTracks(ids, shuffle: true) }
                    }
                }
                .padding(.horizontal, 8).padding(.bottom, 8)
                TrackList(tracks: shown.map(\.track)) { i in Task { await store.playTracks(ids, startAt: i) } }
                if list.count > 10 {
                    LinkButton(all ? "접기" : "모두 보기 (\(list.count)곡)") { all.toggle() }
                        .padding(.horizontal, 8).padding(.top, 6)
                }
            }
            .accessibilityIdentifier("saved-section")
        }
    }
}

/// 창 위 가운데: 오프라인이면 늘 떠 있는 알림
struct OfflinePill: View {
    var body: some View {
        if Net.shared.offline {
            HStack(spacing: 6) {
                Image(systemName: "icloud.slash").font(.system(size: 11, weight: .semibold))
                Text("오프라인 · 저장한 곡만")
            }
            .font(.pd(12, .medium))
            .foregroundStyle(Theme.dim)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .background(Capsule().fill(.black.opacity(0.7)))
            .overlay(Capsule().stroke(Color.white.opacity(0.1)))
            .shadow(color: .black.opacity(0.3), radius: 8, y: 2)
            .allowsHitTesting(false)
            .transition(.opacity.combined(with: .move(edge: .top)))
            .accessibilityIdentifier("offline-pill")
        }
    }
}

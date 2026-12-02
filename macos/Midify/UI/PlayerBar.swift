import SwiftUI

/// 재생 위치 막대 (웹 .scrubber: 4pt 막대, 호버하면 보라색 + 손잡이)
struct Scrubber: View {
    @Environment(AppStore.self) private var store
    var big = false
    @State private var drag: Double?
    @State private var hovering = false

    var body: some View {
        let e = store.engine
        let dur = e.duration
        let pos = drag ?? e.position
        let pct = dur > 0 ? min(1, max(0, pos / dur)) : 0
        let lit = hovering || drag != nil
        let bar = GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color(hex: 0x3A3A44)).frame(height: 4)
                Capsule().fill(lit ? Theme.accent : Theme.fg).frame(width: max(0, g.size.width * pct), height: 4)
                Circle().fill(.white).frame(width: 12, height: 12).offset(x: g.size.width * pct - 6).opacity(lit ? 1 : 0)
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { v in drag = min(1, max(0, v.location.x / max(g.size.width, 1))) * dur }
                    .onEnded { v in
                        e.seekTrack(min(1, max(0, v.location.x / max(g.size.width, 1))) * dur)
                        drag = nil
                    }
            )
        }
        .frame(height: 16)
        .onHover { hovering = $0 }
        .disabled(e.loaded == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("재생 위치")
        .accessibilityValue("\(fmtTime(pos)) / \(fmtTime(dur))")
        .accessibilityAdjustableAction { dir in
            // 보이스오버로 올리고 내리면 5초씩
            switch dir {
            case .increment: e.seekTrack(e.position + 5)
            case .decrement: e.seekTrack(e.position - 5)
            @unknown default: break
            }
        }

        Group {
            if big {
                VStack(spacing: 4) {
                    bar
                    HStack {
                        Text(fmtTime(pos))
                        Spacer()
                        Text(fmtTime(dur))
                    }
                }
            } else {
                HStack(spacing: 8) {
                    Text(fmtTime(pos)).frame(width: 36, alignment: .trailing)
                    bar
                    Text(fmtTime(dur)).frame(width: 36, alignment: .leading)
                }
            }
        }
        .font(.pd(11).monospacedDigit())
        .foregroundStyle(Theme.faint)
    }
}

struct PlayButton: View {
    @Environment(AppStore.self) private var store
    var size: CGFloat = 36
    var icon: CGFloat = 16
    var body: some View {
        let e = store.engine
        let loading = e.waiting || (e.buffering && e.isPlaying)
        Button { e.togglePlay() } label: {
            ZStack {
                Circle().fill(Theme.fg)
                if loading {
                    ProgressView().controlSize(size > 48 ? .regular : .small).tint(Theme.bg)
                } else {
                    Image(systemName: e.isPlaying ? "pause.fill" : "play.fill")
                        .font(.system(size: icon, weight: .bold))
                        .foregroundStyle(Theme.bg)
                        .offset(x: e.isPlaying ? 0 : 1)
                }
            }
            .frame(width: size, height: size)
        }
        .buttonStyle(PressStyle(pressed: 0.94))
        .disabled(!e.hasItem)
        .opacity(e.hasItem ? 1 : 0.4)
        .help(e.isPlaying ? "일시정지" : "재생")
        .accessibilityLabel(e.isPlaying ? "일시정지" : "재생")
        .accessibilityIdentifier("play-toggle")
    }
}

/// 끄고 켜는 버튼(셔플·반복): 켜져 있으면 강조색 + 아래 점 (웹 ModeButton)
struct ModeButton: View {
    let systemName: String
    let on: Bool
    var big = false
    let label: String
    let help: String
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false
    var body: some View {
        let size: CGFloat = big ? 44 : 32
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: big ? 20 : 14, weight: .semibold))
                .foregroundStyle(on ? Theme.accent : hovering ? Theme.fg : Theme.dim)
                .frame(width: size, height: size)
                .background(Circle().fill(hovering && enabled ? Color.white.opacity(0.1) : .clear))
                .overlay(alignment: .bottom) {
                    if on { Circle().fill(Theme.accent).frame(width: 4, height: 4).offset(y: big ? -2 : 2) }
                }
                .contentShape(Circle())
        }
        .buttonStyle(PressStyle(pressed: 0.9))
        .opacity(enabled ? 1 : 0.3)
        .onHover { hovering = $0 }
        .help(help)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

struct ShuffleButton: View {
    @Environment(AppStore.self) private var store
    var big = false
    var body: some View {
        let on = store.shuffleOn
        ModeButton(systemName: "shuffle", on: on, big: big, label: "셔플", help: on ? "셔플 끄기 (원래 순서로)" : "셔플") {
            Task { await store.setShuffle(!on) }
        }
        .disabled(store.engine.latest?.items.isEmpty ?? true)
        .accessibilityIdentifier("shuffle-toggle")
    }
}

/// 반복: 끔 → 전체 → 한 곡 → 끔. 한 곡 반복은 1이 붙은 아이콘
struct RepeatButton: View {
    @Environment(AppStore.self) private var store
    var big = false
    var body: some View {
        let mode = store.repeatMode
        ModeButton(systemName: mode == .one ? "repeat.1" : "repeat", on: mode != .off, big: big, label: mode.label,
                   help: "\(mode.label)\(mode == .off ? "" : " 중") (누르면 \(mode.next.label))") {
            Task { await store.setRepeat(mode.next) }
        }
        .accessibilityIdentifier("repeat-toggle")
    }
}

/// 셔플 · 이전 · 재생 · 다음 · 반복
struct Transport: View {
    @Environment(AppStore.self) private var store
    var big = false
    var body: some View {
        let e = store.engine
        HStack(spacing: big ? 24 : 14) {
            ShuffleButton(big: big)
            IconButton(systemName: "backward.end.fill", size: big ? 48 : 32, icon: big ? 26 : 16, help: "이전 곡") { e.prev() }
                .disabled(!e.hasItem).opacity(e.hasItem ? 1 : 0.3)
            PlayButton(size: big ? 64 : 36, icon: big ? 26 : 15)
            IconButton(systemName: "forward.end.fill", size: big ? 48 : 32, icon: big ? 26 : 16, help: "다음 곡") { e.next() }
                .disabled(!e.hasItem).opacity(e.hasItem ? 1 : 0.3)
            RepeatButton(big: big)
        }
    }
}

/// 곡 정보 아래 줄: 준비 중이면 그걸 알려준다
struct Subline: View {
    @Environment(AppStore.self) private var store
    var size: CGFloat = 13
    var body: some View {
        let e = store.engine
        if e.waiting {
            HStack(spacing: 4) {
                ProgressView().controlSize(.mini).tint(Theme.accent)
                Text("곡을 준비하는 중")
            }
            .font(.pd(size)).foregroundStyle(Theme.accent)
        } else {
            Text(e.currentItem?.artist ?? "").font(.pd(size)).foregroundStyle(Theme.dim).lineLimit(1)
        }
    }
}

/// 하단 전체 플레이어 바
struct PlayerBar: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let e = store.engine
        HStack(spacing: 24) {
            // 왼쪽: 지금 곡
            HStack(spacing: 12) {
                if let item = e.currentItem {
                    Button { store.showNow = true } label: { Artwork(item.artworkUrl, size: 200).frame(width: 56, height: 56) }
                        .buttonStyle(.plain).help("재생 화면 열기")
                        .accessibilityLabel("재생 화면 열기")
                    VStack(alignment: .leading, spacing: 2) {
                        Button { store.showNow = true } label: { Text(item.title).font(.pd(14, .medium)).foregroundStyle(Theme.fg).lineLimit(1) }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("bar-title")
                        Subline()
                    }
                    LikeButton(itunesId: item.itunesId)
                } else {
                    Text("듣고 싶은 곡을 골라보세요").font(.pd(14)).foregroundStyle(Theme.faint)
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity)

            // 가운데: 조작
            VStack(spacing: 4) {
                Transport()
                Scrubber()
            }
            .frame(maxWidth: 600)

            // 오른쪽: 패널 · 크게 보기
            HStack(spacing: 4) {
                Spacer(minLength: 0)
                IconButton(systemName: "quote.bubble", active: store.panel == .lyrics, help: "가사") {
                    store.panel = store.panel == .lyrics ? nil : .lyrics
                }
                IconButton(systemName: "list.bullet", active: store.panel == .queue, help: "재생 목록") {
                    store.panel = store.panel == .queue ? nil : .queue
                }
                IconButton(systemName: "arrow.up.left.and.arrow.down.right", help: "크게 보기") { store.showNow = true }
                    .disabled(!e.hasItem)
            }
            .frame(maxWidth: .infinity)
        }
        .padding(.horizontal, 16)
        .frame(height: 84)
        .background(Theme.panel.opacity(0.95))
        .overlay(alignment: .top) { Rectangle().fill(Theme.line).frame(height: 1) }
    }
}

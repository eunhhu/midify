import AppKit
import SwiftUI

/// 재생 위치 막대 (웹 .scrubber: 4pt 막대, 호버하면 보라색 + 손잡이).
/// 가사가 보이면 놓을 자리가 가사 줄 시작에 붙고(웹 player/scrub.ts와 같은 규칙), 가사는 그 줄로 따라간다.
/// 줄에 붙을 때마다 트랙패드가 톡 (포스 터치 트랙패드에서 끌 때만. 마우스는 조용하다)
struct Scrubber: View {
    @Environment(AppStore.self) private var store
    var big = false
    /// 가사 줄에 붙기 (메뉴바 창처럼 가사가 옆에 없는 막대는 끈다)
    var snaps = true
    /// 끄는 중 커서 아래 위치(초): 손잡이·채움은 여기
    @State private var drag: Double?
    /// 놓으면 갈 위치(초, 가사 줄에 붙인 값): 시각·가사·이동은 여기
    @State private var aim: Double?
    @State private var times: [Double] = []
    @State private var lastLine = -1
    @State private var hovering = false
    /// 끄는 중 (끌기가 놓기 없이 취소돼도 — 창이 비활성이 되는 등 — 풀리게)
    @GestureState private var pressing = false

    var body: some View {
        let e = store.engine
        let dur = e.duration
        let shown = aim ?? e.position
        let pct = dur > 0 ? min(1, max(0, (drag ?? e.position) / dur)) : 0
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
                    .updating($pressing) { _, s, _ in s = true }
                    .onChanged { v in follow(v.location.x, width: g.size.width, dur: dur) }
                    .onEnded { v in
                        let to = follow(v.location.x, width: g.size.width, dur: dur)
                        // 먼저 옮기고 끄는 상태를 푼다: 반대로 하면 가사가 옛 줄로 한 번 깜빡인다
                        e.seekTrack(to)
                        release()
                    }
            )
        }
        .onChange(of: pressing) { _, p in if !p && drag != nil { release() } } // 놓기 없이 끝남 → 옮기지 않고 푼다
        .onDisappear { if drag != nil { release() } }
        .frame(height: 16)
        .onHover { hovering = $0 }
        .disabled(e.loaded == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("재생 위치")
        .accessibilityValue("\(fmtTime(shown)) / \(fmtTime(dur))")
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
                        Text(fmtTime(shown)).foregroundStyle(drag != nil ? Theme.fg : Theme.faint)
                        Spacer()
                        Text(fmtTime(dur))
                    }
                }
            } else {
                HStack(spacing: 8) {
                    Text(fmtTime(shown)).foregroundStyle(drag != nil ? Theme.fg : Theme.faint).frame(width: 36, alignment: .trailing)
                    bar
                    Text(fmtTime(dur)).frame(width: 36, alignment: .leading)
                }
            }
        }
        .font(.pd(11).monospacedDigit())
        .foregroundStyle(Theme.faint)
    }

    private func release() {
        drag = nil
        aim = nil
        store.scrubTarget = nil
        lastLine = -1
    }

    /// 커서 x를 따라간다: 손잡이는 커서 그대로, 놓을 자리는 가까운 가사 줄에 붙인 값 (돌려준다)
    @discardableResult
    private func follow(_ x: CGFloat, width: CGFloat, dur: Double) -> Double {
        if drag == nil {
            // 끌기 시작: 지금 보이는 가사의 줄 시각을 잡아 둔다
            times = snaps ? store.visibleLyricTimes : []
            lastLine = -1
        }
        let raw = min(1, max(0, x / max(width, 1))) * dur
        // 붙는 거리: 막대 위 8pt 안쪽, 그래도 3초까지 (웹 마우스와 같음)
        let radius = min(3, 8 / max(width, 1) * dur)
        let s = snapToLines(raw, times, radius: radius, duration: dur)
        drag = raw
        aim = s.sec
        store.scrubTarget = s.sec
        if s.line >= 0 && s.line != lastLine {
            // 줄에 붙을 때 톡. 포스 터치 트랙패드에 손가락이 닿아 있을 때만 느껴진다 (마우스면 아무 일 없음)
            NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
        }
        lastLine = s.line
        return s.sec
    }
}

struct PlayButton: View {
    @Environment(AppStore.self) private var store
    var size: CGFloat = 36
    var icon: CGFloat = 16
    var body: some View {
        let e = store.engine
        let loading = store.starting != nil || e.waiting || (e.buffering && e.isPlaying)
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
        ModeButton(systemName: "shuffle", on: on, big: big, label: String(localized: "셔플"),
                   help: on ? String(localized: "셔플 끄기 (원래 순서로)") : String(localized: "셔플")) {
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
                   help: mode.help) {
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
    /// 아티스트 이름을 누르면 아티스트 화면으로 (창 안에서만. 메뉴바 창은 글자만)
    var linked = false
    /// 넘어가며 사라지는 중인 앞 곡 (크게 보기). 있으면 지금 곡 대신 이 곡으로 그린다
    var leaving: QueueItem? = nil
    var body: some View {
        let e = store.engine
        let current = leaving ?? e.currentItem
        if e.waiting, leaving == nil {
            HStack(spacing: 4) {
                ProgressView().controlSize(.mini).tint(Theme.accent)
                Text("곡을 준비하는 중")
            }
            .font(.pd(size)).foregroundStyle(Theme.accent)
        } else if let item = current, item.noCatalog {
            // YouTube 곡·올린 곡: 아티스트 화면이 없다 → 뱃지 + 글자
            HStack(spacing: 6) {
                SourceBadge.of(youtube: item.isYoutube, upload: item.isUpload)
                Text(item.artist).font(.pd(size)).foregroundStyle(Theme.dim).lineLimit(1)
            }
        } else if linked, let item = current {
            ArtistLink(item.artist, color: Theme.dim) { Task { await store.openArtist(item.itunesId) } }
                .font(.pd(size)).lineLimit(1)
        } else {
            Text(current?.artist ?? "").font(.pd(size)).foregroundStyle(Theme.dim).lineLimit(1)
        }
    }
}

/// 음량: 아이콘 = 음소거, 막대 = 음량 (웹 VolumeControl). 음소거로 바뀔 땐 손잡이가 미끄러지고, 끌 땐 바로 따라간다
struct VolumeControl: View {
    @Environment(AppStore.self) private var store
    @State private var hovering = false
    @State private var dragging = false

    var body: some View {
        let e = store.engine
        let level = e.audibleVolume
        let lit = hovering || dragging
        HStack(spacing: 2) {
            IconButton(systemName: level == 0 ? "speaker.slash.fill" : level < 0.5 ? "speaker.wave.1.fill" : "speaker.wave.2.fill",
                       active: e.muted, help: e.muted ? "음소거 해제 (⇧⌘M)" : "음소거 (⇧⌘M)") {
                withAnimation(Motion.move(0.25)) { e.toggleMute() }
            }
            .accessibilityLabel("음소거")
            .accessibilityAddTraits(e.muted ? .isSelected : [])
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color(hex: 0x3A3A44)).frame(height: 4)
                    Capsule().fill(lit ? Theme.accent : Theme.fg).frame(width: max(0, g.size.width * level), height: 4)
                    Circle().fill(.white).frame(width: 12, height: 12).offset(x: g.size.width * level - 6).opacity(lit ? 1 : 0)
                }
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { v in
                            dragging = true
                            e.setVolume(v.location.x / max(g.size.width, 1))
                        }
                        .onEnded { _ in dragging = false }
                )
            }
            .frame(width: 96, height: 16)
            .onHover { hovering = $0 }
            .help("음량 (⌘↑ ⌘↓)")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("음량")
            .accessibilityValue("\(Int((level * 100).rounded()))%")
            .accessibilityAdjustableAction { dir in
                switch dir {
                case .increment: e.setVolume(level + 0.05)
                case .decrement: e.setVolume(level - 0.05)
                @unknown default: break
                }
            }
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
                    Button { store.showNow = true } label: { Artwork(item.artworkUrl, size: 200, fade: true).frame(width: 56, height: 56) }
                        .buttonStyle(.plain).help("재생 화면 열기")
                        .accessibilityLabel("재생 화면 열기")
                    VStack(alignment: .leading, spacing: 2) {
                        Button { store.showNow = true } label: { Text(item.title).font(.pd(14, .medium)).foregroundStyle(Theme.fg).lineLimit(1) }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("bar-title")
                        Subline(linked: true)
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

            // 오른쪽: 음량 · 패널 · 크게 보기
            HStack(spacing: 4) {
                Spacer(minLength: 0)
                VolumeControl().padding(.trailing, 4)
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
        .task(id: e.nextItem?.trackId) {
            // 다음 곡의 작은 아트를 미리 (여기 · 사이드바 카드 200, 카드 배경 100): 곡이 바뀌는 순간 바로 이어지게
            for size in [200, 100] {
                guard !Task.isCancelled, let url = artworkURL(e.nextItem?.artworkUrl, size: size) else { return }
                _ = await ImageLoader.shared.load(url)
            }
        }
    }
}

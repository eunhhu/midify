import SwiftUI

/// 곡 준비 단계를 배달 현황처럼: 찾는 중 → 받는 중 → 변환 중 → 재생
struct PrepSteps: View {
    let status: String?
    var compact = false
    var light = false

    static let steps = ["찾는 중", "받는 중", "변환 중", "재생"]

    static func step(_ status: String?) -> Int {
        switch status {
        case "downloading": 1
        case "processing": 2
        case "ready": 3
        default: 0 // pending · matching
        }
    }

    var body: some View {
        let cur = Self.step(status)
        let failed = status == "failed"
        HStack(spacing: 0) {
            ForEach(0..<Self.steps.count, id: \.self) { i in
                VStack(spacing: compact ? 3 : 6) {
                    ZStack {
                        Circle().fill(i < cur ? Theme.accentStrong : i == cur ? (failed ? Theme.danger : Theme.accent) : Color.white.opacity(0.12))
                            .frame(width: compact ? 10 : 16, height: compact ? 10 : 16)
                        if i < cur {
                            Image(systemName: "checkmark").font(.system(size: compact ? 6 : 8, weight: .heavy)).foregroundStyle(.white)
                        } else if i == cur && !failed {
                            Circle().stroke(Theme.accent.opacity(0.5), lineWidth: 2)
                                .frame(width: compact ? 16 : 24, height: compact ? 16 : 24)
                                .modifier(Pulse())
                        }
                    }
                    .frame(width: compact ? 16 : 24, height: compact ? 16 : 24)
                    if !compact {
                        Text(failed && i == cur ? "못 가져옴" : Self.steps[i])
                            .font(.pd(11, i == cur ? .semibold : .regular))
                            .foregroundStyle(i == cur ? (failed ? Theme.danger : (light ? .white : Theme.fg)) : (light ? .white.opacity(0.45) : Theme.faint))
                            .fixedSize()
                    }
                }
                if i < Self.steps.count - 1 {
                    Rectangle()
                        .fill(i < cur ? Theme.accentStrong : Color.white.opacity(0.12))
                        .frame(height: 2)
                        .frame(maxWidth: .infinity)
                        .padding(.bottom, compact ? 0 : 18)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("곡 준비: \(failed ? "실패" : Self.steps[cur])")
    }
}

/// 숨 쉬듯 커졌다 작아지는 고리 (지금 단계)
private struct Pulse: ViewModifier {
    @State private var on = false
    func body(content: Content) -> some View {
        content
            .scaleEffect(on ? 1.15 : 0.8)
            .opacity(on ? 0 : 1)
            .onAppear { withAnimation(.easeOut(duration: 1.1).repeatForever(autoreverses: false)) { on = true } }
    }
}

/// 사이드바 아래: 지금 재생 중 카드 (아트 · 제목 · 진행 · 시간, 준비 중이면 단계)
struct NowPlayingCard: View {
    @Environment(AppStore.self) private var store
    @State private var hovering = false

    var body: some View {
        let e = store.engine
        if let item = e.currentItem {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    Artwork(item.artworkUrl, size: 200, radius: 8)
                        .frame(width: 44, height: 44)
                        .overlay(alignment: .bottomTrailing) {
                            if e.isPlaying && !e.waiting {
                                Eq(paused: false).scaleEffect(0.7).frame(width: 18, height: 18)
                                    .background(Circle().fill(.black.opacity(0.65))).offset(x: 5, y: 5)
                            }
                        }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(item.title).font(.pd(13, .semibold)).lineLimit(1)
                        Text(item.artist).font(.pd(12)).foregroundStyle(Theme.dim).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                if e.waiting {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("곡을 준비하는 중").font(.pd(11, .semibold)).foregroundStyle(Theme.accent)
                        PrepSteps(status: e.preparingStatus, compact: true)
                    }
                } else {
                    CardProgress()
                }
            }
            .padding(10)
            .background(
                ZStack {
                    RoundedRectangle(cornerRadius: 12).fill(Theme.raise)
                    // 앨범 아트 색이 은은하게 번지는 배경
                    Artwork(item.artworkUrl, size: 100, radius: 12).blur(radius: 24).opacity(0.25)
                }
                .clipShape(RoundedRectangle(cornerRadius: 12))
            )
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.white.opacity(hovering ? 0.12 : 0.06)))
            .contentShape(RoundedRectangle(cornerRadius: 12))
            .onHover { hovering = $0 }
            .onTapGesture { store.showNow = true }
            .help("크게 보기")
            .pressable("지금 재생 중: \(item.title), \(item.artist)", value: e.waiting ? "곡을 준비하는 중" : e.isPlaying ? "재생 중" : "일시정지됨",
                       hint: "크게 보기", radius: 12) { store.showNow = true }
            .accessibilityIdentifier("sidebar-now-playing")
        }
    }
}

/// 카드의 진행 막대 · 시간. 재생 위치를 읽는 건 여기뿐이라, 초가 바뀔 때 이것만 다시 그린다
/// (카드 본문에서 읽으면 창이 열려 있는 내내 아트 번짐 배경까지 초당 4번 다시 그렸다)
private struct CardProgress: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let e = store.engine
        let at = Double(e.wholeSecond)
        VStack(spacing: 4) {
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.1))
                    Capsule().fill(LinearGradient(colors: [Theme.accentStrong, Theme.accent], startPoint: .leading, endPoint: .trailing))
                        .frame(width: g.size.width * (e.duration > 0 ? min(1, max(0, at / e.duration)) : 0))
                }
            }
            .frame(height: 3)
            HStack {
                Text(fmtTime(at))
                Spacer()
                Text("-" + fmtTime(max(0, e.duration - at)))
            }
            .font(.pd(10).monospacedDigit()).foregroundStyle(Theme.faint)
        }
    }
}

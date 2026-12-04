import SwiftUI

/// 싱크 가사면 지금 줄을 따라가고, 줄을 누르면 그 위치로. 일반 가사면 그냥 보여준다.
/// 스크롤 규칙 (웹 Lyrics.tsx와 같음):
/// - 처음 보일 때·가사가 새로 그려질 때 → 애니메이션 없이 바로 지금 줄 (위에서 38% 지점)
/// - 줄이 바뀔 때 → 부드럽게 따라감
/// - 사용자가 스크롤하면 그동안은 안 따라가고, 손을 뗀 지 4초 뒤 지금 줄로 돌아감
/// - 일반 가사는 따라갈 줄이 없으니 사용자가 둔 위치 그대로 (곡이 바뀔 때만 맨 위로)
/// - 재생 위치 막대를 끄는 중이면 놓을 자리의 줄로 바로 따라가고(강조색), 손으로 스크롤해 둔 건 버린다.
///   보이는 동안 줄 시각을 store에 알려 막대가 그 줄에 붙게 한다 (웹 player/scrub.ts)
struct LyricsView: View {
    @Environment(AppStore.self) private var store
    var big = false
    @State private var lyrics: Lyrics?
    @State private var loading = false
    @State private var userScrolling = false
    @State private var resume: Task<Void, Never>?
    /// store.lyricTimes에 등록하는 열쇠 (가사 화면이 둘 떠 있을 수 있다: 오른쪽 패널, 크게 보기)
    @State private var sourceId = UUID()
    /// 읽어 둔 싱크 가사 (막대를 끄는 동안 화면이 자주 다시 그려져도 LRC를 매번 다시 읽지 않게)
    @State private var parsed = ParsedLrc()

    private var trackId: Int? { store.engine.currentItem?.trackId }

    var body: some View {
        let lines = parsed.lines(lyrics?.synced)
        let scrubbing = store.scrubTarget != nil
        let current = activeLine(lines, store.scrubTarget ?? store.engine.position)
        ScrollViewReader { proxy in
            ScrollView {
                Group {
                    if trackId == nil {
                        empty("재생 중인 곡이 없어요")
                    } else if loading && lyrics == nil {
                        empty("가사 불러오는 중…")
                    } else if !lines.isEmpty {
                        LyricLines(lines: lines, current: current, scrubbing: scrubbing, big: big) { store.engine.seekTrack($0) }
                            .equatable()
                            .padding(.vertical, 240)
                    } else if let plain = lyrics?.plain, !plain.isEmpty {
                        Text(plain)
                            .font(.pd(big ? 20 : 15, big ? .semibold : .regular))
                            .lineSpacing(6)
                            .foregroundStyle(Theme.dim)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 24)
                            .textSelection(.enabled)
                    } else {
                        empty(lyrics?.instrumental == true ? "연주곡이에요" : "가사를 찾지 못했어요")
                    }
                }
                .id("top")
            }
            .scrollIndicators(.never)
            .onScrollPhaseChange { _, phase in
                // 사용자가 잡고 움직일 때만 (코드로 하는 scrollTo는 animating)
                if phase == .interacting || phase == .decelerating {
                    userScrolling = true
                    resume?.cancel()
                } else if phase == .idle && userScrolling {
                    resume?.cancel()
                    resume = Task {
                        try? await Task.sleep(for: .seconds(4))
                        guard !Task.isCancelled else { return }
                        userScrolling = false
                        follow(proxy, current: activeLine(lines, store.engine.position), lines: lines, animated: true)
                    }
                }
            }
            // 줄이 바뀜 → 부드럽게. 막대를 끄는 중엔 커서를 바로 따라가게 즉시
            .onChange(of: current) { _, i in follow(proxy, current: i, lines: lines, animated: store.scrubTarget == nil) }
            // 막대를 잡으면 손으로 스크롤해 둔 상태는 버린다 (끄는 위치를 따라가야 하니까)
            .onChange(of: scrubbing) { _, on in
                guard on else { return }
                userScrolling = false
                resume?.cancel()
                follow(proxy, current: current, lines: lines, animated: false)
            }
            .onChange(of: lines, initial: true) { _, l in store.lyricTimes[sourceId] = l.map(\.time) }
            .onDisappear { store.lyricTimes[sourceId] = nil }
            .onChange(of: lines.count) { _, _ in follow(proxy, current: current, lines: lines, animated: false) }
            .onAppear {
                store.lyricTimes[sourceId] = lines.map(\.time)
                follow(proxy, current: current, lines: lines, animated: false)
            }
            .task(id: trackId) {
                // 곡이 바뀜: 이전 곡에서 한 스크롤은 의미 없음 → 맨 위, 새로 불러오기
                userScrolling = false
                resume?.cancel()
                lyrics = nil
                proxy.scrollTo("top", anchor: .top)
                guard let id = trackId else { return }
                if let c = ResponseCache.values["lyrics:\(id)"] as? Lyrics {
                    lyrics = c
                } else {
                    loading = true
                    let l = try? await APIClient.current.lyrics(id)
                    guard !Task.isCancelled else { return }
                    loading = false
                    lyrics = l
                    if let l { ResponseCache.values["lyrics:\(id)"] = l }
                }
                try? await Task.sleep(for: .milliseconds(50)) // 줄이 그려진 뒤
                let l = parsed.lines(lyrics?.synced)
                follow(proxy, current: activeLine(l, store.engine.position), lines: l, animated: false)
            }
        }
        .accessibilityIdentifier("lyrics")
    }

    private func follow(_ proxy: ScrollViewProxy, current: Int, lines: [LyricLine], animated: Bool) {
        guard !userScrolling, !lines.isEmpty else { return }
        let anchor = UnitPoint(x: 0, y: 0.38)
        if current < 0 {
            if animated { withAnimation(.easeInOut(duration: 0.35)) { proxy.scrollTo("top", anchor: .top) } } else { proxy.scrollTo("top", anchor: .top) }
            return
        }
        if animated {
            withAnimation(.easeInOut(duration: 0.35)) { proxy.scrollTo(current, anchor: anchor) }
        } else {
            proxy.scrollTo(current, anchor: anchor)
        }
    }

    private func empty(_ text: String) -> some View {
        Text(text).font(.pd(14)).foregroundStyle(Theme.faint).frame(maxWidth: .infinity, minHeight: 160)
    }
}

/// 같은 LRC면 읽어 둔 줄을 그대로 (화면을 그리는 중에 바꿔도 다시 그리게 하지 않는 보관함)
private final class ParsedLrc {
    private var key: String?
    private var cached: [LyricLine] = []
    func lines(_ lrc: String?) -> [LyricLine] {
        guard let lrc else { return [] }
        if lrc != key {
            key = lrc
            cached = parseLrc(lrc)
        }
        return cached
    }
}

/// 줄 목록. 위의 body는 재생 위치를 읽어 0.25초마다 다시 도는데, 줄 수십 개를 그때마다 다시 만들지 않게
/// 지금 줄(·끄는 중인지)이 바뀔 때만 다시 그린다 (.equatable())
private struct LyricLines: View, Equatable {
    let lines: [LyricLine]
    let current: Int
    let scrubbing: Bool
    let big: Bool
    let seek: (Double) -> Void

    nonisolated static func == (a: Self, b: Self) -> Bool {
        a.current == b.current && a.scrubbing == b.scrubbing && a.big == b.big && a.lines == b.lines
    }

    var body: some View {
        VStack(alignment: .leading, spacing: big ? 20 : 12) {
            ForEach(Array(lines.enumerated()), id: \.offset) { i, l in
                Button { seek(l.time) } label: {
                    Text(l.text.isEmpty ? "♪" : l.text)
                        .font(.pd(big ? 30 : 18, .semibold))
                        .lineSpacing(2)
                        .foregroundStyle(i == current ? (scrubbing ? Theme.accent : Theme.fg) : Theme.fg.opacity(i < current ? 0.35 : 0.45))
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .id(i)
            }
        }
    }
}

import SwiftUI

/// 싱크 가사면 지금 줄을 따라가고, 줄을 누르면 그 위치로. 일반 가사면 그냥 보여준다.
/// 스크롤 규칙 (웹 Lyrics.tsx와 같음):
/// - 처음 보일 때·가사가 새로 그려질 때 → 애니메이션 없이 바로 지금 줄 (위에서 38% 지점)
/// - 줄이 바뀔 때 → 부드럽게 따라감
/// - 사용자가 스크롤하면 그동안은 안 따라가고, 손을 뗀 지 4초 뒤 지금 줄로 돌아감
/// - 일반 가사는 따라갈 줄이 없으니 사용자가 둔 위치 그대로 (곡이 바뀔 때만 맨 위로)
struct LyricsView: View {
    @Environment(AppStore.self) private var store
    var big = false
    @State private var lyrics: Lyrics?
    @State private var loading = false
    @State private var userScrolling = false
    @State private var resume: Task<Void, Never>?

    private var trackId: Int? { store.engine.currentItem?.trackId }

    var body: some View {
        let lines = lyrics?.synced.map(parseLrc) ?? []
        let current = activeLine(lines, store.engine.position)
        ScrollViewReader { proxy in
            ScrollView {
                Group {
                    if trackId == nil {
                        empty("재생 중인 곡이 없어요")
                    } else if loading && lyrics == nil {
                        empty("가사 불러오는 중…")
                    } else if !lines.isEmpty {
                        VStack(alignment: .leading, spacing: big ? 20 : 12) {
                            ForEach(Array(lines.enumerated()), id: \.offset) { i, l in
                                Button { store.engine.seekTrack(l.time) } label: {
                                    Text(l.text.isEmpty ? "♪" : l.text)
                                        .font(.pd(big ? 30 : 18, .semibold))
                                        .lineSpacing(2)
                                        .foregroundStyle(i == current ? Theme.fg : Theme.fg.opacity(i < current ? 0.35 : 0.45))
                                        .multilineTextAlignment(.leading)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .id(i)
                            }
                        }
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
            .onChange(of: current) { _, i in follow(proxy, current: i, lines: lines, animated: true) }
            .onChange(of: lines.count) { _, _ in follow(proxy, current: current, lines: lines, animated: false) }
            .onAppear { follow(proxy, current: current, lines: lines, animated: false) }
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
                follow(proxy, current: activeLine(lyrics?.synced.map(parseLrc) ?? [], store.engine.position), lines: lyrics?.synced.map(parseLrc) ?? [], animated: false)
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

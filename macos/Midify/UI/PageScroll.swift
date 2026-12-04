import SwiftUI

/// 화면 본문 스크롤. 기록 칸마다 보던 자리를 적어 두었다가 뒤로 돌아오면 되살린다 (웹 lib/tabs.ts와 같은 규칙).
/// 새로 들어간 화면은 맨 위. 각 화면의 세로 ScrollView 대신 쓴다
struct PageScroll<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView { content }.modifier(RememberScroll())
    }
}

/// 세로 스크롤 기억·되살리기.
/// - 내용이 그 높이만큼 그려질 때까지 잠깐(최대 1초) 기다렸다 맞춘다 (목록이 캐시에서 바로 그려지면 첫 프레임에)
/// - 맞추기 전엔 적지 않는다: 새로 뜬 화면의 0이 보던 자리를 덮어쓰지 않게
/// - 지금 칸의 화면일 때만 적는다: 떠나는 화면이 사라지며 내는 값이 다른 칸에 들어가지 않게
private struct RememberScroll: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(\.pageMemory) private var memory
    @State private var position = ScrollPosition(edge: .top)
    /// 그릴 때마다 바뀌는 값이라 화면을 다시 그리지 않게 상자에 둔다
    @State private var box = Box()

    private final class Box {
        var y: CGFloat = 0
        var maxY: CGFloat = 0
        var ready = false
    }

    /// 맨 위를 0으로 센 지금 위치와 갈 수 있는 끝 (창 위쪽 여백 contentInsets만큼 더한다. scrollTo(y:)도 같은 기준)
    private struct Geo: Equatable {
        var y: CGFloat
        var maxY: CGFloat
    }

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .onScrollGeometryChange(for: Geo.self) { g in
                Geo(
                    y: g.contentOffset.y + g.contentInsets.top,
                    maxY: max(0, g.contentSize.height + g.contentInsets.top + g.contentInsets.bottom - g.containerSize.height)
                )
            } action: { _, now in
                box.y = now.y
                box.maxY = now.maxY
                if E2E.enabled && memory.visit == store.visitId { E2E.liveY = now.y }
                if box.ready && memory.visit == store.visitId { memory.scrollY = now.y }
            }
            .task {
                let target = memory.scrollY
                if target > 1 {
                    // 내용이 그만큼 길어질 때까지 기다렸다 옮기고, 정말 거기 갔는지 보고 아니면 다시 (창을 막 다시 연 때는
                    // 첫 이동이 먹지 않는다). 1.2초 안에 못 가면 갈 수 있는 데까지
                    let until = Date().addingTimeInterval(1.2)
                    var tries = 0
                    while Date() < until {
                        if box.maxY >= target - 1 {
                            let want = min(target, box.maxY)
                            if abs(box.y - want) <= 1 { break }
                            // 같은 값을 다시 넣으면 움직이지 않으니 번갈아 살짝 다르게
                            position.scrollTo(y: want + (tries % 2 == 0 ? 0 : 0.5))
                            tries += 1
                        }
                        try? await Task.sleep(for: .milliseconds(32))
                    }
                    if abs(box.y - min(target, box.maxY)) > 1 { position.scrollTo(y: min(target, box.maxY)) }
                    if E2E.enabled { E2E.emit(["restore": target, "landed": box.y, "tries": tries]) }
                    try? await Task.sleep(for: .milliseconds(80)) // 옮긴 자리가 자리 잡은 뒤부터 적는다
                }
                box.ready = true
                if E2E.enabled { E2E.scrollPage = { y in position.scrollTo(y: y) } }
            }
    }
}

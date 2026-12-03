import SwiftUI
import UniformTypeIdentifiers

/// 끌어서 순서 바꾸기 (큐의 다음 곡 · 플레이리스트. 웹 lib/reorder.ts).
/// 행을 끌어 다른 행 위에 놓으면 그 자리로 간다 (위로 끌면 그 행 앞, 아래로 끌면 뒤).
/// 키보드·보이스오버는 행 메뉴의 '위로 옮기기' · '아래로 옮기기'로

extension UTType {
    /// 앱 안에서만 쓰는 끌기 내용 (다른 앱·검색창에 글자로 떨어지지 않게 글자 형식을 쓰지 않는다)
    static let midifyRow = UTType(exportedAs: "dev.midify.row")
}

/// 끌고 있는 행: 어느 목록의 몇 번째인지
struct RowDrag: Codable, Hashable, Transferable {
    let list: String
    let index: Int

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .midifyRow)
    }
}

private struct Reorderable: ViewModifier {
    @Environment(AppStore.self) private var store
    let list: String
    let index: Int
    let onMove: (Int, Int) -> Void
    @State private var targeted = false

    func body(content: Content) -> some View {
        // 끄는 행이 위에서 왔으면 이 행 아래에, 아래에서 왔으면 위에 선을 긋는다 (놓으면 들어갈 자리)
        let from = store.dragRow?.list == list ? store.dragRow?.index : nil
        let line = targeted && from != nil && from != index
        content
            .draggable(start())
            .dropDestination(for: RowDrag.self) { items, _ in
                guard let d = items.first, d.list == list, d.index != index else { return false }
                onMove(d.index, index)
                return true
            } isTargeted: { targeted = $0 }
            .overlay(alignment: (from ?? 0) > index ? .top : .bottom) {
                if line {
                    Capsule().fill(Theme.accent).frame(height: 2).padding(.horizontal, 8)
                        .transition(.opacity)
                        .accessibilityHidden(true)
                }
            }
            .animation(Motion.enter(0.12), value: line)
    }

    /// 끌기가 시작될 때 불린다 (draggable이 이때 내용을 만든다)
    private func start() -> RowDrag {
        let d = RowDrag(list: list, index: index)
        store.dragRow = d
        return d
    }
}

extension View {
    /// list: 같은 목록끼리만 놓인다. onMove(from, to): from 자리의 곡을 빼서 to 자리에
    @ViewBuilder
    func reorderable(_ list: String, index: Int, enabled: Bool = true, onMove: @escaping (Int, Int) -> Void) -> some View {
        if enabled { modifier(Reorderable(list: list, index: index, onMove: onMove)) } else { self }
    }
}

/// 행 메뉴의 위로 · 아래로 옮기기 (키보드 · 보이스오버). range: 옮길 수 있는 자리 (큐: 다음 곡들)
@MainActor
func moveItems(_ index: Int, in range: ClosedRange<Int>, onMove: @escaping @MainActor (Int, Int) -> Void) -> [MenuExtra] {
    var out: [MenuExtra] = []
    if index > range.lowerBound { out.append(MenuExtra(label: "위로 옮기기", icon: "arrow.up") { onMove(index, index - 1) }) }
    if index < range.upperBound { out.append(MenuExtra(label: "아래로 옮기기", icon: "arrow.down") { onMove(index, index + 1) }) }
    return out
}

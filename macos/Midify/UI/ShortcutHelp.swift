import SwiftUI

/// 키보드 단축키 모음 (도움말 › 키보드 단축키, ⌘/). 웹의 ? 창과 같은 자리 — 맥 앱 메뉴의 단축키를 그대로 보여 준다
struct ShortcutHelp: View {
    @Environment(\.dismiss) private var dismiss

    private struct Item: Identifiable {
        let keys: [String]
        let label: String
        var id: String { label + keys.joined() }
    }

    private let groups: [(String, [Item])] = [
        ("재생", [
            Item(keys: ["Space"], label: "재생 / 일시정지"),
            Item(keys: ["⌘", "→"], label: "다음 곡"),
            Item(keys: ["⌘", "←"], label: "이전 곡"),
            Item(keys: ["⌥", "⌘", "→"], label: "5초 앞으로"),
            Item(keys: ["⌥", "⌘", "←"], label: "5초 뒤로"),
            Item(keys: ["⌘", "S"], label: "셔플 켜기 / 끄기"),
            Item(keys: ["⌘", "R"], label: "반복 (끔 → 전체 → 한 곡)"),
            Item(keys: ["⌘", "L"], label: "지금 곡 좋아요"),
            Item(keys: ["⌘", "↑"], label: "음량 높이기"),
            Item(keys: ["⌘", "↓"], label: "음량 낮추기"),
            Item(keys: ["⇧", "⌘", "M"], label: "음소거"),
            Item(keys: ["⌘", "Z"], label: "실행 취소 (큐·플레이리스트에서 빼기, 큐 비우기)"),
        ]),
        ("이동", [
            Item(keys: ["⌘", "F"], label: "검색"),
            Item(keys: ["⌘", "1"], label: "홈"),
            Item(keys: ["⌘", "2"], label: "트렌딩"),
            Item(keys: ["⌘", "3"], label: "보관함"),
            Item(keys: ["⌘", "4"], label: "좋아요한 곡"),
            Item(keys: ["⌘", "["], label: "뒤로"),
            Item(keys: ["⌘", "N"], label: "새 플레이리스트"),
            Item(keys: ["⌘", ","], label: "설정"),
        ]),
        ("화면", [
            Item(keys: ["⇧", "⌘", "F"], label: "크게 보기"),
            Item(keys: ["⌥", "⌘", "Q"], label: "재생 목록 패널"),
            Item(keys: ["⌥", "⌘", "L"], label: "가사 패널"),
            Item(keys: ["Esc"], label: "닫기 (크게 보기 · 패널 · 확인 창)"),
            Item(keys: ["Return"], label: "고른 곡 재생 (키보드 탐색 켰을 때)"),
            Item(keys: ["⌘", "/"], label: "단축키 보기"),
            Item(keys: ["⌘", "W"], label: "창 닫기 (메뉴바·노치에서 계속 재생)"),
            Item(keys: ["⌘", "Q"], label: "종료 (창이 열려 있을 때)"),
        ]),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Text("키보드 단축키").font(.pd(18, .semibold))
                Spacer()
                Button("닫기") { dismiss() }
                    .buttonStyle(.plain)
                    .font(.pd(13, .medium))
                    .foregroundStyle(Theme.dim)
                    .keyboardShortcut(.cancelAction)
                    // 연 키(⌘/)로도 닫는다
                    .background {
                        Button("") { dismiss() }.keyboardShortcut("/", modifiers: .command).hidden()
                    }
            }
            HStack(alignment: .top, spacing: 28) {
                ForEach(groups, id: \.0) { g in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(g.0).font(.pd(12, .semibold)).foregroundStyle(Theme.faint)
                            .accessibilityAddTraits(.isHeader)
                        ForEach(g.1) { item in
                            HStack(spacing: 10) {
                                Text(item.label).font(.pd(13)).foregroundStyle(Theme.dim)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 8)
                                HStack(spacing: 3) {
                                    ForEach(item.keys, id: \.self) { k in
                                        Text(k)
                                            .font(.system(size: 11, weight: .medium))
                                            .foregroundStyle(Theme.fg)
                                            .padding(.horizontal, 6).frame(minWidth: 22, minHeight: 22)
                                            .background(RoundedRectangle(cornerRadius: 5).fill(Theme.raise))
                                            .overlay(RoundedRectangle(cornerRadius: 5).stroke(Theme.line))
                                    }
                                }
                                .fixedSize()
                            }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel("\(item.label): \(spoken(item.keys))")
                        }
                    }
                    .frame(width: 236, alignment: .leading)
                }
            }
        }
        .padding(24)
        .background(Theme.panel)
        .foregroundStyle(Theme.fg)
        .preferredColorScheme(.dark)
    }

    /// 보이스오버가 기호를 읽을 수 있게
    private func spoken(_ keys: [String]) -> String {
        let names = ["⌘": "커맨드", "⌥": "옵션", "⇧": "시프트", "→": "오른쪽 화살표", "←": "왼쪽 화살표", "[": "왼쪽 대괄호", ",": "쉼표", "/": "슬래시"]
        return keys.map { names[$0] ?? $0 }.joined(separator: " ")
    }
}

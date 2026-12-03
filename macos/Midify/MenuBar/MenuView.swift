import SwiftUI

/// 메뉴바 미니 플레이어: 지금 곡 · 조작 · 큐. 창과 같은 엔진·상태를 쓴다
struct MenuView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let e = store.engine
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                Artwork(e.currentItem?.artworkUrl, size: 200).frame(width: 56, height: 56)
                VStack(alignment: .leading, spacing: 2) {
                    Text(e.currentItem?.title ?? "재생 중인 곡 없음").font(.pd(15, .semibold)).lineLimit(1)
                    Subline()
                }
                Spacer(minLength: 0)
                if let item = e.currentItem { LikeButton(itunesId: item.itunesId) }
            }
            Scrubber(snaps: false) // 가사가 옆에 없다
            Transport().frame(maxWidth: .infinity)
            if let error = e.errorText {
                Text(error).font(.pd(12)).foregroundStyle(Theme.danger).lineLimit(2)
            }
            Divider().overlay(Theme.line)
            queueList
            Divider().overlay(Theme.line)
            if case .ready(let v) = store.updater.phase {
                HStack(spacing: 8) {
                    Image(systemName: "arrow.down.circle.fill").foregroundStyle(Theme.accent)
                    Text("새 버전 v\(v) 준비됨").font(.pd(12, .medium))
                    Spacer()
                    Button("다시 시작해 업데이트") { store.updater.installNow() }.buttonStyle(.link).font(.pd(12))
                }
            }
            HStack {
                Button("창 열기") { store.showMainWindow() }
                Spacer()
                Button("종료") { NSApp.terminate(nil) }
            }
            .buttonStyle(.link)
            .font(.pd(12))
        }
        .padding(14)
        .frame(width: 340)
        .background(Theme.panel)
        .foregroundStyle(Theme.fg)
        .tint(Theme.accent)
        .preferredColorScheme(.dark)
    }

    private var queueList: some View {
        let items = store.engine.latest?.items ?? []
        let cur = store.engine.currentIndex
        return VStack(alignment: .leading, spacing: 4) {
            Text("재생 목록").font(.pd(12, .semibold)).foregroundStyle(Theme.faint)
            if store.needsLogin {
                Text("로그인이 필요해요 — 창을 열어 로그인하세요").font(.pd(12)).foregroundStyle(Theme.faint)
            } else if items.isEmpty {
                Text("큐가 비어 있어요 — 창에서 곡을 골라보세요").font(.pd(12)).foregroundStyle(Theme.faint)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(items) { item in
                        Button {
                            if item.status == "failed" { Task { await store.retryTrack(item.trackId) } } else { store.engine.jumpTo(item.index) }
                        } label: {
                            HStack(spacing: 8) {
                                Text(item.title).font(.pd(13, item.index == cur ? .semibold : .regular)).lineLimit(1)
                                    .foregroundStyle(item.index == cur ? Theme.accent : item.index < cur ? Theme.faint : Theme.fg)
                                Spacer()
                                if item.status != "ready" { StatusBadge(status: item.status) }
                            }
                            .padding(.horizontal, 6).padding(.vertical, 4)
                            .contentShape(Rectangle())
                            .hoverBackground(radius: 6)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            // 팝오버는 내용의 이상적 크기로 정해지는데, 스크롤뷰는 그게 작아서 곡이 3개쯤만 보였다 → 줄 수만큼 높이를 준다
            .frame(height: min(CGFloat(items.count) * 27, 216))
        }
    }
}

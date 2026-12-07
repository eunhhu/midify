import SwiftUI

/// 최근 재생 미리 보기 (검색 빈 화면 · 보관함): 10곡 + '모두 보기' → 재생 기록 화면 (웹 components/RecentPlays.tsx).
/// 두 곳이 같은 캐시 키를 써서 한 번 받으면 둘 다 바로 뜬다. 곡을 30초 넘게 들어 기록이 남으면 다시 받는다
struct RecentPlays: View {
    @Environment(AppStore.self) private var store
    /// 작은 제목 (검색 화면: '최근 검색'과 같은 모양)
    var small = false
    /// 누른 곡: (이 목록, 몇 번째). 검색은 그 곡만, 보관함은 이 목록을 그 곡부터
    let onPlay: ([Track], Int) -> Void
    @State private var recent = Remote<HistoryPage>(RecentPlays.cacheKey)

    static let cacheKey = "history:preview"
    static let limit = 10

    var body: some View {
        let items = recent.data?.items ?? []
        VStack(alignment: .leading, spacing: 0) {
            // 기록이 없으면 통째로 숨기므로 받기는 늘 있는 빈 칸에 단다
            Color.clear.frame(height: 0)
                .task(id: store.playsRevision) {
                    if E2E.enabled { E2E.tapRecent = { [recent, onPlay] i in if let l = recent.data?.items, l.indices.contains(i) { onPlay(l, i) } } }
                    await recent.load { try await APIClient.current.history(limit: Self.limit) }
                    if E2E.enabled { E2E.emit(["recentPlays": recent.data?.items.map(\.title) ?? []]) }
                }
            if !items.isEmpty {
                HStack(alignment: .bottom) {
                    if small {
                        Text("최근 재생").font(.pd(14, .semibold)).foregroundStyle(Theme.dim)
                    } else {
                        Text("최근 재생").font(.pd(20, .bold)).tracking(-0.3)
                    }
                    Spacer()
                    LinkButton("모두 보기", size: small ? 12 : 14) { store.go(.history) }
                        .accessibilityLabel("최근 재생 모두 보기")
                }
                .padding(.horizontal, 8).padding(.bottom, small ? 4 : 8)
                TrackList(tracks: items, meta: { t, _ in t.playedDate.map { fmtAgo($0) } }) { i in onPlay(items, i) }
                    .accessibilityIdentifier("recent-plays")
            }
        }
    }
}

/// 재생 기록에서 첫 쪽 뒤로 이어 붙인 쪽들. base(그때의 첫 쪽)가 그대로일 때만 이어 쓴다 (다른 화면에 갔다 와도 보던 자리까지 남게 캐시에 둔다)
private struct HistoryMore: Equatable {
    var base: HistoryPage?
    var items: [Track] = []
    var next: String?

    static let cacheKey = "history:more"
    init(base: HistoryPage?) {
        self.base = base
        next = base?.next
    }
}

/// 재생 기록 (보관함 › 최근 재생 › 모두 보기): 곡마다 한 줄, 마지막으로 들은 순, 날짜별로 묶어서 (웹 routes/History.tsx).
/// 50곡씩 받아 이어 붙인다: 끝에 다다르면 다음 쪽을 저절로 (더 없으면 멈춤).
/// 곡을 누르면 그 곡부터 기록 순서대로 큐에 넣는다 (예전에 듣던 흐름 그대로 다시 듣기)
struct HistoryView: View {
    @Environment(AppStore.self) private var store
    @State private var first = Remote<HistoryPage>("history:page")
    @State private var more: HistoryMore
    @State private var loadingMore = false
    @State private var moreError: Error?
    /// 이어 붙인 쪽을 버릴 때마다 하나씩: 그 전에 떠난 요청의 응답은 버린다
    @State private var epoch = 0

    private static let page = 50
    /// 큐 한 번에 넣을 수 있는 곡 수 (서버 ItunesIds maxItems) 안쪽으로
    private static let queueMax = 300

    init() {
        let base = ResponseCache.values["history:page"] as? HistoryPage
        let saved = ResponseCache.values[HistoryMore.cacheKey] as? HistoryMore
        _more = State(initialValue: saved.flatMap { $0.base == base ? $0 : nil } ?? HistoryMore(base: base))
    }

    /// 쪽 사이에 다시 들은 곡이 끼면 겹칠 수 있다 → 앞에 나온 것만
    private var items: [Track] {
        var seen = Set<Int>()
        return ((first.data?.items ?? []) + more.items).filter { seen.insert($0.itunesId).inserted }
    }

    private struct DayGroup: Identifiable {
        let label: String
        let start: Int
        var items: [Track]
        var id: Int { start }
    }

    private func groups(_ items: [Track]) -> [DayGroup] {
        let now = Date()
        var out: [DayGroup] = []
        for (i, t) in items.enumerated() {
            let label = t.playedDate.map { dayLabel($0, now: now) } ?? ""
            if out.last?.label == label { out[out.count - 1].items.append(t) } else { out.append(DayGroup(label: label, start: i, items: [t])) }
        }
        return out
    }

    /// 목록 한 줄: 날짜 제목 또는 곡 (i = 기록 순서의 몇 번째)
    private enum Row: Identifiable {
        case day(String, start: Int)
        case track(Track, Int)
        var id: String {
            switch self {
            case .day(let label, let start): "d\(start):\(label)"
            case .track(let t, _): "t\(t.itunesId)"
            }
        }
    }

    private func rows(_ items: [Track]) -> [Row] {
        groups(items).flatMap { g in [Row.day(g.label, start: g.start)] + g.items.enumerated().map { Row.track($1, g.start + $0) } }
    }

    var body: some View {
        let items = items
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle("재생 기록", sub: "30초 넘게 들은 곡이 마지막으로 들은 순서대로 남아요")
                Group {
                    if let e = first.error, first.data == nil {
                        ErrorNote(error: e) { Task { await load() } }.padding(.horizontal, 8)
                    } else if first.data == nil {
                        TrackListSkeleton()
                    } else if items.isEmpty {
                        empty
                    } else {
                        list(items)
                    }
                }
                .padding(.horizontal, 24)
            }
            .padding(.bottom, 40)
        }
        .task(id: store.playsRevision) { await load() }
        // 첫 쪽이 바뀌면(방금 들은 곡이 맨 위로) 이어 붙인 쪽은 버리고 그 뒤부터 다시
        .onChange(of: first.data) { _, d in
            guard more.base != d else { return }
            more = HistoryMore(base: d)
            moreError = nil
            loadingMore = false
            epoch += 1
        }
        .onChange(of: more) { ResponseCache.values[HistoryMore.cacheKey] = more }
        .onChange(of: items.count) { _, n in
            if E2E.enabled { E2E.emit(["history": n, "groups": groups(items).map(\.label), "hasNext": more.next != nil]) }
        }
        .onAppear {
            if E2E.enabled {
                E2E.tapHistory = { [self] i in play(self.items, i) }
                E2E.emit(["historyAppear": items.count, "hasNext": more.next != nil])
            }
        }
    }

    private func load() async {
        await first.load { try await APIClient.current.history(limit: Self.page) }
    }

    @ViewBuilder private func list(_ items: [Track]) -> some View {
        // 날짜 제목과 곡 줄을 한 줄 목록으로 펴서 하나의 ForEach에 (묶음마다 목록·Section을 두면 안 그린 부분의 높이를
        // 묶음 단위로 짐작해 실제의 몇 배가 되고, 끝으로 한 번에 가면 빈 곳에 멈춰 끝 표시가 안 그려졌다)
        LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(rows(items)) { row in
                switch row {
                case .day(let label, _):
                    Text(label).font(.pd(14, .semibold)).foregroundStyle(Theme.dim)
                        .padding(.horizontal, 8).padding(.top, 20).padding(.bottom, 4)
                        .accessibilityAddTraits(.isHeader)
                case .track(let t, let i):
                    TrackRow(track: t, meta: meta(t)) { play(items, i) }
                        // 끝에서 10곡 안쪽이 보이면 미리 다음 쪽 (웹은 끝 800px 앞에서)
                        .onAppear { if i >= items.count - 10 { Task { await loadMore() } } }
                }
            }
            // 끝 표시: 화면 가까이 오면 다음 쪽. 쪽을 받을 때마다 커서가 바뀌어 다시 걸린다 (목록이 짧아 끝이 계속 보이면 한 번 더)
            if let next = more.next, moreError == nil {
                Color.clear.frame(height: 1)
                    .task(id: next) { await loadMore() }
            }
            if loadingMore { TrackListSkeleton(rows: 3) }
            if let e = moreError {
                ErrorNote(error: e) {
                    moreError = nil // 끝 표시가 다시 생기며 받는다
                }
                .padding(.top, 12).padding(.horizontal, 8)
            }
        }
        .accessibilityIdentifier("history-list")
    }

    /// '오후 3:07 · 3번' (두 번 이상 들었을 때만 횟수)
    private func meta(_ t: Track) -> String? {
        guard let d = t.playedDate else { return nil }
        let n = t.plays ?? 0
        return fmtClock(d) + (n > 1 ? " · \(n)번" : "")
    }

    private func loadMore() async {
        guard let before = more.next, !loadingMore, moreError == nil else { return }
        let at = epoch
        loadingMore = true
        defer { if at == epoch { loadingMore = false } }
        do {
            let page = try await APIClient.current.history(limit: Self.page, before: before)
            guard at == epoch else { return }
            more.items += page.items
            more.next = page.next
        } catch {
            // 끝 표시가 화면 밖으로 나가 취소된 것: 다시 보이면 또 받는다
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            if at == epoch { moreError = error }
        }
    }

    private func play(_ items: [Track], _ i: Int) {
        guard items.indices.contains(i) else { return }
        let ids = items[i..<min(i + Self.queueMax, items.count)].map(\.itunesId)
        Task { await store.playTracks(ids, startAt: 0) }
    }

    private var empty: some View {
        VStack(spacing: 0) {
            Image(systemName: "clock").font(.system(size: 40, weight: .light)).foregroundStyle(Theme.faint)
            Text("아직 기록이 없어요").font(.pd(15, .medium)).padding(.top, 16)
            Text("곡을 30초 넘게 들으면 여기 쌓여요").font(.pd(14)).foregroundStyle(Theme.dim).padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 48)
    }
}

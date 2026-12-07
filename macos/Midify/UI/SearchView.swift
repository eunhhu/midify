import SwiftUI

/// 검색: 타이핑이 멈추면(380ms) 검색, 검색어가 바뀌면 이전 요청은 취소 (서버의 iTunes 대기열에서도 빠짐)
struct SearchView: View {
    @Environment(AppStore.self) private var store
    @State private var text: String
    @State private var term: String
    @State private var results: Remote<[Track]>
    @State private var recent: [String] = SearchView.loadRecent()
    @FocusState private var focused: Bool

    /// initial: 지난번 검색어 (다른 화면에 갔다 와도 그대로). 첫 프레임부터 그 결과를 캐시에서 그려야 보던 자리로 돌아간다
    init(initial: String) {
        let q = initial.trimmingCharacters(in: .whitespaces)
        _text = State(initialValue: initial)
        _term = State(initialValue: q)
        _results = State(initialValue: Remote<[Track]>("search:\(q)"))
    }

    private static let recentKey = "midify.recentSearches"
    private static func loadRecent() -> [String] { UserDefaults.standard.stringArray(forKey: recentKey) ?? [] }

    var body: some View {
        VStack(spacing: 0) {
            field
                .padding(.horizontal, 32).padding(.top, 56).padding(.bottom, 12)
                .background(Theme.bg.opacity(0.85))

            PageScroll {
                VStack(alignment: .leading, spacing: 0) {
                    if term.isEmpty {
                        VStack(alignment: .leading, spacing: 28) {
                            recentSearches
                            // 검색어만이 아니라 들었던 곡도: 검색 결과처럼 그 곡만 큐에 넣고, 이어지는 곡은 자동 재생(추천)이 채운다
                            RecentPlays(small: true) { items, i in Task { await store.playTracks([items[i].itunesId]) } }
                        }
                        .padding(.top, 8)
                    } else {
                        resultList
                    }
                }
                .padding(.horizontal, 24).padding(.bottom, 32)
            }
        }
        .onAppear {
            if text.isEmpty { focused = true }
        }
        // 타이핑이 멈추면 검색어 확정
        .task(id: text) {
            guard text.trimmingCharacters(in: .whitespaces) != term else { return }
            try? await Task.sleep(for: .milliseconds(380))
            guard !Task.isCancelled else { return }
            term = text.trimmingCharacters(in: .whitespaces)
        }
        // 검색어가 바뀌면 새로 (이전 요청은 Task 취소로 끊긴다). 'YouTube 소스 사용'을 바꿔도 결과가 달라지니 다시
        .task(id: "\(term)|\(store.youtubeSource)") {
            store.searchText = term
            guard !term.isEmpty else { return }
            let q = term
            await results.load("search:\(q)") { try await APIClient.current.search(q) }
        }
    }

    private var busy: Bool { results.loading && !term.isEmpty }

    private var field: some View {
        HStack(spacing: 12) {
            if busy {
                ProgressView().controlSize(.small).tint(Theme.accent).frame(width: 20)
            } else {
                Image(systemName: "magnifyingglass").font(.system(size: 17)).foregroundStyle(Theme.dim).frame(width: 20)
            }
            TextField("", text: $text, prompt: Text("노래, 아티스트, 앨범").foregroundStyle(Theme.faint))
                .textFieldStyle(.plain)
                .font(.pd(16))
                .focused($focused)
                .onSubmit {
                    term = text.trimmingCharacters(in: .whitespaces)
                    if !term.isEmpty { remember(term) }
                }
                // Esc로 입력칸에서 빠져나오면 스페이스가 다시 재생/일시정지가 된다
                .onExitCommand { focused = false }
                .accessibilityIdentifier("search-input")
            if !text.isEmpty {
                IconButton(systemName: "xmark", size: 28, icon: 12, help: "지우기") {
                    text = ""
                    term = ""
                    focused = true
                }
            }
        }
        .padding(.horizontal, 16)
        .frame(height: 48)
        .background(Capsule().fill(Color.white.opacity(focused ? 0.11 : 0.08)))
        .overlay(Capsule().stroke(Theme.accent.opacity(focused ? 0.6 : 0), lineWidth: 2))
        .onTapGesture { focused = true }
    }

    @ViewBuilder private var recentSearches: some View {
        if !recent.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("최근 검색").font(.pd(14, .semibold)).foregroundStyle(Theme.dim)
                    Spacer()
                    LinkButton("모두 지우기") {
                        recent = []
                        UserDefaults.standard.removeObject(forKey: Self.recentKey)
                    }
                }
                FlowLayout(spacing: 8) {
                    ForEach(recent, id: \.self) { r in
                        ChipButton(label: r, selected: false) {
                            text = r
                            term = r
                        }
                    }
                }
            }
            .padding(.horizontal, 8)
        }
    }

    @ViewBuilder private var resultList: some View {
        let tracks = results.data ?? []
        if let e = results.error, results.data == nil || results.placeholder {
            ErrorNote(error: (e as? APIError)?.status == 429 ? APIError(status: 429, message: "지금 검색이 몰려 있어요. 잠시 후 다시 시도해 주세요") : e)
                .padding(.horizontal, -24).padding(.top, 8)
        } else if results.data == nil {
            TrackListSkeleton()
        } else if tracks.isEmpty && !busy {
            EmptyNote(text: "'\(term)'에 맞는 곡이 없어요")
        } else {
            TrackList(tracks: tracks) { i in
                remember(term)
                // 검색에서 고른 곡은 그 곡만 큐에 넣고, 이어지는 곡은 자동 재생(추천)이 채운다
                Task { await store.playTracks([tracks[i].itunesId]) }
            }
            .opacity(results.placeholder ? 0.6 : 1)
            .accessibilityIdentifier("search-results")
        }
    }

    private func remember(_ q: String) {
        recent = Array(([q] + recent.filter { $0 != q }).prefix(8))
        UserDefaults.standard.set(recent, forKey: Self.recentKey)
    }
}

/// 줄바꿈되는 가로 배치 (최근 검색 칩)
struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxW = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowH: CGFloat = 0, width: CGFloat = 0
        for s in subviews {
            let sz = s.sizeThatFits(.unspecified)
            if x > 0 && x + sz.width > maxW {
                y += rowH + spacing
                x = 0
                rowH = 0
            }
            x += sz.width + spacing
            rowH = max(rowH, sz.height)
            width = max(width, x - spacing)
        }
        return CGSize(width: width, height: y + rowH)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowH: CGFloat = 0
        for s in subviews {
            let sz = s.sizeThatFits(.unspecified)
            if x > bounds.minX && x + sz.width > bounds.maxX {
                y += rowH + spacing
                x = bounds.minX
                rowH = 0
            }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(sz))
            x += sz.width + spacing
            rowH = max(rowH, sz.height)
        }
    }
}

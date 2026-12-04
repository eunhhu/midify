import SwiftUI

/// 국가별 인기 차트 (Apple Music). 우리끼리의 재생 기록은 사생활이라 집계해서 보여주지 않는다
struct TrendingView: View {
    @Environment(AppStore.self) private var store
    @State private var chart = Remote<Chart>("chart:")

    private var countryCode: String { store.chartCountry ?? store.me?.settings.chartCountry ?? "kr" }

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle("트렌딩", sub: "Apple Music 국가별 많이 재생된 곡")

                Chips(options: COUNTRIES.map { ($0.code, "\($0.flag) \($0.name)") }, value: countryCode) { store.chartCountry = $0 }
                    .padding(.horizontal, 32)

                chartList
                    .padding(.horizontal, 24).padding(.top, 16)
            }
            .padding(.bottom, 40)
        }
        .task(id: "\(countryCode):\(store.revision)") {
            let c = countryCode
            await chart.load("chart:\(c)") { try await APIClient.current.chart(c) }
        }
    }

    @ViewBuilder private var chartList: some View {
        if let e = chart.error, chart.data == nil {
            ErrorNote(error: e).padding(.horizontal, -24)
        } else if let d = chart.data {
            if d.entries.isEmpty {
                EmptyNote(text: "차트를 불러오지 못했어요. 잠시 후 다시 열어주세요")
            } else {
                TrackList(tracks: d.entries, ranked: true, meta: { t, _ in t.genre }) { i in
                    Task { await store.playTracks(d.entries.map(\.itunesId), startAt: i) }
                }
                .opacity(chart.placeholder ? 0.6 : 1)
            }
        } else {
            TrackListSkeleton()
        }
    }
}

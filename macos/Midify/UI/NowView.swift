import SwiftUI

/// 크게 보기: 흐린 아트 배경 + 아트·조작(왼쪽) + 큰 가사(오른쪽)
struct NowView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let item = store.engine.currentItem
        ZStack {
            Theme.bg
            if let item {
                Artwork(item.artworkUrl, size: 600, radius: 0)
                    .scaleEffect(1.25)
                    .blur(radius: 60)
                    .saturation(1.5)
                    .opacity(0.45)
            }
            LinearGradient(stops: [.init(color: .black.opacity(0.3), location: 0), .init(color: .black.opacity(0.5), location: 0.5), .init(color: .black.opacity(0.85), location: 1)],
                           startPoint: .top, endPoint: .bottom)

            VStack(spacing: 0) {
                HStack {
                    IconButton(systemName: "chevron.down", size: 40, icon: 20, tint: Theme.fg.opacity(0.8), help: "닫기") { store.showNow = false }
                    Spacer()
                    Text("지금 재생 중").font(.pd(12, .semibold)).tracking(0.3).foregroundStyle(Theme.fg.opacity(0.7))
                    Spacer()
                    if let item {
                        Menu { TrackMenuItems(track: item.track) } label: {
                            Image(systemName: "ellipsis").font(.system(size: 18, weight: .semibold)).foregroundStyle(Theme.fg.opacity(0.8)).frame(width: 40, height: 40)
                        }
                        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                        .help("더 보기")
                        .accessibilityLabel("더 보기")
                    } else {
                        Color.clear.frame(width: 40, height: 40)
                    }
                }
                .padding(.horizontal, 32).padding(.top, 52).padding(.bottom, 12) // 52: 창 맨 위 도구 막대(신호등·뒤로) 아래

                if let item {
                    HStack(alignment: .center, spacing: 56) {
                        VStack(alignment: .leading, spacing: 24) {
                            Artwork(item.artworkUrl, size: 1000, radius: 16)
                                .aspectRatio(1, contentMode: .fit)
                                .frame(maxWidth: 460)
                                .shadow(color: .black.opacity(0.6), radius: 30, y: 16)
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.title).font(.pd(24, .bold)).tracking(-0.3).lineLimit(1).accessibilityIdentifier("now-title")
                                    Subline(size: 16, linked: true)
                                }
                                Spacer(minLength: 0)
                                LikeButton(itunesId: item.itunesId, size: 40, icon: 22)
                            }
                            Scrubber(big: true)
                            Transport(big: true).frame(maxWidth: .infinity)
                            if let err = store.engine.errorText {
                                Text(err).font(.pd(13)).foregroundStyle(Theme.danger).frame(maxWidth: .infinity)
                            }
                        }
                        .frame(maxWidth: 460)

                        LyricsView(big: true)
                            .frame(maxHeight: .infinity)
                            .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.15), .init(color: .black, location: 0.85), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
                    }
                    .padding(.horizontal, 48).padding(.bottom, 32)
                    .frame(maxWidth: 1180)
                } else {
                    Spacer()
                    Text("재생 중인 곡이 없어요").foregroundStyle(Theme.dim)
                    Spacer()
                }
            }
        }
        .clipped()
        .contentShape(Rectangle())
        .onExitCommand { store.showNow = false }
        .accessibilityIdentifier("now-page")
    }
}

import SwiftUI

/// YouTube에서 가져온 곡 표시 (설정 'YouTube 소스 사용'으로 검색에 섞여 나온 곡, 웹 SourceBadge.tsx).
/// iTunes 곡과 똑같이 큐·좋아요·플레이리스트에 쓰지만, 이름·아트가 영상 제목·썸네일에서 왔고 아티스트·앨범 화면이 없다
struct YoutubeBadge: View {
    var body: some View {
        Text("YouTube")
            .font(.pd(10, .semibold))
            .foregroundStyle(Theme.dim)
            .padding(.horizontal, 4).padding(.vertical, 1.5)
            .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(.white.opacity(0.2), lineWidth: 1))
            .fixedSize()
            .help("YouTube에서 가져온 곡 (이름은 영상 제목에서)")
            .accessibilityLabel("YouTube에서 가져온 곡")
    }
}

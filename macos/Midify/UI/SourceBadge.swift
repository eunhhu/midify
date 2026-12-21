import SwiftUI

/// 곡 출처 표시 (웹 SourceBadge.tsx): YouTube에서 가져온 곡 · 회원이 직접 올린 곡.
/// iTunes 곡과 똑같이 큐·좋아요·플레이리스트에 쓰지만, 아티스트·앨범 화면이 없다
struct SourceBadge: View {
    /// 보이는 글자 (이미 옮긴 말)
    let text: String
    let help: LocalizedStringKey
    /// 보이스오버가 읽는 말
    let label: LocalizedStringKey
    var body: some View {
        Text(text)
            .font(.pd(10, .semibold))
            .foregroundStyle(Theme.dim)
            .padding(.horizontal, 4).padding(.vertical, 1.5)
            .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(.white.opacity(0.2), lineWidth: 1))
            .fixedSize()
            .help(help)
            .accessibilityLabel(label)
    }

    /// 이 곡에 붙일 뱃지 (iTunes 곡이면 없음)
    @ViewBuilder static func of(youtube: Bool, upload: Bool) -> some View {
        if upload { UploadBadge() } else if youtube { YoutubeBadge() }
    }
}

/// YouTube에서 가져온 곡 (설정 'YouTube 소스 사용'으로 검색에 섞여 나온 곡). 이름·아트가 영상 제목·썸네일에서 왔다
struct YoutubeBadge: View {
    var body: some View {
        SourceBadge(text: "YouTube", help: "YouTube에서 가져온 곡 (이름은 영상 제목에서)", label: "YouTube에서 가져온 곡")
    }
}

/// 회원이 직접 올린 곡 (보관함 › 올린 곡)
struct UploadBadge: View {
    var body: some View {
        // '올린 곡'은 보관함 제목(영어 My uploads)과 같은 한국어라 뱃지는 따로 짧게 옮긴다 (영어 Upload)
        SourceBadge(text: String(localized: "badge.upload", defaultValue: "올린 곡"), help: "회원이 직접 올린 곡", label: "회원이 직접 올린 곡")
    }
}

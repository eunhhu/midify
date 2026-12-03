import AppKit
import SwiftUI

/// 웹(apps/web/src/styles.css @theme)과 같은 색·글꼴
enum Theme {
    static let bg = Color(hex: 0x0A0A0C)
    static let panel = Color(hex: 0x121216)
    static let raise = Color(hex: 0x1A1A20)
    static let line = Color(hex: 0x25252D)
    static let fg = Color(hex: 0xF4F4F6)
    static let dim = Color(hex: 0xA1A1AC)
    static let faint = Color(hex: 0x686874)
    static let accent = Color(hex: 0xA78BFA)
    static let accentStrong = Color(hex: 0x8B5CF6)
    static let danger = Color(hex: 0xF87171)

    /// 좋아요 타일 그라데이션 (violet-500 → sky-400)
    static let likedGradient = LinearGradient(colors: [Color(hex: 0x8B5CF6), Color(hex: 0x38BDF8)], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let likedGradientWide = LinearGradient(colors: [Color(hex: 0x8B5CF6), Color(hex: 0x6366F1), Color(hex: 0x38BDF8)], startPoint: .topLeading, endPoint: .bottomTrailing)

    static let hover = Color.white.opacity(0.05)
    static let chip = Color.white.opacity(0.07)
    static let chipHover = Color.white.opacity(0.12)
}

/// 브랜드 (아이콘 · 워드마크 · 첫 화면). 웹 routes/landing.css · scripts/make-icons.ts와 같은 색
enum Brand {
    static let ink = Color(hex: 0x09090B)
    static let cream = Color(hex: 0xF3EFE6)
    static let lime = Color(hex: 0xD7FF3A)
    static let violet = Color(hex: 0x5B3BFF)
    static let ember = Color(hex: 0xFF4F1F)
    static let amber = Color(hex: 0xFFB547)
}

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255, opacity: opacity)
    }
}

extension Font {
    /// Pretendard (앱에 들어 있으면) — 없으면 시스템 글꼴
    static func pd(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        guard PretendardAvailable.value else { return .system(size: size, weight: weight) }
        let name: String
        switch weight {
        case .bold, .heavy, .black: name = "Pretendard-Bold"
        case .semibold: name = "Pretendard-SemiBold"
        case .medium: name = "Pretendard-Medium"
        default: name = "Pretendard-Regular"
        }
        return .custom(name, fixedSize: size)
    }
}

extension Font {
    /// Instrument Serif (워드마크·제목). 앱에 없으면 시스템 세리프
    static func serif(_ size: CGFloat, italic: Bool = false) -> Font {
        if italic, SerifAvailable.italic { return .custom("InstrumentSerif-Italic", fixedSize: size) }
        if !italic, SerifAvailable.regular { return .custom("InstrumentSerif-Regular", fixedSize: size) }
        let f = Font.system(size: size, design: .serif)
        return italic ? f.italic() : f
    }

    /// 첫 화면의 작은 대문자 꼬리표 (웹 .mono)
    static func label(_ size: CGFloat = 10.5) -> Font { .system(size: size, design: .monospaced) }
}

private enum SerifAvailable {
    static let italic = NSFont(name: "InstrumentSerif-Italic", size: 12) != nil
    static let regular = NSFont(name: "InstrumentSerif-Regular", size: 12) != nil
}

private enum PretendardAvailable {
    static let value = NSFont(name: "Pretendard-Regular", size: 12) != nil
}

/// 웹의 hover:bg-white/[0.05] 같은 은은한 호버 배경
struct HoverBackground: ViewModifier {
    var radius: CGFloat = 8
    var color: Color = Theme.hover
    var active: Bool = false
    @State private var hovering = false
    func body(content: Content) -> some View {
        content
            .background(RoundedRectangle(cornerRadius: radius).fill(active ? Color.white.opacity(0.06) : hovering ? color : .clear))
            .onHover { hovering = $0 }
    }
}

extension View {
    func hoverBackground(radius: CGFloat = 8, active: Bool = false) -> some View {
        modifier(HoverBackground(radius: radius, active: active))
    }
}

/// 눌렀을 때 살짝 줄어드는 버튼 (웹 active:scale-90 / hover:scale-105)
struct PressStyle: ButtonStyle {
    var pressed: CGFloat = 0.92
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? pressed : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
            .contentShape(Rectangle())
    }
}

func fmtTime(_ s: Double) -> String {
    guard s.isFinite, s >= 0 else { return "0:00" }
    return String(format: "%d:%02d", Int(s) / 60, Int(s) % 60)
}

func fmtMs(_ ms: Int?) -> String { ms.map { fmtTime(Double($0) / 1000) } ?? "" }

func fmtTotal(_ sec: Double) -> String {
    let m = Int((sec / 60).rounded())
    return m >= 60 ? "\(m / 60)시간 \(m % 60)분" : "\(m)분"
}

func greeting(_ d: Date = Date()) -> String {
    let h = Calendar.current.component(.hour, from: d)
    if h < 5 { return "늦은 밤이에요" }
    if h < 11 { return "좋은 아침이에요" }
    if h < 17 { return "좋은 오후예요" }
    if h < 22 { return "좋은 저녁이에요" }
    return "편안한 밤 되세요"
}

let COUNTRIES: [(code: String, name: String, flag: String)] = [
    ("kr", "한국", "🇰🇷"), ("us", "미국", "🇺🇸"), ("jp", "일본", "🇯🇵"), ("gb", "영국", "🇬🇧"),
    ("tw", "대만", "🇹🇼"), ("de", "독일", "🇩🇪"), ("fr", "프랑스", "🇫🇷"), ("br", "브라질", "🇧🇷"),
    ("in", "인도", "🇮🇳"), ("au", "호주", "🇦🇺"), ("ca", "캐나다", "🇨🇦"), ("mx", "멕시코", "🇲🇽"),
]

func country(_ code: String) -> (name: String, flag: String) {
    COUNTRIES.first { $0.code == code }.map { ($0.name, $0.flag) } ?? (code, "")
}


let STATUS_LABEL: [String: String] = [
    "pending": "대기 중", "matching": "음원 찾는 중", "downloading": "받는 중", "processing": "변환 중", "failed": "못 가져옴",
]

let REASON: [String: String] = ["flow": "자주 이어 들음", "artist": "같은 아티스트", "chart": "인기"]

/// 움직임 곡선 (웹 lib/motion.ts의 EASE와 같은 값): 나타날 때 · 자리를 옮길 때 · 사라질 때
enum Motion {
    static func enter(_ duration: Double = 0.2) -> Animation { .timingCurve(0, 0, 0, 1, duration: duration) }
    static func move(_ duration: Double = 0.2) -> Animation { .timingCurve(0.65, 0, 0.35, 1, duration: duration) }
    static func exit(_ duration: Double = 0.14) -> Animation { .timingCurve(0.55, 0, 0.9, 0.45, duration: duration) }
}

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

/// 바이트 → "12MB" · "1.2GB" (오프라인 저장 공간)
func fmtBytes(_ n: Int) -> String {
    let mb = Double(n) / 1_000_000
    return mb >= 1000 ? String(format: "%.1fGB", mb / 1000) : "\(Int(mb.rounded()))MB"
}

func fmtTotal(_ sec: Double) -> String {
    let m = Int((sec / 60).rounded())
    return m >= 60 ? "\(m / 60)시간 \(m % 60)분" : "\(m)분"
}

// 재생 기록의 날짜 글자 (웹 lib/format.ts의 fmtAgo · dayLabel · fmtClock과 같은 규칙). 시간대는 이 기기 기준.
// 시스템 언어·24시간제 설정과 상관없이 같은 글자가 나오게 손으로 만든다

private let WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"]

/// 그 날 0시까지 며칠 (오늘 0, 어제 1)
private func daysAgo(_ d: Date, _ now: Date) -> Int {
    let cal = Calendar.current
    return cal.dateComponents([.day], from: cal.startOfDay(for: d), to: cal.startOfDay(for: now)).day ?? 0
}

private func monthDay(_ d: Date, _ now: Date) -> (sameYear: Bool, text: String) {
    let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
    let md = "\(c.month ?? 0)월 \(c.day ?? 0)일"
    return Calendar.current.component(.year, from: now) == c.year ? (true, md) : (false, "\(c.year ?? 0)년 \(md)")
}

/// 들은 때 짧게: '방금' · '12분 전' · '3시간 전' · '어제' · '4일 전' · '11월 3일' · '2025년 11월 3일'
func fmtAgo(_ d: Date, now: Date = Date()) -> String {
    let min = Int((now.timeIntervalSince(d) / 60).rounded(.down))
    if min < 1 { return "방금" }
    if min < 60 { return "\(min)분 전" }
    let days = daysAgo(d, now)
    if days == 0 { return "\(min / 60)시간 전" }
    if days == 1 { return "어제" }
    if days < 7 { return "\(days)일 전" }
    return monthDay(d, now).text
}

/// 재생 기록의 날짜 묶음 제목: '오늘' · '어제' · '수요일'(이번 주) · '11월 3일 (월)' · '2025년 11월 3일'
func dayLabel(_ d: Date, now: Date = Date()) -> String {
    let days = daysAgo(d, now)
    if days == 0 { return "오늘" }
    if days == 1 { return "어제" }
    let weekday = WEEKDAY[(Calendar.current.component(.weekday, from: d) - 1) % 7]
    if days < 7 { return "\(weekday)요일" }
    let md = monthDay(d, now)
    return md.sameYear ? "\(md.text) (\(weekday))" : md.text
}

/// '오후 3:07'
func fmtClock(_ d: Date) -> String {
    let c = Calendar.current.dateComponents([.hour, .minute], from: d)
    let h = c.hour ?? 0
    return "\(h < 12 ? "오전" : "오후") \(h % 12 == 0 ? 12 : h % 12):\(String(format: "%02d", c.minute ?? 0))"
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

let REASON: [String: String] = ["flow": "자주 이어 들음", "similar": "비슷한 분위기", "artist": "같은 아티스트", "chart": "인기"]

/// 움직임 곡선 (웹 lib/motion.ts의 EASE와 같은 값): 나타날 때 · 자리를 옮길 때 · 사라질 때
enum Motion {
    static func enter(_ duration: Double = 0.2) -> Animation { .timingCurve(0, 0, 0, 1, duration: duration) }
    static func move(_ duration: Double = 0.2) -> Animation { .timingCurve(0.65, 0, 0.35, 1, duration: duration) }
    static func exit(_ duration: Double = 0.14) -> Animation { .timingCurve(0.55, 0, 0.9, 0.45, duration: duration) }
}

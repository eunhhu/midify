import AppKit

/// 메뉴바 아이콘: 앱 아이콘의 이탤릭 'm'을 단색 템플릿으로. 재생 중이면 마침표(라임 점 자리)가 붙어 "m."이 된다.
/// 그림은 apps/web/scripts/make-icons.ts가 에셋 카탈로그(MenuBarMark, MenuBarMarkPlaying)로 굽는다.
@MainActor
enum MenuBarMark {
    private static var cache: [Bool: NSImage] = [:]

    static func image(playing: Bool) -> NSImage {
        if let img = cache[playing] { return img }
        let img = (NSImage(named: playing ? "MenuBarMarkPlaying" : "MenuBarMark")?.copy() as? NSImage) ?? NSImage()
        // 메뉴바 높이에 맞춰 16pt (에셋은 1x·2x·3x)
        if img.size.height > 0 {
            let k = 16 / img.size.height
            img.size = NSSize(width: img.size.width * k, height: 16)
        }
        img.isTemplate = true
        img.accessibilityDescription = playing ? "midify 재생 중" : "midify"
        cache[playing] = img
        return img
    }
}

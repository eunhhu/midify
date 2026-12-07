import AppKit

/// 창을 닫아도 음악은 계속 (메뉴바 · 노치에서 조작, 다시 열기).
/// 창이 없을 땐 Dock에서도 빠져 메뉴바·노치에만 산다. 끄는 건 메뉴바 팝오버의 '종료', 또는 창이 열려 있을 때 ⌘Q
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    static var store: AppStore?
    private(set) static var statusItem: StatusItemController?
    private(set) static var island: IslandController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let store = Self.store else { return }
        Self.statusItem = StatusItemController(store: store)
        Self.island = IslandController(store: store)
        store.updater.start()
        Self.installTextFieldManners()

        let nc = NotificationCenter.default
        nc.addObserver(forName: NSWindow.willCloseNotification, object: nil, queue: .main) { note in
            let id = Self.windowID(note)
            MainActor.assumeIsolated {
                guard Self.isMainWindow(id) else { return }
                // 닫히는 중인 창이 아직 보이는 것으로 잡히므로 다음 차례에
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        if !Self.mainWindowVisible { NSApp.setActivationPolicy(.accessory) }
                    }
                }
            }
        }
        // Dock 아이콘 클릭 등 어디로든 창이 다시 뜨면 Dock·메뉴 막대도 다시
        nc.addObserver(forName: NSWindow.didBecomeKeyNotification, object: nil, queue: .main) { note in
            let id = Self.windowID(note)
            MainActor.assumeIsolated {
                guard Self.isMainWindow(id) else { return }
                if NSApp.activationPolicy() != .regular { NSApp.setActivationPolicy(.regular) }
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    /// 받아 둔 새 버전이 있으면 끄면서 바꿔 끼운다 (다음에 켜면 새 버전)
    func applicationWillTerminate(_ notification: Notification) {
        Self.store?.engine.saveSessionNow() // 오프라인으로 켤 때 이어 들을 자리
        Self.store?.updater.installOnQuit()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { Self.store?.showMainWindow() }
        return true
    }

    /// ⌘Q는 창이 열려 있을 때만 끈다 (창 없이 메뉴바 팝오버를 보다가 눌러 음악이 꺼지지 않게).
    /// 메뉴바의 '종료' 버튼, 로그아웃·재시동은 그대로 끈다
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if let e = NSApp.currentEvent, e.type == .keyDown, e.modifierFlags.intersection(.deviceIndependentFlagsMask).subtracting(.capsLock) == .command, e.keyCode == 12 /* Q */, !Self.mainWindowVisible {
            return .terminateCancel
        }
        return .terminateNow
    }

    // MARK: - 입력칸 예절

    /// 글자를 입력하는 중엔 앱 단축키보다 입력칸이 먼저, 입력칸 밖을 누르면 입력칸에서 빠진다.
    /// - 화살표·Home/End·Page·스페이스는 입력칸으로 바로 보낸다: ⌘← 는 줄 맨 앞으로 (이전 곡 X), 스페이스는 띄어쓰기 (재생 X)
    /// - 그 밖의 재생·이동 메뉴 단축키(⌘S ⌘R ⌘L ⌘1 …)는 입력 중엔 먹지 않는다. 편집(⌘A C V X Z)·창·설정·도움말은 그대로
    /// - AppKit은 빈 곳·버튼을 눌러도 입력칸 포커스를 그대로 둬서 Esc로만 빠져나올 수 있었다
    private static func installTextFieldManners() {
        NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown]) { e in
            // 모니터는 메인 스레드에서 불린다. NSEvent는 Sendable이 아니라 넘기는 것만 표시하고, 돌려받는 건 통과 여부
            nonisolated(unsafe) let ev = e
            let pass = MainActor.assumeIsolated { textFieldManners(ev) }
            return pass ? e : nil
        }
    }

    /// 지금 글자를 입력받고 있는 칸 (SwiftUI TextField의 필드 편집기도 NSTextView)
    private static func editingText(in w: NSWindow?) -> NSTextView? {
        guard let tv = w?.firstResponder as? NSTextView, tv.isEditable else { return nil }
        return tv
    }

    /// ← → ↓ ↑ · Home End PageUp PageDown · Space
    private static let textKeys: Set<UInt16> = [123, 124, 125, 126, 115, 119, 116, 121, 49]

    /// 이 이벤트를 원래대로 흘려보낼지 (false = 여기서 끝)
    private static func textFieldManners(_ e: NSEvent) -> Bool {
        guard let w = e.window, let tv = editingText(in: w) else { return true }
        let mods = e.modifierFlags.intersection([.command, .option, .control, .shift])
        switch e.type {
        case .keyDown:
            if textKeys.contains(e.keyCode) && !mods.contains(.control) {
                tv.keyDown(with: e)
                return false
            }
            if mods.contains(.command) && isPlayerShortcut(e, mods: mods) { return false }
            return true
        case .leftMouseDown:
            // 필드 편집기는 그 입력칸(NSTextField) 안에 떠 있다: 그 칸 안을 누른 건 커서 옮기기
            let field: NSView = (tv.isFieldEditor ? tv.delegate as? NSView : nil) ?? tv
            if field.bounds.contains(field.convert(e.locationInWindow, from: nil)) { return true }
            // 다른 입력칸을 누른 거면 그쪽이 포커스를 가져간다
            if let hit = w.contentView?.hitTest(e.locationInWindow), hit is NSTextView || hit is NSTextField || hit.superview is NSTextField {
                return true
            }
            w.makeFirstResponder(nil)
            return true
        default:
            return true
        }
    }

    /// 앱의 '재생' · '이동' 메뉴에 걸린 단축키인지 (메뉴에서 바로 읽어 단축키를 바꿔도 따라간다)
    private static func isPlayerShortcut(_ e: NSEvent, mods: NSEvent.ModifierFlags) -> Bool {
        guard let key = e.charactersIgnoringModifiers?.lowercased(), !key.isEmpty else { return false }
        for title in ["재생", "이동"] {
            guard let menu = NSApp.mainMenu?.item(withTitle: title)?.submenu else { continue }
            for item in menu.items where !item.keyEquivalent.isEmpty {
                let itemMods = item.keyEquivalentModifierMask.intersection([.command, .option, .control, .shift])
                if item.keyEquivalent.lowercased() == key && itemMods == mods { return true }
            }
        }
        return false
    }

    /// 알림이 가리키는 창 (알림 자체는 메인 액터로 넘길 수 없어 식별자만 꺼낸다)
    private nonisolated static func windowID(_ note: Notification) -> ObjectIdentifier? {
        (note.object as? NSWindow).map(ObjectIdentifier.init)
    }

    private static func isMainWindow(_ id: ObjectIdentifier?) -> Bool {
        guard let id, let w = NSApp.windows.first(where: { ObjectIdentifier($0) == id }) else { return false }
        return isMainWindow(w)
    }

    /// SwiftUI Window(id: "main")의 창 (메뉴바 팝오버·노치 패널은 빼고)
    static func isMainWindow(_ w: NSWindow) -> Bool {
        !(w is NSPanel) && (w.identifier?.rawValue.hasPrefix("main") ?? false)
    }

    static var mainWindowVisible: Bool {
        NSApp.windows.contains { isMainWindow($0) && ($0.isVisible || $0.isMiniaturized) }
    }
}

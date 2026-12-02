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

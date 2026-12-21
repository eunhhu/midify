import AppKit
import Foundation
import MediaPlayer

/// 자동 점검용 훅. 평소엔 아무것도 안 한다. (MIDIFY_E2E=1 일 때만, 소리 없이)
///
///   MIDIFY_E2E=1             → 1초마다 상태 한 줄(JSON)을 stdout으로
///   MIDIFY_E2E_SHOTS=<dir>   → shot:이름 단계가 창을 PNG로 저장할 곳
///   MIDIFY_E2E_SCRIPT="..."  → 쉼표로 이은 동작을 차례로 실행
///     재생: play · pause · next · prev · jump:큐인덱스 · seekend:남길초 · wait:초 · waitplay:초(재생될 때까지)
///           shuffle:on|off · repeat:off|all|one · autoplay:on|off · youtube:on|off(YouTube 소스 사용) · waitnext:초(지금 곡이 바뀔 때까지)
///     화면: nav:home|search|trending|library|liked|settings|queue|now|uploads|history|playlist:ID|shared:토큰 · panel:queue|lyrics|none · shot:이름 · sidebarx:표시(사이드바 목록·창 내용이 가로로 밀린 정도) · winw:너비(메인 창 너비)
///           needlogin(로그인 화면으로: 서버에 로그아웃하지 않는다) · loginmode:qr|password(로그인 카드를 QR·아이디로)
///           upload:파일경로(나만 보기로 올리기, 열기 창 없이) · waituploads:초(올린 곡이 모두 준비될 때까지)
///     동작: search:검색어 · playresult:N(검색 결과 N번째) · playall:N(검색 결과 전체를 큐로, N번째부터) · playids:iTunesID;iTunesID… · like · mkpl:이름(지금 곡으로) · addpl:이름 · playpl:이름 · next+:N(검색 결과 N번째를 다음에)
///           sound:normalize|gapless=on|off · sound:crossfade=초 · sound:eq=프리셋 · tapgain:초(지금 덱 탭이 바꾼 소리 크기 dB)
///           qmove:from;to(큐 인덱스) · rmq:N(큐에서 빼기) · clearq · undo(편집 › 실행 취소) · undotoast(알림의 되돌리기) · volume:0~1 · mute
///           artistof:N · albumof:N(지금 큐 N번째 곡의 아티스트·앨범 화면) · plmove:이름;from;to · rmpl:이름;N
///           artist:ID · album:ID(그 화면으로) · back · scroll:Y(본문 세로) · shelf:이름;X(선반 가로. 이름 = recent|recommended) · expand(아티스트 '모두 보기')
///           closewin · openwin(메인 창 닫기·다시 열기)
///           user:아이디 · login:아이디(비밀번호는 MIDIFY_E2E_PASSWORD — 로그에 안 남게) · logout · quit
///           rename:아이디;새아이디(계정 관리 화면에서 그 줄의 아이디 변경을 열고 저장)
///           recent:N(보이는 '최근 재생' N번째 곡 누르기) · hist:N(재생 기록 화면 N번째 곡 누르기) · nav:history
///           click:X;Y(메인 창 왼쪽 위에서 pt 자리를 이 앱 안에서만 클릭)
///     오프라인 듣기: save:likes|pl:이름|track(지금 곡) · unsave:likes|pl:이름|track · waitsaved:초(받을 곡이 없을 때까지)
///           waitoffline:초 · waitonline:초 · waitoutbox:초(밀린 재생 기록을 다 보낼 때까지) · playsaved:N(저장한 곡 N번째부터)
///           playliked:N(좋아요 목록 N번째부터) · offclear(저장한 곡 모두 지우기, 묻지 않고)
///           저장 폴더는 MIDIFY_E2E_OFFLINE_DIR (없으면 임시 폴더): 설치본의 저장곡과 따로
@MainActor
enum E2E {
    private static var env: [String: String] { ProcessInfo.processInfo.environment }
    static var enabled: Bool { env["MIDIFY_E2E"] == "1" }

    static func start(_ store: AppStore) {
        guard enabled else { return }
        Task { @MainActor [weak store] in
            while let store {
                log(store)
                try? await Task.sleep(for: .seconds(1))
            }
        }
        watchItem(store)
        let steps = (env["MIDIFY_E2E_SCRIPT"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        Task { @MainActor [weak store] in
            try? await Task.sleep(for: .seconds(2)) // 첫 큐·내 정보를 받을 시간
            for step in steps {
                guard let store else { return }
                emit(["step": step])
                await run(step, store)
            }
        }
    }

    /// 1초 샘플 사이에 잠깐 다른 곡으로 튀는 것까지 잡도록, 지금 곡이 바뀔 때마다 한 줄
    private static func watchItem(_ store: AppStore) {
        let title = withObservationTracking { store.engine.currentItem?.title } onChange: {
            Task { @MainActor in watchItem(store) }
        }
        emit(["itemChange": title ?? "-"])
    }

    private static var lastSearch: [Track] = []

    /// 지금 화면이 맡겨 두는 손잡이 (PageScroll·Shelf·ArtistView). 보이는 화면 것만 남는다
    static var scrollPage: ((CGFloat) -> Void)?
    static var scrollShelf: [String: (CGFloat) -> Void] = [:]
    static var expand: (() -> Void)?
    /// 계정 관리 화면이 맡겨 두는 아이디 변경 (rename:아이디;새아이디)
    static var renameUser: ((String, String) async -> Void)?
    /// 최근 재생(검색·보관함) · 재생 기록 화면이 맡겨 두는 'N번째 곡 누르기'
    static var tapRecent: ((Int) -> Void)?
    static var tapHistory: ((Int) -> Void)?
    /// 로그인 화면이 맡겨 두는 'QR / 아이디·비밀번호로 바꾸기' (true = QR)
    static var loginMode: ((Bool) -> Void)?
    /// 실제로 보이는 위치 (기억한 값이 아니라): 되살리기가 정말 옮겼는지 본다
    static var liveY: CGFloat = 0
    static var liveShelves: [String: CGFloat] = [:]

    private static func run(_ step: String, _ s: AppStore) async {
        let parts = step.split(separator: ":", maxSplits: 1).map(String.init)
        let name = parts.first ?? ""
        let arg = parts.count > 1 ? parts[1] : ""
        let num = Double(arg) ?? 0
        let e = s.engine
        // 화면을 옮기면 다음 화면의 값만 보이게 (떠난 화면의 값이 남아 있으면 되살리기가 안 돼도 된 것처럼 보인다)
        if ["artist", "album", "back", "nav", "search"].contains(name) {
            liveY = 0
            liveShelves = [:]
        }
        switch name {
        case "wait": try? await Task.sleep(for: .seconds(num))
        case "waitplay":
            let until = Date().addingTimeInterval(num)
            while !(e.isPlaying && !e.waiting && e.position > 0.5), Date() < until { try? await Task.sleep(for: .milliseconds(250)) }
        case "play": e.play()
        case "pause": e.pause()
        case "next": e.next()
        case "prev": e.prev()
        case "jump": e.jumpTo(Int(num))
        case "seekend": e.seekTrack(e.duration - num)
        case "waitnext":
            let from = e.currentItem?.trackId
            let until = Date().addingTimeInterval(num)
            while e.currentItem?.trackId == from, Date() < until { try? await Task.sleep(for: .milliseconds(100)) }
        case "shuffle": await s.setShuffle(arg == "on")
        case "repeat": await s.setRepeat(RepeatMode(rawValue: arg) ?? .off)
        case "autoplay": await s.setAutoplay(arg == "on")
        case "youtube": await s.setYoutubeSource(arg == "on")
        case "nav":
            let routes: [String: Route] = ["home": .home, "search": .search, "trending": .trending, "library": .library, "liked": .liked, "queue": .queue, "admin": .admin,
                                           "history": .history, "uploads": .uploads]
            if arg == "now" { s.showNow = true } else if arg == "settings" { s.openSettingsWindow?() } else if arg.hasPrefix("playlist:"), let id = Int(arg.dropFirst(9)) { s.go(.playlist(id)) }
            else if arg.hasPrefix("shared:") { s.go(.shared(String(arg.dropFirst(7)))) } else if let r = routes[arg] { s.go(r) }
        case "needlogin": s.sessionExpired()
        case "upload":
            await s.uploadFiles([URL(fileURLWithPath: arg)], isPublic: false)
            emit(["uploaded": arg, "usedBytes": s.uploadConfig?.usedBytes ?? -1])
        case "waituploads":
            let until = Date().addingTimeInterval(num)
            var list: [UploadInfo] = []
            repeat {
                list = (try? await APIClient.current.uploads()) ?? []
                if !list.contains(where: { $0.status == "processing" }) { break }
                try? await Task.sleep(for: .milliseconds(500))
            } while Date() < until
            emit(["uploads": list.map { "\($0.trackId):\($0.status):\($0.track.artworkUrl ?? "-")" }])
        case "loginmode":
            if let f = loginMode { f(arg == "qr") } else { emit(["loginmode": "noLoginView"]) }
        case "panel": s.panel = Panel(rawValue: arg)
        case "qmove":
            let n = arg.split(separator: ";").compactMap { Int($0) }
            if n.count == 2 { await s.moveInQueue(from: n[0], to: n[1]) }
        case "rmq": await s.removeAt(Int(num))
        case "clearq": await s.clearUpcoming()
        case "undo":
            // 편집 › 실행 취소가 보는 창의 관리자와 같은지도 (메뉴·⌘Z가 같은 걸 되돌리는지)
            let win = NSApp.windows.first(where: { $0.isVisible && $0.contentView != nil && $0.frame.width > 600 && !($0 is IslandPanel) })
            if let um = s.undoManager {
                emit(["undo": um.canUndo ? um.undoActionName : "-", "sameAsWindow": win?.undoManager === um, "menuTitle": win?.undoManager?.undoMenuItemTitle ?? "-"])
                um.undo()
            } else { emit(["undo": "noManager"]) }
        case "undotoast":
            if let a = s.toasts.last(where: { $0.action != nil })?.action { a.run() } else { emit(["undotoast": "none"]) }
        case "volume": e.setVolume(num)
        case "mute": e.toggleMute()
        case "sound":
            // sound:normalize=on · gapless=off · crossfade=5 · eq=bass (설치본 설정엔 안 남는다)
            let kv = arg.split(separator: "=", maxSplits: 1).map(String.init)
            let snd = SoundStore.shared
            switch (kv.first ?? "", kv.count > 1 ? kv[1] : "") {
            case ("normalize", let v): snd.setNormalize(v == "on")
            case ("gapless", let v): snd.setGapless(v == "on")
            case ("crossfade", let v): snd.setCrossfade(Int(v) ?? 0)
            case ("eq", let v): snd.setEqPreset(v)
            default: emit(["soundUnknown": arg])
            }
            emit(["sound": arg, "trackPlayback": snd.settings.needsTrackPlayback])
        case "meters": emit(["meters": e.meterDebug])
        case "settingsscroll":
            // 설정 창 본문을 Y pt만큼 내린다 (소리 섹션 찍기)
            let main = NSApp.windows.first(where: { $0.identifier?.rawValue == "main" })
            if let w = NSApp.orderedWindows.first(where: { $0.isVisible && $0 !== main && $0.frame.width > 300 }), let root = w.contentView,
               let sv = allSubviews(root).compactMap({ $0 as? NSScrollView }).max(by: { $0.frame.height < $1.frame.height }) {
                sv.contentView.scroll(to: NSPoint(x: 0, y: num))
                sv.reflectScrolledClipView(sv.contentView)
            } else { emit(["settingsscroll": "noScrollView"]) }
        case "windows":
            emit(["windows": NSApp.windows.map { "\($0.title)|\($0.identifier?.rawValue ?? "-")|\(Int($0.frame.width))x\(Int($0.frame.height))|\($0.isVisible ? "visible" : "hidden")" }])
        case "tapgain":
            // 지금 덱 탭이 바꾼 소리 크기 (num초 동안 잰다)
            _ = e.takeTapGainDb()
            try? await Task.sleep(for: .seconds(max(num, 1)))
            emit(["tapGainDb": e.takeTapGainDb().map { (($0 * 100).rounded() / 100) } as Any])
        case "artistof":
            if let it = e.latest?.items[safe: Int(num)] { await s.openArtist(it.itunesId) }
        case "albumof":
            if let it = e.latest?.items[safe: Int(num)] { await s.openAlbum(it.itunesId) }
        case "plmove", "rmpl":
            let p = arg.split(separator: ";").map(String.init)
            guard let pl = s.playlists.first(where: { $0.name == p.first }) else { emit(["plNotFound": arg]); break }
            let n = p.dropFirst().compactMap { Int($0) }
            if name == "plmove", n.count == 2 { await s.moveInPlaylist(id: pl.id, from: n[0], to: n[1]) }
            if name == "rmpl", n.count == 1, let d = try? await APIClient.current.playlist(pl.id), let t = d.tracks[safe: n[0]] {
                await s.removeFromPlaylist(id: pl.id, index: n[0], track: t)
            }
        case "pltracks":
            if let pl = s.playlists.first(where: { $0.name == arg }), let d = try? await APIClient.current.playlist(pl.id) {
                emit(["pltracks": d.tracks.map(\.title)])
            }
        case "shot": shot(arg)
        case "sidebarx":
            // 사이드바 목록이 옆으로 밀렸나 (선택한 줄이 넓으면 목록이 가로로 스크롤돼 왼쪽이 잘린다). 화면 녹화 없이 숫자로
            let win = NSApp.windows.first(where: AppDelegate.isMainWindow)
            let tables = win?.contentView.map(allSubviews)?.compactMap { $0 as? NSTableView } ?? []
            guard let t = tables.min(by: { $0.convert($0.bounds, to: nil).minX < $1.convert($1.bounds, to: nil).minX }), let sv = t.enclosingScrollView else {
                emit(["sidebarx": "noTable"]); break
            }
            // 줄마다 창 왼쪽 위 기준 가운데 자리 (click:X;Y로 누를 때)
            let h = win?.contentView?.bounds.height ?? 0
            let rows = (0..<t.numberOfRows).map { i -> String in
                let r = t.convert(t.rect(ofRow: i), to: nil)
                return "\(i):\(Int(r.midX)),\(Int(h - r.midY))"
            }
            // 창 내용 전체가 옆으로 밀렸나: 사이드바 표가 창 왼쪽 밖에서 시작하면(minX < 0) 오른쪽 화면이 창보다 넓게 잡힌 것
            let tableMinX = Int(t.convert(t.bounds, to: nil).minX.rounded())
            emit(["sidebarx": arg, "offsetX": Int(sv.contentView.bounds.origin.x.rounded()), "tableWidth": Int(t.frame.width.rounded()),
                  "visibleWidth": Int(sv.contentView.bounds.width.rounded()), "tables": tables.count, "rows": rows.joined(separator: " "),
                  "tableMinX": tableMinX, "scrollMinX": Int(sv.convert(sv.bounds, to: nil).minX.rounded()), "windowWidth": Int(win?.frame.width ?? 0), "windowNumber": win?.windowNumber ?? 0])
        case "winw":
            // 메인 창 너비를 바꾼다 (좁은 창에서 밀리는지 볼 때)
            if let w = NSApp.windows.first(where: AppDelegate.isMainWindow) {
                var f = w.frame
                f.size.width = num
                w.setFrame(f, display: true)
            }
        case "island": AppDelegate.island?.force(arg == "open" ? true : arg == "close" ? false : nil)
        case "shotisland":
            if let w = AppDelegate.island?.window, let v = w.contentView { capture(v, arg) } else { emit(["shotFailed": arg]) }
        case "shotbar":
            if let b = AppDelegate.statusItem?.button { capture(b, arg) } else { emit(["shotFailed": arg]) }
        case "search":
            s.searchText = arg
            s.go(.search)
            lastSearch = (try? await APIClient.current.search(arg)) ?? []
            emit(["searchResults": lastSearch.count, "youtubeResults": lastSearch.filter(\.isYoutube).count,
                  "firstYoutube": lastSearch.firstIndex(where: \.isYoutube) ?? -1])
        case "playresult":
            if let t = lastSearch[safe: Int(num)] { await s.playTracks([t.itunesId]) }
        case "playids":
            let ids = arg.split(separator: ";").compactMap { Int($0) }
            if !ids.isEmpty { await s.playTracks(ids) }
        case "playall":
            if !lastSearch.isEmpty { await s.playTracks(lastSearch.map(\.itunesId), startAt: Int(num)) }
        case "next+":
            if let t = lastSearch[safe: Int(num)] { await s.enqueue([t.itunesId], mode: "next") }
        case "like":
            if let id = e.currentItem?.itunesId { await s.toggleLike(id) }
        case "mkpl":
            // 이름 입력 창에 대신 답한다 (UI 연결은 실제 클릭으로 따로 확인)
            Task { @MainActor in
                while s.prompt == nil { try? await Task.sleep(for: .milliseconds(50)) }
                let p = s.prompt
                s.prompt = nil
                p?.resume(arg)
            }
            _ = await s.createPlaylist(itunesIds: e.currentItem.map { [$0.itunesId] })
        case "addpl":
            if let pl = s.playlists.first(where: { $0.name == arg }), let id = e.currentItem?.itunesId { await s.addToPlaylist(pl, itunesIds: [id]) }
        case "playpl":
            if let pl = s.playlists.first(where: { $0.name == arg }) { await s.playPlaylist(pl.id) }
        case "artist": if let id = Int(arg) { s.go(.artist(id)) }
        case "album": if let id = Int(arg) { s.go(.album(id)) }
        case "back": s.back()
        case "scroll": scrollPage?(CGFloat(num))
        case "shelf":
            let a = arg.split(separator: ";").map(String.init)
            if a.count == 2, let x = Double(a[1]) { scrollShelf[a[0]]?(CGFloat(x)) }
        case "expand": expand?()
        case "closewin": NSApp.windows.first(where: AppDelegate.isMainWindow)?.performClose(nil)
        case "openwin":
            liveY = 0
            s.showMainWindow()
        case "user": await s.switchUser(arg)
        case "login":
            let err = await s.login(server: Settings.serverURL.absoluteString, username: arg, password: env["MIDIFY_E2E_PASSWORD"] ?? "")
            emit(["login": err?.message ?? "ok"])
        case "logout": await s.logout()
        case "rename":
            let p = arg.split(separator: ";", maxSplits: 1).map(String.init)
            if p.count == 2 { await renameUser?(p[0], p[1]) }
        case "click":
            // 이 앱 안에서만 왼쪽 클릭 한 번 (x;y = 메인 창 왼쪽 위에서 pt). 다른 앱으로는 가지 않는다 (사이드바처럼 화면만 바뀌는 곳 점검)
            let p = arg.split(separator: ";").compactMap { Double($0) }
            guard p.count == 2, let w = NSApp.windows.first(where: AppDelegate.isMainWindow) else { emit(["click": "noWindow"]); break }
            NSApp.activate(ignoringOtherApps: true)
            w.makeKeyAndOrderFront(nil)
            try? await Task.sleep(for: .milliseconds(150))
            let at = NSPoint(x: p[0], y: w.frame.height - p[1])
            for (type, pressure) in [(NSEvent.EventType.leftMouseDown, Float(1)), (.leftMouseUp, Float(0))] {
                if let ev = NSEvent.mouseEvent(with: type, location: at, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                               windowNumber: w.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: pressure) {
                    NSApp.postEvent(ev, atStart: false)
                }
            }
            try? await Task.sleep(for: .milliseconds(400))
            emit(["click": arg, "route": "\(s.route)"])
        case "save", "unsave":
            let on = name == "save"
            let off = OfflineStore.shared
            if arg == "likes" {
                await s.setSaveLikes(on, tracks: nil)
            } else if arg == "track", let it = e.currentItem {
                if off.singlePinned(it.itunesId) != on { s.toggleSaveTrack(it.track) }
            } else if arg.hasPrefix("pl:"), let pl = s.playlists.first(where: { $0.name == String(arg.dropFirst(3)) }) {
                await s.setSavePlaylist(pl.id, on, detail: nil)
            } else { emit(["saveNotFound": arg]) }
        case "waitsaved":
            let until = Date().addingTimeInterval(num)
            try? await Task.sleep(for: .milliseconds(500))
            while OfflineStore.shared.syncing || OfflineStore.shared.missingCount > 0, Date() < until { try? await Task.sleep(for: .milliseconds(250)) }
            emit(["saved": OfflineStore.shared.index.tracks.count, "missing": OfflineStore.shared.missingCount])
        case "waitoffline", "waitonline":
            let want = name == "waitoffline"
            let until = Date().addingTimeInterval(num)
            while Net.shared.offline != want, Date() < until { try? await Task.sleep(for: .milliseconds(100)) }
            emit([name: Net.shared.offline == want])
        case "waitoutbox":
            let until = Date().addingTimeInterval(num)
            while !OfflineStore.shared.outbox.records.isEmpty, Date() < until { try? await Task.sleep(for: .milliseconds(250)) }
        case "playsaved":
            await s.playTracks(OfflineStore.shared.savedTracks.map(\.itunesId), startAt: Int(num))
        case "playliked":
            let ids = Net.shared.offline ? (OfflineStore.shared.likesSnapshot ?? []).map(\.itunesId) : ((try? await APIClient.current.likes()) ?? []).map(\.itunesId)
            await s.playTracks(ids, startAt: Int(num))
        case "offclear": OfflineStore.shared.clearAll()
        case "recent": if let f = tapRecent { f(Int(num)) } else { emit(["recent": "none"]) }
        case "hist": if let f = tapHistory { f(Int(num)) } else { emit(["hist": "none"]) }
        case "quit":
            log(s)
            exit(0)
        default: emit(["unknownStep": step])
        }
    }

    /// 창 내용을 PNG로 (화면 녹화 권한 없이)
    private static func allSubviews(_ v: NSView) -> [NSView] { [v] + v.subviews.flatMap(allSubviews) }

    private static func shot(_ name: String) {
        // shot:settings-이름 = 설정 창 (nav:settings로 연 뒤: 맨 앞 창)
        let settings = name.hasPrefix("settings")
        let main = NSApp.windows.first(where: { $0.isVisible && $0.contentView != nil && $0.frame.width > 600 && !($0 is IslandPanel) })
        let front = NSApp.orderedWindows.first(where: { $0.isVisible && $0.contentView != nil && !($0 is IslandPanel) && $0 !== main })
        guard let win = settings ? front : main,
              let view = win.contentView
        else { return emit(["shotFailed": name]) }
        capture(view, name)
    }

    private static func capture(_ view: NSView, _ name: String) {
        guard let dir = env["MIDIFY_E2E_SHOTS"], let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return emit(["shotFailed": name]) }
        view.cacheDisplay(in: view.bounds, to: rep)
        let url = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png")
        do {
            try rep.representation(using: .png, properties: [:])?.write(to: url)
            emit(["shot": url.path])
        } catch {
            emit(["shotFailed": name, "err": error.localizedDescription])
        }
    }

    static func log(_ s: AppStore) {
        let e = s.engine
        let center = MPNowPlayingInfoCenter.default()
        let info = center.nowPlayingInfo ?? [:]
        let qi = e.currentIndex
        emit([
            "mainWindow": AppDelegate.mainWindowVisible, // 메인 창이 떠 있나 (창 다시 열기 점검)
            "dock": NSApp.activationPolicy() == .regular,
            "item": e.currentItem?.title ?? NSNull(),
            "itemYoutube": e.currentItem?.isYoutube ?? false,
            "qi": qi,
            "qlen": e.latest?.items.count ?? 0,
            "ver": e.latest?.version ?? -1,
            "nextItem": e.latest?.items[safe: qi + 1]?.title ?? NSNull(),
            "shuffle": s.shuffleOn,
            "repeat": s.repeatMode.rawValue,
            "pending": e.switchPending,
            "pos": (e.position * 10).rounded() / 10,
            "dur": (e.duration * 10).rounded() / 10,
            "deckVolume": (Double(e.deckVolume) * 1000).rounded() / 1000, // 사용자 음량 × 평준화
            "transport": e.transport,
            "playing": e.isPlaying,
            "waiting": e.waiting,
            "stream": e.loaded?.playlistUrl ?? NSNull(),
            "np": info[MPMediaItemPropertyTitle] ?? NSNull(),
            "npElapsed": ((info[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? Double ?? -1) * 10).rounded() / 10,
            "npState": center.playbackState == .playing ? "playing" : center.playbackState == .paused ? "paused" : "other",
            "route": "\(s.route)",
            "depth": s.history.count,
            "pageY": (s.pageMemory.scrollY * 10).rounded() / 10,
            "liveY": (liveY * 10).rounded() / 10,
            "liveShelves": liveShelves.mapValues { ($0 * 10).rounded() / 10 },
            "shelves": s.pageMemory.shelves.mapValues { ($0 * 10).rounded() / 10 },
            "flags": s.pageMemory.flags.sorted(),
            "user": s.me?.identity ?? NSNull(),
            "auth": s.needsLogin ? "login" : (s.authChecked ? "ok" : "checking"),
            "liked": s.likedIds.count,
            "playlists": s.playlists.map(\.name),
            "followed": s.followed.map(\.name),
            "sending": s.sending.map(\.name),
            "toasts": s.toasts.map(\.text),
            "queue": e.latest?.items.map(\.title) ?? [],
            "volume": (e.volume * 100).rounded() / 100,
            "muted": e.muted,
            "prompt": s.prompt?.title ?? "-",
            "err": e.errorText ?? NSNull(),
            "offline": Net.shared.offline,
            "local": e.isLocal,
            "streamLocal": e.loaded?.isLocal ?? NSNull(),
            "saved": OfflineStore.shared.index.tracks.count,
            "syncing": OfflineStore.shared.syncing,
            "outbox": OfflineStore.shared.outbox.records.count,
        ])
    }

    static func emit(_ obj: [String: Any]) {
        var o = obj
        o["t"] = (Date().timeIntervalSince1970 * 10).rounded() / 10
        guard let data = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return }
        FileHandle.standardOutput.write(data + Data("\n".utf8))
    }
}

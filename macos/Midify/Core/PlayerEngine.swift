import AppKit
import AVFoundation
import Combine
import MediaPlayer
import Observation

/// 재생기 하나 = AVPlayer + 소리 처리 탭 (Core/AudioTap.swift). 엔진은 둘을 두고, 곡 파일로 틀 땐 번갈아 써서 곡 사이를 잇는다
@MainActor
final class Deck {
    let player = AVPlayer()
    let fx = DeckFx()
    /// 이 덱에 걸린 곡 (평준화 게인). 큐 HLS 스트림이면 지금 들리는 곡
    var item: QueueItem?
    /// 사용자 음량 × 평준화 (자동 점검에선 실제 음량은 0)
    var volume: Float = 1

    init() {
        player.automaticallyWaitsToMinimizeStalling = true
        fx.setMeter(E2E.enabled)
    }
}

/// 웹 엔진(apps/web/src/player/engine.ts)과 같은 모델:
/// - 큐 = HLS 스트림 하나(커서 곡을 포함하는 준비된 구간), 다음/이전 곡 = 스트림 안 seek, 곡 정보 = timeline으로 판정.
/// - `pos`는 스트림(timeline) 안 위치, 큐 인덱스는 `timeline[pos].index`. 둘은 다를 수 있다.
/// - 곡이 바뀌는 판단은 `setCurrent` 한 곳에서만 (trackId 기준) → 재생 기록·커서·자동 재생을 서버에 알린다.
/// - 큐가 바뀌면(셔플·다음에 재생·빼기·새로 준비된 곡) 지금 곡은 끊지 않고, 그 곡이 끝나는 순간 새 큐의 다음 곡으로 갈아탄다.
///   멈춰 있거나 지금 곡이 큐에서 빠졌을 때만 바로 다시 부른다.
/// - 반복(끔·전체·한 곡)은 사용자 설정이고 여기서 실행한다. 셔플은 서버가 큐 순서로 처리한다.
/// - 소리 처리(이퀄라이저 · 곡 사이 공백 없애기 · 크로스페이드, Core/Sound.swift)를 켜면 큐 스트림 대신 곡 파일을 한 곡씩 튼다 (`trackWindow`):
///   AVPlayer는 HLS엔 탭을 끼울 수 없어서. 곡 사이는 다음 곡을 다른 덱에 미리 걸어 두고 정확한 시각에 이어 튼다 (아래 '곡 넘김').
///   평준화만 켰으면 큐 스트림 그대로 (덱 음량, 곡 경계마다)
@MainActor
@Observable
final class PlayerEngine {
    private(set) var latest: QueueState?
    private(set) var loaded: QueueState?
    /// 지금 곡의 loaded.timeline 안 위치
    private(set) var pos = -1
    private(set) var position: Double = 0 {
        didSet { if position.isFinite, Int(position) != wholeSecond { wholeSecond = Int(position) } }
    }
    /// 초 단위로만 바뀌는 재생 위치. 초만 보여 주는 곳(늘 떠 있는 메뉴바)은 이걸 읽어 0.25초마다 다시 그리지 않는다
    private(set) var wholeSecond = 0
    private(set) var duration: Double = 0
    private(set) var isPlaying = false
    /// 재생하려는데 데이터를 기다리는 중 (네트워크·버퍼)
    private(set) var buffering = false
    /// 재생하려는 곡이 아직 서버에서 준비 중 (인제스트 대기)
    private(set) var waiting = false
    /// 화면에 보여줄 곡: 재생 중인 곡, 준비를 기다리는 곡, 또는 이어 들을 곡
    private(set) var shownItem: QueueItem?
    /// shownItem의 큐 인덱스 힌트 (같은 곡이 여러 번 있을 때 구분)
    private(set) var indexHint = -1
    var errorText: String?
    /// 재생 기록을 서버에 남겼을 때 (홈의 '최근 들은 곡' 갱신용)
    @ObservationIgnored var onPlayRecorded: (() -> Void)?
    /// 반복 모드 (AppStore가 내 설정에서 넣어 준다)
    @ObservationIgnored var repeatMode: RepeatMode = .off
    /// 음량 0…1 · 음소거. 이 기기에만 기억한다 (웹 lib/volume.ts와 같은 규칙)
    private(set) var volume: Double = PlayerEngine.savedVolume.level
    private(set) var muted: Bool = PlayerEngine.savedVolume.muted
    /// 귀에 들리는 음량 (음소거면 0): 막대·아이콘이 이걸 보여준다
    var audibleVolume: Double { muted ? 0 : volume }

    var currentItem: QueueItem? { shownItem }
    /// 지금 곡(또는 이어 들을 곡)의 최신 큐에서의 위치. 없으면 -1 (반응형, 하이라이트용)
    var currentIndex: Int {
        guard let q = latest, let item = shownItem else { return -1 }
        return q.queueIndexOf(trackId: item.trackId, hint: indexHint) ?? -1
    }
    var currentQueueIndex: Int? { currentIndex >= 0 ? currentIndex : nil }
    /// 큐에서 지금 곡 다음 곡 (곡이 바뀔 때 바로 뜨게 아트 · 가사를 미리 받는 데)
    var nextItem: QueueItem? { currentIndex >= 0 ? latest?.items[safe: currentIndex + 1] : nil }
    /// 기다리는 곡의 서버 준비 단계 (pending · matching · downloading · processing) — 배달 현황처럼 보여준다
    var preparingStatus: String? {
        guard waiting, let q = latest, indexHint >= 0 else { return nil }
        return q.items[safe: indexHint]?.status
    }
    var progress: Double { duration > 0 ? min(1, max(0, position / duration)) : 0 }

    // MARK: 음량

    private static let volumeKey = "midify.volume"
    private static var savedVolume: (level: Double, muted: Bool) {
        let d = UserDefaults.standard.dictionary(forKey: volumeKey)
        let level = (d?["level"] as? Double).map { min(1, max(0, $0)) } ?? 1
        return (level, d?["muted"] as? Bool ?? false)
    }

    /// 막대로 바꿀 때: 소리가 나게 올리면 음소거도 푼다
    func setVolume(_ v: Double) {
        volume = min(1, max(0, v.isFinite ? v : 1))
        if muted && volume > 0 { muted = false }
        applyVolume()
    }

    /// 음소거 켜고 끄기 (0까지 내려 둔 상태면 절반으로 올린다)
    func toggleMute() {
        if volume == 0 {
            volume = 0.5
            muted = false
        } else {
            muted.toggle()
        }
        applyVolume()
    }

    private func applyVolume() {
        for d in decks { applyDeckVolume(d) }
        // 자동 점검은 저장하지 않는다 (같은 앱 설정을 쓰는 설치본의 음량을 바꾸지 않게)
        if !E2E.enabled { UserDefaults.standard.set(["level": volume, "muted": muted], forKey: Self.volumeKey) }
    }

    /// 덱 음량 = 사용자 음량 × 그 덱 곡의 평준화 게인
    private func applyDeckVolume(_ d: Deck) {
        let norm = SoundStore.shared.settings.normalize ? Sound.dbToGain(Sound.normGainDb(d.item?.loudnessDb)) : 1
        d.volume = Float(volume * norm)
        // 자동 점검은 소리 없이: 음소거(isMuted)가 아니라 음량 0으로. 음소거한 AVPlayer는 몇 초 뒤 디코딩을 멈춰서
        // 탭에 0만 온다 (2026-12 확인) → 소리를 잴 수 없다
        d.player.volume = E2E.enabled ? 0 : d.volume
        d.player.isMuted = muted && !E2E.enabled
    }

    private func setDeckItem(_ d: Deck, _ item: QueueItem?) {
        guard d.item != item else { return }
        d.item = item
        applyDeckVolume(d)
    }
    var hasItem: Bool { shownItem != nil }

    private struct Current {
        let trackId: Int
        var index: Int
        var version: Int
        var listened: Double = 0
        var lastPos: Double = 0
        var duration: Double = 0
    }

    /// 시각 콜백 간격. 곡 끝 직전에 새 큐로 갈아타려면 끝나기 전 switchLead 안에 한 번은 와야 한다
    private static let tickInterval = 0.25
    /// 곡이 이만큼 남았을 때 다음 곡(새 큐 순서)으로 갈아탄다 / 한 곡 반복이면 처음으로. tickInterval보다 길어야 경계를 넘기 전에 잡힌다
    private static let switchLead = 0.35

    @ObservationIgnored private let decks = [Deck(), Deck()]
    @ObservationIgnored private var activeDeck = 0
    /// 지금 재생기 (엔진·화면·제어 센터가 보는 것)
    private var deck: Deck { decks[activeDeck] }
    /// 다음 곡을 미리 거는 재생기 (곡 넘김) · 앞 곡의 꼬리를 마저 트는 재생기
    private var otherDeck: Deck { decks[1 - activeDeck] }
    private var player: AVPlayer { deck.player }
    @ObservationIgnored private var wantPlay = false
    /// 재생을 원하는데 곡이 아직 준비 안 됨: 준비되면 이 큐 인덱스부터 시작
    @ObservationIgnored private var waitingFor: Int?
    /// 큐가 바뀌었지만 지금 곡은 그대로: 지금 곡이 끝날 때 새 큐로 갈아탄다 (뒤에 붙기만 했든 순서가 바뀌었든)
    @ObservationIgnored private var extendPending = false
    /// extendPending 동안 지금 곡의 최신 큐 인덱스 (스트림의 timeline.index는 옛 큐 기준이라 같은 곡이 여러 번이면 헷갈린다)
    @ObservationIgnored private var pendingIndex = -1
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var artwork: (url: String, art: MPMediaItemArtwork)?
    @ObservationIgnored private var current: Current?
    @ObservationIgnored private var lastTime: Double = -1
    /// 진행 중인 탐색의 목표 시각. AVPlayer는 탐색이 끝날 때까지 currentTime이 예전 값이라,
    /// 그동안 오는 시각으로 곡을 판정하면 직전 곡으로 잠깐 되돌아간 것처럼 보인다 (웹 엔진의 pendingSeek과 같은 역할)
    @ObservationIgnored private var seekTarget: Double?
    /// 탐색이 끝난 시각. 끝난 뒤에도 그 전에 줄 서 있던 시각 콜백이 한 번 더 올 수 있어서,
    /// 실제 시각이 목표 근처에 도착한 걸 보고 나서야 목표를 푼다
    @ObservationIgnored private var seekDoneAt: Date?
    /// 막 붙인 새 스트림. 준비(readyToPlay)되기 전에 탐색하면 AVPlayer가 세그먼트 경계(최대 수 초 앞)에 떨어져
    /// 앞 곡 끝부분이 들린다 → 준비될 때까지 탐색·재생을 미뤘다가 정확히 탐색한 뒤 재생
    @ObservationIgnored private var startingItem: AVPlayerItem?
    @ObservationIgnored private var itemWatch: AnyCancellable?
    @ObservationIgnored private var lastProgress = Date.distantPast
    @ObservationIgnored private var lastRecorded: Int?
    @ObservationIgnored private var autofilledKey = ""
    /// 큐 끝에서 추천곡을 받아 오는 중 (continueAtEnd)
    @ObservationIgnored private var extendingAtEnd = false
    /// 다음 곡을 눌러 추천곡을 받는 사이 지금 곡이 끝남: 받아 와서 붙은 게 없으면 멈춘다
    @ObservationIgnored private var endedWhileExtending = false
    @ObservationIgnored private var statusWatches: [AnyCancellable] = []
    /// 곡 파일을 못 열어 큐 스트림으로 듣는 중. 서버가 바이트 범위를 모르거나 연달아 실패하면 이번 실행(사용자) 내내
    @ObservationIgnored private var trackFilesUnavailable = false
    /// 곡 파일을 연달아 못 연 횟수 (열리면 0), 마지막으로 못 연 곡: 그 곡에선 곡 파일로 돌아가지 않는다 (같은 곡에서 실패 → 되돌아감을 되풀이하지 않게)
    @ObservationIgnored private var trackFileFailures = 0
    @ObservationIgnored private var trackFileFailedId: Int?
    /// 큐 HLS 스트림의 곡 경계마다 평준화 게인을 바꾼다 (그 순간에)
    @ObservationIgnored private var boundaryWatch: (player: AVPlayer, token: Any)?

    // MARK: 오프라인 듣기 (Core/Offline.swift)
    /// 서버에 못 닿음: 큐를 이 기기에 저장한 곡만으로 (기기 큐 = QueueState.isLocal)
    private(set) var offline = false
    /// 기기 큐로 듣는 중
    var isLocal: Bool { latest?.isLocal == true }
    /// 기기 큐로 바꾸기 전 서버 큐 / 기기 큐로 듣는 동안 서버가 준 큐 (다시 연결된 뒤 큐를 고치면 기기 큐를 서버 큐로 넘긴다)
    @ObservationIgnored private(set) var serverLatest: QueueState?
    /// 이 기기에 저장한 이 곡의 파일 (없으면 nil)
    @ObservationIgnored var localFile: ((QueueItem) -> URL?)?
    /// 지금 큐·자리를 디스크에 (오프라인으로 켜면 여기서 이어 듣는다)
    @ObservationIgnored var onSession: ((QueueState) -> Void)?
    /// 재생 기록 남기기 (오프라인이면 모아 뒀다가 보낸다). 없으면 바로 서버로
    @ObservationIgnored var recordPlay: ((PlayReport, Int?) -> Void)?
    /// 기기 큐 버전 (음수, 새로 만들 때마다 -1)
    @ObservationIgnored private var localVersion = -1
    /// 오프라인인데 저장 안 된 곡을 듣는 중: 받아 둔 만큼 듣고 끊기거나 끝나면 다음 저장 곡으로
    @ObservationIgnored private var fallbackPending = false
    @ObservationIgnored private var lastStallCheck = Date.distantPast
    @ObservationIgnored private var lastSavedServer: QueueState?

    init() {
        let sound = SoundStore.shared
        for d in decks { d.fx.setGains(sound.settings.eq.gains) }
        applyVolume()
        // 시각·상태는 지금 덱 것만 (다른 덱은 다음 곡을 미리 걸어 두거나 앞 곡 꼬리를 트는 중)
        for d in decks {
            let p = d.player
            _ = p.addPeriodicTimeObserver(
                forInterval: CMTime(seconds: Self.tickInterval, preferredTimescale: 600), queue: .main
            ) { [weak self, weak p] time in
                MainActor.assumeIsolated {
                    guard let self, p === self.player else { return }
                    self.tick(time.seconds)
                }
            }
            // 재생/버퍼링 상태가 바뀔 때마다 (메인 큐로 받아서 메인 액터에서 처리)
            statusWatches.append(p.publisher(for: \.timeControlStatus)
                .receive(on: DispatchQueue.main)
                .sink { [weak self, weak p] _ in
                    MainActor.assumeIsolated {
                        guard let self, p === self.player else { return }
                        self.refreshPlaybackState()
                        self.activeStatusChanged()
                    }
                })
        }
        NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification, object: nil, queue: .main
        ) { [weak self] note in
            // 지금 덱의 곡이 끝났을 때만 (다른 덱 = 앞 곡 꼬리·미리 걸어 둔 다음 곡)
            let ended = (note.object as AnyObject?).map(ObjectIdentifier.init)
            MainActor.assumeIsolated {
                guard let self, let ended, ended == self.player.currentItem.map(ObjectIdentifier.init) else { return }
                self.onEnded()
            }
        }
        sound.onChange = { [weak self] old, new in self?.soundChanged(old, new) }
        // 자동 점검 앱은 미디어 키를 가져가지 않는다 (같이 켜 둔 진짜 앱의 재생을 멈추게 했다)
        if !E2E.enabled { setupRemoteCommands() }
        startPolling()
    }

    /// 사용자를 바꿀 때: 재생·기록 상태를 모두 버리고 새로 (다른 사람 큐에 커서·기록이 섞이지 않게)
    func reset() {
        trackFilesUnavailable = false
        trackFileFailures = 0
        trackFileFailedId = nil
        cancelTransition()
        stopTail()
        clearBoundaryWatch()
        for d in decks {
            d.player.pause()
            d.player.replaceCurrentItem(with: nil)
            d.item = nil
            d.fx.setFade(nil)
        }
        wantPlay = false
        waitingFor = nil
        extendPending = false
        pendingIndex = -1
        seekTarget = nil
        seekDoneAt = nil
        startingItem = nil
        extendingAtEnd = false
        endedWhileExtending = false
        itemWatch = nil
        current = nil
        lastRecorded = nil
        autofilledKey = ""
        lastTime = -1
        latest = nil
        loaded = nil
        pos = -1
        position = 0
        duration = 0
        waiting = false
        shownItem = nil
        indexHint = -1
        errorText = nil
        serverLatest = nil
        fallbackPending = false
        lastSavedServer = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        refreshPlaybackState()
        startPolling()
    }

    /// 서버가 돌려준 새 큐를 반영 (큐를 바꾸는 모든 동작 뒤에 바로). play면 startIndex(기본: 서버 커서) 곡부터 재생
    func setQueue(_ state: QueueState, play: Bool = false, startIndex: Int? = nil) {
        guard play else { return apply(state) }
        let start = min(max(startIndex ?? state.cursorIndex, 0), max(state.items.count - 1, 0))
        latest = state
        guard !state.items.isEmpty else { return apply(state) }
        wantPlay = true
        if let p = state.streamPos(start) { load(state, pos: p, offset: 0, play: true) } else { waitFor(start, state) }
    }

    // MARK: - 서버 동기화

    /// 로그아웃·로그인 풀림: 재생을 멈추고 서버 폴링도 멈춘다 (로그인하면 reset()으로 다시)
    func suspend() {
        reset()
        pollTask?.cancel()
        pollTask = nil
    }

    func startPolling() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                // 오프라인이면 묻지 않는다 (다시 닿으면 Net이 알리고 AppStore가 새로 받는다)
                if !self.offline {
                    await self.refresh()
                    await self.maybeAutofillNow()
                }
                let pending = self.latest?.hasPending ?? false
                try? await Task.sleep(for: .seconds(pending ? 2 : 10))
            }
        }
    }

    func refresh() async {
        do {
            let state = try await APIClient.current.queue()
            errorText = nil
            apply(state)
        } catch let e as APIError where e.status == 401 {
            errorText = nil // 로그인이 풀림: 앱이 로그인 화면으로 바꾼다 (오류로 띄우지 않음)
        } catch {
            // 서버에 못 닿음: 오프라인 듣기로 넘어간다 (오류로 띄우지 않음)
            errorText = Net.isOfflineError(error) ? nil : error.localizedDescription
        }
    }

    private func apply(_ state: QueueState) {
        // 기기 큐로 듣는 중: 서버 큐는 들고만 있는다 (다시 연결된 뒤 큐를 고치면 그때 기기 큐를 넘긴다)
        if !state.isLocal, isLocal || loaded?.isLocal == true {
            serverLatest = state
            return
        }
        // 오프라인으로 켤 때 이어 들을 마지막 서버 큐
        if !state.isLocal, state != lastSavedServer {
            lastSavedServer = state
            onSession?(state)
        }
        let first = latest == nil
        latest = state
        guard let loaded else {
            // 기다리던 곡이 새 큐에서 자리를 옮겼으면(셔플·앞 곡 빼기) 그 곡을 계속 기다린다
            if let w = waitingFor, let id = current?.trackId, let qi = state.queueIndexOf(trackId: id, hint: w) {
                waitingFor = qi
                indexHint = qi
            }
            // 재생 대기 중이었다면 그 곡이 준비되는 순간 시작
            if wantPlay, let qi = waitingFor, let p = state.streamPos(qi) { return load(state, pos: p, offset: 0, play: true) }
            if first || (!wantPlay && waitingFor == nil) { showCursor(state) }
            return
        }
        if loaded.isTrackWindow { return reconcileTrack(state) }
        if state.playlistUrl == loaded.playlistUrl {
            self.loaded = state // 상태 표시(인제스트 진행 등)만 갱신
            return
        }
        reconcile(state)
    }

    /// 곡 파일로 듣는 중에 큐가 바뀜: 큐 스트림 주소와는 상관없다 (곡마다 따로 연다).
    /// 지금 곡이 새 큐에 있으면 그대로 두고 자리만 고친다 (다음 곡은 곡 넘김이 새 큐에서 고른다). 빠졌으면 그 자리의 곡으로
    private func reconcileTrack(_ state: QueueState) {
        guard let qi = queueIndex(in: state, pos: pos), let e = loaded?.timeline[safe: pos] else { return reloadKeepingPosition() }
        let moved = qi != e.index || state.version != loaded?.version
        loaded = state.trackWindow(on: qi)
        guard moved else { return }
        indexHint = qi
        setCurrent((trackId: e.trackId, index: qi, version: state.version))
    }

    /// 큐(스트림)가 바뀜. 지금 곡이 새 스트림에 그대로 있고 소리가 나는 중이면 끊지 않고 곡 경계에서 갈아탄다
    private func reconcile(_ state: QueueState) {
        guard let cur = loaded?.timeline[safe: pos] else { return reloadKeepingPosition() }
        let qi = queueIndex(in: state, pos: pos)
        guard let qi, state.streamPos(qi) != nil else {
            return reloadKeepingPosition() // 지금 곡이 새 스트림에 없음 (큐에서 빠짐 등): 지금 바로
        }
        // 멈춰 있거나 새 스트림을 막 붙이는 중이면 들리는 게 없으니 바로 (옛 버전 주소는 서버가 더 이상 내주지 않는다)
        if startingItem != nil || player.timeControlStatus == .paused { return reloadKeepingPosition() }
        // 지금 곡은 그대로 두고, 끝나는 순간 새 큐의 다음 곡으로 (tick → switchAfter)
        extendPending = true
        pendingIndex = qi
        // 지금 곡의 새 큐 위치는 바로 반영한다 (큐 화면 강조, 이어 듣기 커서, "다음에 재생" 끼울 자리)
        indexHint = qi
        setCurrent((trackId: cur.trackId, index: qi, version: state.version))
    }

    /// 지금 스트림의 timeline[p] 곡이 state 큐에서 몇 번째인지. 큐가 바뀐 채 지금 곡을 듣는 중이면 그때 찾아 둔 위치를 먼저 본다
    private func queueIndex(in state: QueueState, pos p: Int) -> Int? {
        guard let e = loaded?.timeline[safe: p] else { return nil }
        let hint = extendPending && p == pos && pendingIndex >= 0 ? pendingIndex : e.index
        return state.queueIndexOf(trackId: e.trackId, hint: hint)
    }

    /// 자동 점검용: 큐가 바뀌어 곡 경계에서 갈아탈 예정
    var switchPending: Bool { extendPending }
    /// 자동 점검용: 지금 덱 음량 (사용자 음량 × 평준화)
    var deckVolume: Float { muted ? 0 : deck.volume }
    /// 자동 점검용: 두 덱의 탭 측정 (아이템 시각·소리 크기). JSON에 바로 넣을 수 있는 값만
    var meterDebug: [[String: Any]] {
        decks.enumerated().map { i, d in
            let m = d.fx.readMeter()
            // NaN(곡이 안 걸린 덱의 시각)은 JSON에 못 넣는다 (JSONSerialization이 예외로 앱을 죽인다)
            let r3 = { (v: Double?) -> Any in v.flatMap { $0.isFinite ? ($0 * 1000).rounded() / 1000 : nil } ?? NSNull() }
            return ["deck": i, "active": i == activeDeck, "t": r3(d.player.currentTime().seconds), "rate": Double(d.player.rate),
                    "first": r3(m.firstLoud), "last": r3(m.lastLoud), "inE": (m.inEnergy * 10).rounded() / 10,
                    "calls": m.calls, "errors": m.errors, "prepares": m.prepares, "format": m.format]
        }
    }
    /// 자동 점검용: 어떻게 틀고 있나 (hls · track · local)
    var transport: String { loaded.map { $0.isLocal ? "local" : $0.isTrackWindow ? "track" : "hls" } ?? "-" }

    private func showCursor(_ state: QueueState) {
        guard !state.items.isEmpty else { shownItem = nil; return }
        let i = min(state.cursorIndex, state.items.count - 1)
        shownItem = state.items[i]
        indexHint = i
        position = state.cursorSec
        duration = state.timeline.first { $0.index == i }?.duration ?? Double(state.items[i].durationMs ?? 0) / 1000
    }

    // MARK: - 조작

    func togglePlay() { isPlaying || waiting && wantPlay ? pause() : play() }

    func play() {
        wantPlay = true
        // 오프라인인데 서버 큐: 저장한 곡만으로 바꿔서
        if offline, let q = latest, !q.isLocal {
            if !toLocal(play: true) { wantPlay = false }
            return refreshPlaybackState()
        }
        if loaded != nil {
            if startingItem == nil { player.play() } // 준비 중이면 준비되는 대로 재생된다
        } else if let latest, !latest.items.isEmpty {
            let start = waitingFor ?? min(latest.cursorIndex, latest.items.count - 1)
            let offset = (waitingFor == nil && start == latest.cursorIndex) ? latest.cursorSec : 0
            if let p = latest.streamPos(start) { load(latest, pos: p, offset: offset, play: true) } else { waitFor(start, latest) }
        }
        refreshPlaybackState()
    }


    func pause() {
        wantPlay = false
        cancelTransition()
        stopTail()
        player.pause()
        if loaded == nil { waiting = false } // 기다리던 곡은 기억해 두고(waitingFor) 다시 누르면 그 곡부터
        refreshPlaybackState()
        reportProgress(force: true)
    }

    /// 아직 스트림을 안 받은 상태(앱을 막 켜서 멈춰 있음 · 준비 중인 곡을 기다림)에서 지금 곡의 큐 위치
    private func idleIndex(_ q: QueueState) -> Int? {
        if let w = waitingFor { return w }
        if currentIndex >= 0 { return currentIndex }
        return q.items.isEmpty ? nil : min(q.cursorIndex, q.items.count - 1)
    }

    /// 다음 곡. 한 곡 반복 중에도 넘긴다
    func next() {
        if offline, let q = latest, !q.isLocal { return offlineFallback(.next) }
        guard let loaded else {
            // 켜자마자(멈춤) 다음 곡을 눌러도 넘어가야 한다
            guard let latest, let cur = idleIndex(latest) else { return }
            if cur + 1 < latest.items.count { jumpTo(cur + 1) }
            else if repeatMode == .all { jumpTo(0) }
            else if repeatMode == .off { continueAtEnd(after: cur, ended: false) }
            return
        }
        // 큐가 바뀐 채 지금 곡을 듣는 중이면 지금 스트림의 다음 곡은 옛 순서다 → 새 큐의 다음 곡으로
        if extendPending { return switchAfter(pos, ended: false) }
        let tl = loaded.timeline
        if pos + 1 < tl.count { return seekStream(tl[pos + 1].start) }
        guard let latest, let qi = queueIndex(in: latest, pos: pos) else { return }
        if qi + 1 < latest.items.count { jumpTo(qi + 1) }
        else if repeatMode == .all { wrapToStart() } // 큐 끝 → 처음으로
        else if repeatMode == .off { continueAtEnd(after: qi, ended: false) } // 큐 끝 → 추천곡 (자동 재생)
    }

    func prev() {
        if offline, let q = latest, !q.isLocal { return offlineFallback(.prev) }
        guard let tl = loaded?.timeline, let cur = tl[safe: pos] else {
            // 스트림 없이 멈춰 있을 때: 3초 넘게 들었으면 처음부터, 아니면 앞 곡
            guard let latest, let i = idleIndex(latest) else { return }
            jumpTo(waitingFor == nil && position > 3 ? i : max(i - 1, 0))
            return
        }
        let t = streamTime
        if t - cur.start > 3 { return seekStream(cur.start) }
        if pos > 0 && !extendPending { return seekStream(tl[pos - 1].start) }
        // 스트림 맨 앞 곡이거나 큐가 바뀌었으면: 새 큐에서 그 앞 곡으로 (다른 구간일 수 있음)
        if let latest, let qi = queueIndex(in: latest, pos: pos), qi > 0 { jumpTo(qi - 1) } else { seekStream(cur.start) }
    }

    func seekTrack(_ sec: Double) {
        guard let cur = loaded?.timeline[safe: pos] else { return }
        seekStream(cur.start + min(max(sec, 0), max(cur.duration - 0.25, 0)))
    }

    /// 큐의 i번째 곡으로. 아직 준비 안 된 곡이면 커서를 옮겨 서버가 받게 하고 준비되면 재생
    func jumpTo(_ i: Int) {
        guard let latest, latest.items.indices.contains(i) else { return }
        if offline, !latest.isLocal {
            toLocal(at: i, play: true)
            return refreshPlaybackState()
        }
        wantPlay = true
        if let loaded, loaded.version == latest.version, let lp = loaded.streamPos(i) {
            seekStream(loaded.timeline[lp].start)
            if startingItem == nil { player.play() } // 준비 중이면 준비되는 대로 재생된다
        } else if let p = latest.streamPos(i) {
            load(latest, pos: p, offset: 0, play: true)
        } else {
            waitFor(i, latest)
        }
        refreshPlaybackState()
    }

    // MARK: - 내부

    private func waitFor(_ qi: Int, _ state: QueueState) {
        // 기기 큐: 기다릴 게 없다. 그 곡 한 칸짜리 스트림(파일)으로 바로
        if state.isLocal {
            guard state.items.indices.contains(qi) else { return }
            let w = state.windowed(on: qi)
            latest = w
            return load(w, pos: 0, offset: 0, play: wantPlay)
        }
        waitingFor = qi
        extendPending = false
        pendingIndex = -1
        cancelTransition()
        clearBoundaryWatch()
        player.replaceCurrentItem(with: nil)
        setDeckItem(deck, nil)
        loaded = nil
        pos = -1
        waiting = true
        let item = state.items[safe: qi]
        shownItem = item
        indexHint = qi
        position = 0
        duration = Double(item?.durationMs ?? 0) / 1000
        setCurrent(item.map { (trackId: $0.trackId, index: qi, version: state.version) })
        updateNowPlaying() // 제어 센터에 이전 곡이 남지 않게 기다리는 곡으로
        refreshPlaybackState()
    }

    private func load(_ state: QueueState, pos p: Int, offset: Double, play: Bool) {
        guard let first = state.timeline[safe: p] else { return }
        // 소리 처리가 필요하면 큐 스트림 대신 그 곡 파일 한 칸으로 (AVPlayer는 HLS엔 탭을 못 끼운다)
        let trackFiles = !state.isLocal && SoundStore.shared.settings.needsTrackPlayback && !trackFilesUnavailable
        let (state, p) = trackFiles ? (state.trackWindow(on: first.index), 0) : (state, p)
        guard let path = state.playlistUrl, let entry = state.timeline[safe: p] else { return }
        cancelTransition()
        stopTail()
        clearBoundaryWatch()
        if state.isLocal { errorText = nil }
        loaded = state
        pos = p
        extendPending = false
        pendingIndex = -1
        waitingFor = nil
        waiting = false
        wantPlay = play
        let target = entry.start + offset
        let item: AVPlayerItem
        if state.isLocal {
            // 기기 큐: 이 기기에 저장한 m4a 파일
            guard let it = state.items[safe: entry.index], let file = localFile?(it) else {
                errorText = String(localized: "이 기기에 저장한 파일을 찾지 못했어요")
                return refreshPlaybackState()
            }
            item = AVPlayerItem(url: file)
        } else {
            // 스트림도 로그인한 사람만: 플레이리스트·세그먼트 요청에 세션 쿠키를 붙인다
            let api = APIClient.current
            item = AVPlayerItem(asset: AVURLAsset(url: api.url(path), options: [AVURLAssetHTTPCookiesKey: api.playerCookies]))
        }
        startingItem = item
        player.pause() // 재생 중에 갈아 끼우면 새 스트림이 맨 앞(첫 곡)부터 잠깐 나온다
        deck.fx.setFade(nil)
        setDeckItem(deck, state.items[safe: entry.index])
        player.replaceCurrentItem(with: item)
        if !state.isLocal && !state.isTrackWindow { watchBoundaries(state) }
        seekTarget = target
        seekDoneAt = nil
        lastTime = -1
        itemWatch = item.publisher(for: \.status)
            .receive(on: DispatchQueue.main)
            .sink { [weak self, weak item] status in
                MainActor.assumeIsolated { if let item { self?.itemStatusChanged(item, status) } }
            }
        emitTrack(position: offset)
        refreshPlaybackState()
    }

    private func itemStatusChanged(_ item: AVPlayerItem, _ status: AVPlayerItem.Status) {
        guard startingItem === item, player.currentItem === item else { return }
        switch status {
        case .readyToPlay:
            itemWatch = nil
            // 곡 파일이면 소리 처리 탭을 단다 (재생 전에: 첫소리부터). HLS는 탭이 안 불려서 달지 않는다
            if loaded?.isLocal == true || loaded?.isTrackWindow == true { deck.fx.attach(to: item) }
            if loaded?.isTrackWindow == true { trackFileFailures = 0 }
            let target = seekTarget ?? 0 // 기다리는 동안 다른 곳으로 옮겼으면 그곳으로
            Task { [weak self, player] in
                _ = await player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
                guard let self, self.startingItem === item else { return }
                self.startingItem = nil
                if let t = self.seekTarget, t != target {
                    self.seek(t) // 그새 또 옮김(다음 곡·탐색) → 그 자리로. 재생은 아래에서 그대로 시작
                } else {
                    self.seekDoneAt = Date()
                }
                if self.wantPlay { player.play() }
                self.tick(player.currentTime().seconds, force: true)
                self.refreshPlaybackState()
            }
        case .failed:
            itemWatch = nil
            startingItem = nil
            // 곡 파일을 못 엶: 이 곡은 큐 스트림으로 (소리 처리 없이라도 듣게). 열려던 자리(seekTarget)는 그대로 넘긴다.
            // 서버가 바이트 범위를 모르는 예전 버전이면 이번 실행 내내 그대로, 그 밖(잠깐 끊김·캐시 정리)이면 다음 곡 시작에서 곡 파일로 돌아간다
            if loaded?.isTrackWindow == true, !offline, !Net.isOfflineError(item.error ?? URLError(.unknown)) {
                trackFilesUnavailable = true
                trackFileFailures += 1
                trackFileFailedId = loaded?.timeline.first?.trackId
                transition("곡 파일을 못 열어 큐 스트림으로: \(item.error?.localizedDescription ?? "")")
                if let path = loaded?.playlistUrl {
                    Task { [weak self] in
                        let code = await APIClient.current.rangeStatus(path)
                        guard let self else { return }
                        if code == 200 { return self.transition("서버가 바이트 범위를 몰라 이번 실행 동안 큐 스트림으로") }
                        if self.trackFileFailures >= 3 { return self.transition("곡 파일을 연달아 못 열어 이번 실행 동안 큐 스트림으로") }
                        self.trackFilesUnavailable = false
                    }
                }
                return reloadKeepingPosition()
            }
            seekTarget = nil
            if offline, loaded?.isLocal == false { return offlineFallback() }
            if loaded?.isLocal == false, Net.isOfflineError(item.error ?? URLError(.unknown)) { Net.shared.check() }
            errorText = item.error?.localizedDescription ?? String(localized: "스트림을 열 수 없어요")
            refreshPlaybackState()
        default:
            break
        }
    }

    /// 지금 스트림 시각 (탐색 중이면 목표 시각)
    private var streamTime: Double { seekTarget ?? player.currentTime().seconds }

    /// 로그인 토큰이 바뀌었을 때(비밀번호 변경): 예전 쿠키로 연 스트림은 곧 401이 나므로 새 쿠키로 같은 자리에서 다시 연다
    func reloadStream() {
        guard loaded != nil else { return }
        reloadKeepingPosition()
    }

    private func reloadKeepingPosition() {
        guard let latest, let loaded, let cur = loaded.timeline[safe: pos] else { return }
        let playing = isPlaying || wantPlay
        let qi = queueIndex(in: latest, pos: pos)
        if let qi, let np = latest.streamPos(qi) {
            return load(latest, pos: np, offset: max(streamTime - cur.start, 0), play: playing)
        }
        if qi != nil {
            // 지금 곡이 큐에 그대로 있는데 새 스트림 구간 밖(드묾) → 지금 스트림 유지
            extendPending = false
            pendingIndex = -1
            return emitTrack(position: max(streamTime - cur.start, 0))
        }
        // 지금 곡이 큐에서 빠짐 → 그 자리의 곡으로
        let target = min(cur.index, latest.items.count - 1)
        guard target >= 0 else { return }
        if let p = latest.streamPos(target) { load(latest, pos: p, offset: 0, play: playing) } else { waitFor(target, latest) }
    }

    /// 큐가 바뀐 뒤 지금 곡(timeline[p])이 끝났거나 넘길 때: 새 큐에서 그 곡 다음 곡으로 스트림을 갈아탄다.
    /// 다음 곡이 아직 준비 중이면 기다리고, 큐 끝이면 새 큐 기준으로 지금 곡까지만 남긴다 (전체 반복이면 처음으로)
    private func switchAfter(_ p: Int, ended: Bool) {
        guard let latest, let cur = loaded?.timeline[safe: p] else { return }
        let qi = queueIndex(in: latest, pos: p)
        let playing = isPlaying || wantPlay
        // 끝까지 들었을 때만 완주로 (다음 곡 버튼으로 넘긴 건 아님)
        if ended, current?.trackId == cur.trackId { current!.lastPos = current!.duration }
        if let qi, qi + 1 >= latest.items.count, repeatMode == .all { return wrapToStart() }
        guard let qi, qi + 1 < latest.items.count else {
            // 큐 끝이거나 지금 곡이 빠짐: 새 큐로 다시 불러 거기서 자연스럽게 끝나게
            pos = p
            return reloadKeepingPosition()
        }
        if let np = latest.streamPos(qi + 1) { return load(latest, pos: np, offset: 0, play: playing) }
        wantPlay = playing
        waitFor(qi + 1, latest)
    }

    /// 한 곡 반복: timeline[p] 곡을 처음부터. 끝까지 들은 한 바퀴로 기록한다
    private func restart(_ p: Int) {
        guard let e = loaded?.timeline[safe: p] else { return }
        if current?.trackId == e.trackId {
            current!.lastPos = current!.duration
            recordLoop()
        }
        pos = p
        seekStream(e.start)
    }

    /// 큐 전체 반복: 처음으로. 첫 곡이 지금 곡이면(한 곡짜리 큐) 곡이 안 바뀌어 setCurrent가 기록하지 않으므로 따로 기록한다
    private func wrapToStart() {
        guard let first = latest?.items.first else { return }
        if current?.trackId == first.trackId { recordLoop() }
        jumpTo(0)
    }

    private func onEnded() {
        // 다음 곡을 이미 걸어 둠 (곡 파일 끝 = 넘김 시각): 그 덱으로 넘어간다
        if tphase == .armed, let plan { return handoff(plan) }
        // 오프라인에서 저장 안 된 곡을 끝까지 들음: 다음 저장 곡으로
        if offline, loaded?.isLocal == false {
            if current != nil { current!.lastPos = current!.duration }
            return offlineFallback(.next)
        }
        if let latest, let loaded, let last = loaded.timeline.indices.last {
            if current != nil { current!.lastPos = current!.duration } // 끝까지 들음
            if repeatMode == .one {
                restart(last)
                wantPlay = true
                if startingItem == nil { player.play() } // 끝에 닿으면 AVPlayer가 멈춰 있다
                return refreshPlaybackState()
            }
            let qi = queueIndex(in: latest, pos: last)
            if let qi, qi + 1 >= latest.items.count, repeatMode == .all { return wrapToStart() }
            if let qi, qi + 1 < latest.items.count {
                if let p = latest.streamPos(qi + 1) { return load(latest, pos: p, offset: 0, play: true) }
                // 다음 곡 인제스트 대기: 준비되면 apply()에서 그 곡부터 이어서 재생
                wantPlay = true
                return waitFor(qi + 1, latest)
            }
            // 큐 끝: 자동 재생이 켜져 있으면 추천곡을 받아 이어서
            if let qi, repeatMode == .off { return continueAtEnd(after: qi, ended: true) }
        }
        wantPlay = false
        setCurrent(nil) // 큐 끝: 마지막 곡 기록
        refreshPlaybackState()
    }

    /// 큐 끝에 닿았을 때(다 들음 ended · 마지막 곡에서 다음 곡): 서버에 추천곡을 붙여 달라고 하고 지금 곡 뒤에 곡이 생기면 그 곡으로.
    /// 곡이 바뀔 때 미리 붙여 두지만 그 요청이 실패했거나 자동 재생을 나중에 켰으면 여기서 받아 온다.
    /// 붙은 게 없으면(자동 재생 끔·반복 중·요청 실패): 다 들은 거면 멈추고, 다음 곡을 누른 거면 지금 곡을 그대로 둔다
    private func continueAtEnd(after qi: Int, ended: Bool) {
        // 기기 큐(오프라인): 추천곡을 받을 수 없다. 다 들었으면 멈춘다
        if isLocal || offline {
            if ended {
                wantPlay = false
                setCurrent(nil)
            }
            return refreshPlaybackState()
        }
        guard !extendingAtEnd else {
            if ended { endedWhileExtending = true }
            return
        }
        extendingAtEnd = true
        endedWhileExtending = false
        let track = current?.trackId
        if ended { wantPlay = true }
        waiting = true
        refreshPlaybackState()
        Task { [weak self] in
            let r = try? await APIClient.current.autofill()
            guard let self else { return }
            self.extendingAtEnd = false
            let ended = ended || self.endedWhileExtending
            self.endedWhileExtending = false
            // 그새 다른 곡을 골랐으면 그쪽이 맞다 (기다림 표시도 그쪽이 정한다)
            guard self.current?.trackId == track else { return }
            // 이전 요청의 응답만 잃어버렸어도(서버엔 붙음) 다시 물으면 added 0이다: 붙은 수가 아니라 뒤에 곡이 있는지로 본다
            let states = [r?.state, self.latest].compactMap { $0 }
            let state = states.max(by: { $0.version < $1.version })
            var i: Int?
            if let state {
                // 지금 곡이 없으면(막 켜서 멈춤 · 큐 끝에서 멈춤) 받은 자리 그대로
                if let track { i = state.queueIndexOf(trackId: track, hint: qi) } else if state.items.indices.contains(qi) { i = qi }
            }
            if let state, let i, i + 1 < state.items.count {
                if !ended || self.wantPlay { return self.setQueue(state, play: true, startIndex: i + 1) }
                // 기다리는 사이 멈춤을 눌렀으면 다음 곡에 멈춘 채로
                if let p = state.streamPos(i + 1) {
                    self.latest = state
                    return self.load(state, pos: p, offset: 0, play: false)
                }
            }
            if let r, r.state.version > (self.latest?.version ?? -1) { self.setQueue(r.state) }
            self.waiting = false
            if ended {
                self.wantPlay = false
                self.setCurrent(nil) // 큐 끝: 마지막 곡 기록
            }
            self.refreshPlaybackState()
        }
    }

    private func seekStream(_ t: Double) {
        seek(t)
        tick(t, force: true)
        updateNowPlaying() // 같은 곡 안에서 옮기면 곡이 안 바뀌어 emitTrack이 안 부른다: 제어 센터 경과 시간을 맞춘다
    }

    private func seek(_ t: Double) {
        cancelTransition()
        stopTail()
        // 크로스페이드로 넘어온 곡엔 커지는 페이드(아이템 시각 기준)가 남아 있다: 앞으로 되돌리면 앞부분이 다시 조용해지므로 거둔다
        deck.fx.setFade(nil)
        seekTarget = t
        seekDoneAt = nil
        lastTime = -1
        if startingItem != nil { return } // 준비되면 이 목표로 탐색한다
        Task { [weak self, player] in
            _ = await player.seek(to: CMTime(seconds: t, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
            // 다른 탐색이 끼어들면 그 탐색이 끝날 때 푼다. 못 끝났어도(취소) 같은 탐색이면 안전장치(1.5초)가 돌게
            guard let self, self.seekTarget == t else { return }
            self.seekDoneAt = Date()
            self.tick(player.currentTime().seconds, force: true)
        }
    }

    /// 판정에 쓸 시각: 탐색 중이면 목표 시각. 끝났더라도 실제 시각이 목표 근처(살짝 앞 ~ 2초 뒤)에 올 때까지는 목표를 쓴다
    /// (예전 시각 콜백으로 직전 곡에 잠깐 되돌아가던 문제). 이상하게 안 오면 1.5초 뒤엔 실제 시각을 믿는다
    private func effectiveTime(_ observed: Double) -> Double {
        guard let target = seekTarget else { return observed }
        guard let done = seekDoneAt else { return target }
        let landed = observed >= target - 0.25 && observed <= target + 2
        if landed || Date().timeIntervalSince(done) > 1.5 {
            seekTarget = nil
            seekDoneAt = nil
            return landed ? max(observed, target) : observed
        }
        return target
    }

    /// force: 탐색·새 스트림 준비처럼 재생이 흘러서 온 게 아닌 시각 (곡 경계를 '자연스럽게 넘은' 걸로 치지 않는다)
    private func tick(_ observed: Double, force: Bool = false) {
        let t = effectiveTime(observed)
        guard let loaded, t.isFinite else { return }
        // 곡 시작으로 탐색하면 살짝 앞에 떨어지기도 한다 → 경계 바로 앞(locateEdge)은 다음 곡으로 친다
        let i = locate(loaded.timeline, t)
        guard i >= 0 else { return }
        let playing = player.timeControlStatus == .playing
        // 실제로 들은 시간: 재생 중 정상 진행분만 (탐색 점프는 제외)
        if current != nil, playing, lastTime >= 0 {
            let d = t - lastTime
            if d > 0 && d < 2 { current!.listened += d }
        }
        lastTime = t
        if i != pos {
            // 재생이 흘러 곡 경계를 넘음: 한 곡 반복이면 다시 처음으로, 큐가 바뀌어 있었으면 옛 순서의 다음 곡 대신 새 큐의 다음 곡으로
            if !force && i == pos + 1 {
                if repeatMode == .one { return restart(pos) }
                if extendPending { return switchAfter(pos, ended: true) }
            }
            pos = i
            if extendPending {
                pendingIndex = -1 // 찾아 둔 위치는 원래 곡 것
                return reloadKeepingPosition() // 탐색으로 건너뜀: 그 곡 위치 그대로 새 스트림에서
            }
            emitTrack(position: max(0, t - loaded.timeline[i].start))
            // 오프라인인데 받아 둔 서버 스트림이 저장한 곡으로 넘어옴: 끊기기 전에 그 자리에서 파일로
            if offline, !loaded.isLocal, let it = shownItem, localFile?(it) != nil {
                Task { @MainActor [weak self] in self?.offlineFallback(.stall) }
            }
        } else {
            let entry = loaded.timeline[i]
            // 곡이 거의 끝남: 한 곡 반복이면 처음으로, 큐가 바뀌어 있으면 경계를 넘기 전에 새 큐로 (옛 순서의 다음 곡이 잠깐 들리지 않게)
            if playing && entry.start + entry.duration - t <= Self.switchLead {
                if repeatMode == .one { return restart(i) }
                if extendPending { return switchAfter(i, ended: true) }
            }
            position = max(0, t - entry.start)
            current?.lastPos = position
            reportProgress(force: false)
            // 곡 파일로 듣는 중: 다음 곡을 미리 걸어 두고 곡 끝에서 이어 튼다
            if !force, playing, seekTarget == nil, startingItem == nil, loaded.isLocal || loaded.isTrackWindow { updateTransition(t) }
        }
        refreshPlaybackState()
    }

    // MARK: - 서버에 알리기 (재생 기록 · 이어 듣기 커서 · 자동 재생)

    private func setCurrent(_ next: (trackId: Int, index: Int, version: Int)?, duration d: Double = 0, position p: Double = 0) {
        if let next, current?.trackId == next.trackId {
            current!.index = next.index
            current!.version = next.version
            if d > 0 { current!.duration = d }
            return
        }
        if next == nil && current == nil { return }
        let prev = current.map(report)
        current = next.map { Current(trackId: $0.trackId, index: $0.index, version: $0.version, lastPos: p, duration: d) }
        lastTime = -1

        if let prev { record(prev) }
        if let next {
            // 커서 먼저 (서버가 다음 곡들을 받기 시작), 그다음 자동 재생 판단
            Task { [weak self] in
                await self?.putCursor(trackId: next.trackId, hint: next.index, position: p)
                await self?.maybeAutofill(trackId: next.trackId, hint: next.index)
            }
        }
    }

    /// 한 번 들은 기록 (끝까지 갔더라도 대부분을 건너뛰었으면(끝으로 탐색) 완주가 아니다)
    private func report(_ c: Current) -> PlayReport {
        PlayReport(trackId: c.trackId, listenedSec: (c.listened * 10).rounded() / 10,
                   completed: c.duration > 0 && c.lastPos >= c.duration - 3 && c.listened >= min(30, c.duration * 0.5))
    }

    /// 들은 곡을 서버에 남긴다 (건너뛴 곡은 빼고, "이 곡 전에 들은 곡"도 같이)
    private func record(_ prev: PlayReport) {
        guard prev.completed || prev.listenedSec >= 30 else { return }
        let prevTrackId = lastRecorded != prev.trackId ? lastRecorded : nil
        lastRecorded = prev.trackId
        if let recordPlay { return recordPlay(prev, prevTrackId) }
        Task { [weak self] in
            if (try? await APIClient.current.postPlay(prev, prevTrackId: prevTrackId)) == true { self?.onPlayRecorded?() }
        }
    }

    /// 같은 곡을 처음부터 다시 (한 곡 반복 · 한 곡짜리 큐의 전체 반복): 지금 바퀴를 기록하고 새 바퀴를 센다
    private func recordLoop() {
        guard let c = current else { return }
        record(report(c))
        current!.listened = 0
        current!.lastPos = 0
        lastTime = -1
        Task { [weak self] in await self?.putCursor(trackId: c.trackId, hint: c.index, position: 0) }
    }

    private func reportProgress(force: Bool) {
        guard let c = current, loaded != nil else { return }
        if !force && Date().timeIntervalSince(lastProgress) < 15 { return }
        lastProgress = Date()
        Task { [weak self] in await self?.putCursor(trackId: c.trackId, hint: c.index, position: c.lastPos) }
    }

    private func putCursor(trackId: Int, hint: Int, position p: Double, retry: Bool = true) async {
        guard let q = latest, let idx = q.queueIndexOf(trackId: trackId, hint: hint) else { return }
        onSession?(q.with(cursor: idx, sec: p))
        if q.isLocal || offline { return }
        let ok = (try? await APIClient.current.putCursor(version: q.version, index: idx, position: p)) ?? true
        if !ok && retry {
            // 그새 큐가 바뀜(웹·자동 재생) → 새 버전 받아서 한 번만 다시
            await refresh()
            await putCursor(trackId: trackId, hint: hint, position: p, retry: false)
        }
    }

    private func maybeAutofill(trackId: Int, hint: Int) async {
        guard let q = latest, !q.isLocal, !offline, let idx = q.queueIndexOf(trackId: trackId, hint: hint), q.items.count - 1 - idx < 3 else { return }
        let key = "\(q.id):\(q.version):\(idx)"
        guard key != autofilledKey else { return }
        autofilledKey = key
        // 실패하면(느린 망·서버 재시작) 잊어서 다음 확인(폴링) 때 다시
        guard let r = try? await APIClient.current.autofill() else {
            if autofilledKey == key { autofilledKey = "" }
            return
        }
        if r.added > 0 { apply(r.state) }
    }

    /// 지금 곡 기준으로 자동 재생 판단을 다시 (폴링마다: 곡이 바뀔 때의 요청이 실패했거나 반복·자동 재생 설정을 바꾼 뒤에도 붙게)
    private func maybeAutofillNow() async {
        guard let c = current else { return }
        await maybeAutofill(trackId: c.trackId, hint: c.index)
    }

    // MARK: - 오프라인 듣기

    /// 서버에 닿는지 바뀜 (Net → AppStore). 끊기면 큐를 저장한 곡만으로:
    /// 지금 곡이 저장돼 있으면 같은 자리에서 파일로 이어 듣고, 저장 안 된 곡을 듣는 중이면 받아 둔 만큼 듣고 넘어간다.
    /// 다시 닿아도 기기 큐는 그대로 (끊지 않는다): 새로 재생하거나 큐를 고칠 때 서버 큐로 넘어간다
    func setOffline(_ on: Bool) {
        guard on != offline else { return }
        offline = on
        guard on else { return }
        errorText = nil
        guard let q = latest, !q.isLocal else { return }
        let playing = isPlaying || wantPlay
        let cur = currentIndex
        let curSaved = q.items[safe: cur].map { localFile?($0) != nil } ?? false
        if playing, !curSaved, loaded != nil {
            fallbackPending = true
            return
        }
        toLocal(play: playing)
    }

    /// 지금 서버 큐를 이 기기에 저장한 곡만으로 (기기 큐). at: 이 곡부터(없으면 지금 곡). 그 곡이 저장 안 돼 있으면 그 뒤 첫 저장 곡.
    /// 저장한 곡이 하나도 없으면 false
    @discardableResult
    private func toLocal(at target: Int? = nil, play: Bool) -> Bool {
        guard let q = latest, !q.isLocal, !q.items.isEmpty else { return false }
        let cur = target ?? (currentIndex >= 0 ? currentIndex : min(q.cursorIndex, q.items.count - 1))
        let saved = q.items.filter { localFile?($0) != nil }
        guard !saved.isEmpty else {
            errorText = String(localized: "오프라인이에요. 이 큐에는 이 기기에 저장한 곡이 없어요")
            return false
        }
        let exact = saved.firstIndex { $0.index == cur }
        let start = exact ?? saved.firstIndex { $0.index > cur } ?? 0
        // 같은 곡이면 듣던 자리에서
        let sec = exact != nil && target == nil ? position : 0
        playLocal(saved, start: start, sec: sec, play: play, shuffle: q.isShuffled)
        return true
    }

    private enum Fallback { case stall, next, prev }

    /// 오프라인인데 아직 서버 스트림: 끊김·실패(stall)면 지금 곡이 저장돼 있으면 그 자리에서 파일로(받아 둔 만큼 듣다가
    /// 저장한 곡으로 넘어온 경우), 아니면 그 뒤 첫 저장 곡으로. 다음 곡·끝까지 들음(next)은 뒤 곡, 이전 곡(prev)은 앞쪽 저장 곡
    private func offlineFallback(_ why: Fallback = .stall) {
        guard offline, let q = latest, !q.isLocal else { return }
        fallbackPending = false
        let cur = currentIndex >= 0 ? currentIndex : q.cursorIndex
        let saved = { (i: Int) in q.items[safe: i].map { self.localFile?($0) != nil } ?? false }
        let ok: Bool
        switch why {
        case .stall:
            ok = saved(cur) ? toLocal(play: true) : toLocal(at: cur + 1, play: true)
        case .next:
            ok = toLocal(at: cur + 1, play: true)
        case .prev:
            if saved(cur), position > 3 {
                ok = toLocal(at: cur, play: true) // 처음부터
            } else if let p = q.items.prefix(max(cur, 0)).last(where: { localFile?($0) != nil }) {
                ok = toLocal(at: p.index, play: true)
            } else {
                ok = toLocal(at: cur, play: true)
            }
        }
        if !ok {
            wantPlay = false
            player.pause()
            refreshPlaybackState()
        }
    }

    /// 이 기기에 저장한 곡들로 재생 (오프라인에서 목록·플레이리스트를 눌렀을 때). start 곡 sec초부터
    func playLocal(_ items: [QueueItem], start: Int, sec: Double = 0, play: Bool = true, shuffle: Bool = false) {
        guard !items.isEmpty else { return }
        if let q = latest, !q.isLocal { serverLatest = q }
        localVersion -= 1
        let st = QueueState.local(items, version: localVersion, at: start, sec: sec, shuffle: shuffle)
        latest = st
        fallbackPending = false
        errorText = nil
        if play {
            load(st, pos: 0, offset: sec, play: true)
        } else {
            wantPlay = false
            dropStream()
            showCursor(st)
        }
        refreshPlaybackState()
        onSession?(st)
    }

    /// 기기 큐 고치기 (오프라인에서 다음에 재생·빼기·순서·셔플·비우기). 서버 큐가 바뀔 때와 같은 규칙: 지금 곡은 끊지 않는다
    func editLocal(shuffle: Bool? = nil, _ change: (inout [QueueItem]) -> Void) {
        guard let q = latest, q.isLocal else { return }
        let cur = currentIndex >= 0 ? currentIndex : q.cursorIndex
        var items = q.items
        change(&items)
        guard !items.isEmpty else { return }
        // 지금 곡의 새 자리 (빠졌으면 그 자리에 온 곡)
        let at = items.firstIndex { $0.index == cur } ?? min(cur, items.count - 1)
        localVersion -= 1
        let nq = QueueState.local(items, version: localVersion, at: at, sec: loaded == nil ? position : 0, shuffle: shuffle ?? q.isShuffled)
        apply(nq)
        onSession?(nq.with(cursor: nq.cursorIndex, sec: position))
    }

    /// 기기 큐 → 서버 큐로 넘김 (다시 연결된 뒤 큐를 고칠 때 AppStore가 기기 큐를 서버에 'replace'로 보낸 결과).
    /// 같은 곡 같은 자리에서 서버 스트림으로 이어 간다 (곡이 서버에서 아직 준비 중이면 준비되는 대로)
    func adopt(_ state: QueueState, offset: Double) {
        let play = isPlaying || wantPlay
        serverLatest = nil
        latest = state
        guard !state.items.isEmpty else {
            dropStream()
            return apply(state)
        }
        let qi = min(max(state.cursorIndex, 0), state.items.count - 1)
        if let p = state.streamPos(qi) {
            load(state, pos: p, offset: offset, play: play)
        } else {
            wantPlay = play
            waitFor(qi, state)
        }
    }

    /// 오프라인으로 켰을 때: 디스크에 적어 둔 마지막 큐에서 이어 듣기 (서버 큐였으면 곧바로 저장한 곡만으로)
    func restore(_ q: QueueState) {
        guard latest == nil, !q.items.isEmpty else { return }
        if q.isLocal { localVersion = min(localVersion, q.version - 1) }
        latest = q.isLocal ? q.windowed(on: min(q.cursorIndex, q.items.count - 1), sec: q.cursorSec) : q
        showCursor(latest!)
        if offline, !q.isLocal { toLocal(play: false) }
    }

    /// 앱을 끌 때: 지금 자리를 디스크에 (오프라인으로 켜면 여기서 이어 듣는다. 평소엔 15초마다·곡이 바뀔 때 적는다)
    func saveSessionNow() {
        guard let q = latest, let item = shownItem, let idx = q.queueIndexOf(trackId: item.trackId, hint: indexHint) else { return }
        onSession?(q.with(cursor: idx, sec: position))
    }

    /// 재생 중인 스트림을 내려놓는다 (멈춘 채로 다른 큐를 보여줄 때)
    private func dropStream() {
        cancelTransition()
        stopTail()
        clearBoundaryWatch()
        player.pause()
        player.replaceCurrentItem(with: nil)
        setDeckItem(deck, nil)
        startingItem = nil
        itemWatch = nil
        loaded = nil
        pos = -1
        extendPending = false
        pendingIndex = -1
        waitingFor = nil
        waiting = false
        seekTarget = nil
        seekDoneAt = nil
    }

    // MARK: - 소리 설정 (Core/Sound.swift)

    private func soundChanged(_ old: SoundSettings, _ new: SoundSettings) {
        if old.eq.gains != new.eq.gains { for d in decks { d.fx.setGains(new.eq.gains) } }
        if old.normalize != new.normalize { applyVolume() }
        if old.gapless != new.gapless || old.crossfade != new.crossfade { cancelTransition() }
        // 곡 파일 ↔ 큐 스트림: 같은 자리에서 다시 연다
        if old.needsTrackPlayback != new.needsTrackPlayback, let loaded, !loaded.isLocal { reloadKeepingPosition() }
    }

    /// 큐 HLS 스트림: 곡이 바뀌는 순간마다 그 곡의 평준화 게인으로 (0.25초 간격 시각 콜백보다 정확하게)
    private func watchBoundaries(_ state: QueueState) {
        let times = state.timeline.dropFirst().map { NSValue(time: CMTime(seconds: $0.start, preferredTimescale: 600)) }
        guard !times.isEmpty else { return }
        let p = player
        let token = p.addBoundaryTimeObserver(forTimes: times, queue: .main) { [weak self, weak p] in
            MainActor.assumeIsolated {
                guard let self, let p, p === self.player, let loaded = self.loaded, !loaded.isLocal, !loaded.isTrackWindow,
                      let e = loaded.timeline[safe: locate(loaded.timeline, p.currentTime().seconds)] else { return }
                self.setDeckItem(self.deck, loaded.items[safe: e.index])
                // 곡 파일을 잠깐 못 열어 큐 스트림으로 왔던 것: 새 곡 시작에서 곡 파일로 돌아간다 (경계 처리(기록·화면)를 먼저 마치고)
                guard SoundStore.shared.settings.needsTrackPlayback, !self.trackFilesUnavailable, e.trackId != self.trackFileFailedId,
                      self.seekTarget == nil, self.startingItem == nil else { return }
                let i = locate(loaded.timeline, p.currentTime().seconds)
                self.tick(p.currentTime().seconds)
                guard self.loaded == loaded, self.pos == i else { return }
                self.transition("곡 파일로 돌아감: \(loaded.items[safe: e.index]?.title ?? "")")
                self.reloadKeepingPosition()
            }
        }
        boundaryWatch = (p, token)
    }

    private func clearBoundaryWatch() {
        if let w = boundaryWatch { w.player.removeTimeObserver(w.token) }
        boundaryWatch = nil
    }

    // MARK: - 곡 넘김 (곡 파일로 들을 때)
    //
    // 다음 곡을 다른 덱에 미리 걸어 두고(15초 전), 1.5초 전에 '지금 덱이 넘김 시각에 닿는 호스트 시각'에 다음 덱이 시작하도록 예약한다
    // (AVPlayer.setRate(_:time:atHostTime:) — 두 재생기 시작 어긋남 0.05ms 아래, 2026-12 잼). 그 시각에 엔진이 다음 덱을 지금 덱으로 삼고,
    // 앞 덱은 페이드가 끝날 때까지 꼬리를 마저 튼다 (화면·기록은 그 순간 다음 곡으로).
    //   - 공백 없애기: 지금 곡 끝 무음 직전(at)에 다음 곡 첫소리 직전(target)부터. 둘 다 무음 자리라 짧게 끊어도 안 들린다
    //   - 크로스페이드: at부터 X초 동안 앞 곡은 줄고(cos) 다음 곡은 커진다(sin). 탭이 아이템 시각으로 표본마다 건다
    //   - 둘 다 꺼도(이퀄라이저만) 곡 파일 끝에서 바로 이어 튼다 (곡 파일을 새로 여는 틈이 없게)
    // 사용자가 멈추거나 옮기거나 큐가 바뀌면 걸어 둔 걸 거두고 평소대로 (곡 끝에서 다음 곡을 연다)

    private struct Plan: Equatable {
        let key: String
        /// 다음 곡 (최신 큐 인덱스)
        let nextIndex: Int
        let next: QueueItem
        /// 지금 덱 아이템 시각: 넘김 시작
        let at: Double
        /// 크로스페이드 길이 (0 = 컷)
        let fade: Double
        /// 다음 덱 아이템 시각: at 순간 있어야 할 자리 (다음 곡 앞 무음 뒤)
        let target: Double
    }

    private enum TransitionPhase { case idle, preparing, ready, armed }

    private static let prepareAhead = 15.0
    private static let armAhead = 1.5
    private static let cutLength = 0.008

    @ObservationIgnored private var plan: Plan?
    @ObservationIgnored private var tphase: TransitionPhase = .idle
    @ObservationIgnored private var preparedTarget: Double?
    @ObservationIgnored private var prepTask: Task<Void, Never>?
    @ObservationIgnored private var prepWatch: AnyCancellable?
    @ObservationIgnored private var handoffTask: Task<Void, Never>?
    /// 못 연 다음 곡: 같은 계획이면 다시 시도하지 않는다 (곡 끝에서 평소대로)
    @ObservationIgnored private var failedPlan: String?
    @ObservationIgnored private var tailDeck: Deck?
    @ObservationIgnored private var tailTask: Task<Void, Never>?
    /// 점검용: 최근 넘김 기록
    @ObservationIgnored private(set) var transitionLog: [String] = []

    private func updateTransition(_ t: Double) {
        guard let p = makePlan(), p.key != failedPlan else { return cancelTransition() }
        if let cur = plan, cur.key != p.key {
            if tphase == .armed { return } // 1.5초 안: 걸어 둔 대로
            if cur.next.trackId == p.next.trackId, cur.nextIndex == p.nextIndex, tphase != .idle {
                // 같은 다음 곡인데 자리만 바뀜 (무음을 늦게 잼): 걸어 둔 덱을 그 자리로
                plan = p
                if tphase == .ready, preparedTarget != p.target { seekAndPreroll(p) }
            } else {
                cancelTransition()
                plan = p
            }
        } else if plan == nil {
            plan = p
        }
        guard t < p.at - 0.05 else { return } // 이미 지남 (곡 끝으로 탐색 등): 평소대로 곡 끝에서
        if tphase == .idle, t >= p.at - Self.prepareAhead { prepareNext(p) }
        if tphase == .ready, t >= p.at - Self.armAhead { arm(p) }
    }

    /// 지금 곡 → 다음 곡을 언제·어떻게 잇는지 (웹 player/transition.ts와 같은 계산, 다만 다음 곡은 늘 따로 연 곡 파일)
    private func makePlan() -> Plan? {
        guard repeatMode != .one, let loaded, let latest, let entry = loaded.timeline[safe: pos],
              let cur = loaded.items[safe: entry.index], let qi = queueIndex(in: latest, pos: pos) else { return nil }
        if offline && !latest.isLocal { return nil }
        var ni = qi + 1
        if ni >= latest.items.count {
            guard repeatMode == .all else { return nil }
            ni = 0
        }
        guard let next = latest.items[safe: ni] else { return nil }
        let nextFile = localFile?(next)
        if latest.isLocal ? nextFile == nil : next.status != "ready" { return nil }
        let s = SoundStore.shared.settings
        let itemDur = player.currentItem?.duration.seconds ?? .nan
        let curDur = itemDur.isFinite && itemDur > 0 ? itemDur : entry.duration
        let nextDur = latest.timeline.first { $0.index == ni }?.duration ?? next.seconds
        if s.gapless {
            Silence.measure(cur, file: localFile?(cur))
            Silence.measure(next, file: nextFile)
        }
        let trail = s.gapless ? Silence.known(cur)?.trail ?? 0 : 0
        let lead = s.gapless ? Silence.known(next)?.lead ?? 0 : 0
        // 짧은 곡에서 크로스페이드가 곡을 다 먹지 않게
        let fade = max(0, min(Double(s.crossfade), (curDur - trail) / 3, nextDur > 0 ? (nextDur - lead) / 3 : .infinity))
        let fadeLen = fade >= 0.05 ? fade : 0
        let at = curDur - trail - fadeLen
        guard at > 1 else { return nil }
        let key = "\(entry.trackId)@\(entry.index)>\(next.trackId)@\(ni)|" + String(format: "%.2f|%.2f|%.3f", at, fadeLen, lead)
        return Plan(key: key, nextIndex: ni, next: next, at: at, fade: fadeLen, target: lead)
    }

    /// 다음 곡을 다른 덱에 연다 (멈춘 채, 소리 처리 탭을 달고, target 자리에 미리 받아 둔다)
    private func prepareNext(_ p: Plan) {
        let b = otherDeck
        if tailDeck === b { stopTail() }
        let item: AVPlayerItem
        if latest?.isLocal == true {
            guard let file = localFile?(p.next) else { return }
            item = AVPlayerItem(url: file)
        } else {
            let api = APIClient.current
            let path = "/api/offline/tracks/\(p.next.trackId)/file?r=\(p.next.rev ?? 0)"
            item = AVPlayerItem(asset: AVURLAsset(url: api.url(path), options: [AVURLAssetHTTPCookiesKey: api.playerCookies]))
        }
        tphase = .preparing
        preparedTarget = nil
        b.player.pause()
        b.player.automaticallyWaitsToMinimizeStalling = false // 정해 둔 호스트 시각에 바로 시작하려면
        b.fx.setFade(p.fade > 0 ? Fade(start: p.target, length: p.fade, rising: true, equalPower: true) : nil)
        b.fx.resetMeter()
        setDeckItem(b, p.next)
        b.player.replaceCurrentItem(with: item)
        prepWatch = item.publisher(for: \.status)
            .receive(on: DispatchQueue.main)
            .sink { [weak self, weak item] status in
                MainActor.assumeIsolated {
                    guard let self, let item, self.tphase == .preparing, self.otherDeck.player.currentItem === item else { return }
                    switch status {
                    case .readyToPlay:
                        self.prepWatch = nil
                        self.otherDeck.fx.attach(to: item)
                        if let plan = self.plan { self.seekAndPreroll(plan) }
                    case .failed:
                        self.prepWatch = nil
                        self.transition("다음 곡을 못 열었어요 (곡 끝에서 평소대로): \(item.error?.localizedDescription ?? "")")
                        self.failedPlan = self.plan?.key
                        self.cancelTransition()
                    default:
                        break
                    }
                }
            }
    }

    private func seekAndPreroll(_ p: Plan) {
        let b = otherDeck
        tphase = .preparing
        b.fx.resetMeter()
        prepTask?.cancel()
        prepTask = Task { [weak self] in
            let ok = await b.player.seek(to: CMTime(seconds: p.target, preferredTimescale: 44100), toleranceBefore: .zero, toleranceAfter: .zero)
            guard ok, !Task.isCancelled else { return }
            _ = await b.player.preroll(atRate: 1)
            guard let self, !Task.isCancelled, self.tphase == .preparing, let cur = self.plan, cur.next.trackId == p.next.trackId else { return }
            if cur.target != p.target { return self.seekAndPreroll(cur) } // 그새 자리가 바뀜
            self.prepTask = nil
            self.tphase = .ready
            self.preparedTarget = p.target
            self.transition("준비: \(p.next.title) \(String(format: "%.2f", p.target))초부터")
        }
    }

    /// 다음 덱이 '지금 덱이 at에 닿는 호스트 시각'에 target에서 시작하도록 예약하고, 지금 덱엔 줄어드는 페이드를 건다
    private func arm(_ p: Plan) {
        let a = deck, b = otherDeck
        guard player.timeControlStatus == .playing, let tb = a.player.currentItem?.timebase else { return }
        let host = CMClockGetHostTimeClock()
        let hostAt = CMSyncConvertTime(CMTime(seconds: p.at, preferredTimescale: 44100), from: tb, to: host)
        let wait = CMTimeGetSeconds(CMTimeSubtract(hostAt, CMClockGetTime(host)))
        guard wait > 0.05 else { return }
        b.player.setRate(1, time: CMTime(seconds: p.target, preferredTimescale: 44100), atHostTime: hostAt)
        let end = a.player.currentItem?.duration.seconds ?? .infinity
        if p.fade > 0 {
            a.fx.setFade(Fade(start: p.at, length: p.fade, rising: false, equalPower: true))
        } else if p.at < end - 0.001 {
            a.fx.setFade(Fade(start: p.at, length: Self.cutLength, rising: false, equalPower: false))
        }
        tphase = .armed
        transition(String(format: "예약: %.2f초 뒤 %@ (%@ %.1f초)", wait, p.next.title, p.fade > 0 ? "크로스페이드" : "이어서", p.fade))
        handoffTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait + 0.02))
            guard let self, !Task.isCancelled, self.tphase == .armed, self.plan?.key == p.key else { return }
            self.handoff(p)
        }
    }

    /// 지금 덱의 재생 상태가 바뀜: 넘김을 예약해 둔 채 끊기면(버퍼링) 예약 시각이 틀어진다 → 다시 준비
    private func activeStatusChanged() {
        guard tphase == .armed, let plan, player.timeControlStatus != .playing else { return }
        // 이미 넘김 자리에 닿음 (곡 파일 끝에서 멈춤): 넘긴다
        if player.currentTime().seconds >= plan.at - 0.1 { return handoff(plan) }
        handoffTask?.cancel()
        handoffTask = nil
        otherDeck.player.pause()
        deck.fx.setFade(nil)
        transition("넘김 전에 끊김: 다시 준비")
        seekAndPreroll(plan)
    }

    /// 다음 덱이 소리를 내기 시작함: 그 덱을 지금 덱으로 (곡·화면·기록이 다음 곡으로), 앞 덱은 꼬리만 마저
    private func handoff(_ p: Plan) {
        guard tphase == .armed else { return }
        handoffTask?.cancel()
        handoffTask = nil
        guard let latest, let ni = latest.queueIndexOf(trackId: p.next.trackId, hint: p.nextIndex) else {
            transition("넘기려던 곡이 큐에서 빠짐")
            return cancelTransition()
        }
        let old = deck
        // 지금 곡은 끝까지 들은 것으로 (뒤 무음·크로스페이드 구간은 건너뛰어도)
        if current != nil { current!.lastPos = current!.duration }
        if p.next.trackId == current?.trackId { recordLoop() } // 한 곡짜리 큐의 전체 반복
        activeDeck = 1 - activeDeck
        player.automaticallyWaitsToMinimizeStalling = true
        tphase = .idle
        plan = nil
        preparedTarget = nil
        let w = latest.isLocal ? latest.windowed(on: ni) : latest.trackWindow(on: ni)
        if latest.isLocal { self.latest = w }
        loaded = w
        pos = 0
        startingItem = nil
        itemWatch = nil
        seekTarget = nil
        seekDoneAt = nil
        lastTime = -1
        extendPending = false
        pendingIndex = -1
        waitingFor = nil
        waiting = false
        emitTrack(position: max(0, player.currentTime().seconds))
        refreshPlaybackState()
        startTail(old, until: p.at + max(p.fade, Self.cutLength) + 0.05)
        transition("넘김: \(p.next.title)")
        if E2E.enabled { measureHandoff(p, old: old, new: deck) }
    }

    /// 앞 덱: 페이드가 끝날 때까지 마저 틀고 내려놓는다
    private func startTail(_ d: Deck, until t: Double) {
        stopTail()
        tailDeck = d
        tailTask = Task { [weak self] in
            while !Task.isCancelled, d.player.timeControlStatus != .paused, d.player.currentItem != nil, d.player.currentTime().seconds < t {
                try? await Task.sleep(for: .milliseconds(100))
            }
            guard !Task.isCancelled, let self, self.tailDeck === d else { return }
            let finished = d.player.currentTime().seconds >= t
            self.stopTail()
            // 크로스페이드가 다 끝남: 지금 덱의 커지는 페이드도 거둔다 (다음 넘김을 준비 중이면 그쪽이 페이드를 새로 건다)
            if finished, self.tphase == .idle { self.deck.fx.setFade(nil) }
        }
    }

    private func stopTail() {
        tailTask?.cancel()
        tailTask = nil
        guard let d = tailDeck else { return }
        tailDeck = nil
        d.player.pause()
        d.player.replaceCurrentItem(with: nil)
        d.fx.setFade(nil)
        d.item = nil
    }

    /// 걸어 둔 넘김을 거둔다 (언제 불러도 안전). 지금 덱 소리는 그대로
    private func cancelTransition() {
        prepTask?.cancel()
        prepTask = nil
        prepWatch = nil
        handoffTask?.cancel()
        handoffTask = nil
        if tphase != .idle {
            let b = otherDeck
            if tailDeck !== b {
                b.player.pause()
                b.player.replaceCurrentItem(with: nil)
                b.fx.setFade(nil)
                b.item = nil
            }
            deck.fx.setFade(nil)
            if tphase == .armed { transition("넘김 취소") }
        }
        tphase = .idle
        plan = nil
        preparedTarget = nil
    }

    private func transition(_ line: String) {
        transitionLog.append(line)
        if transitionLog.count > 50 { transitionLog.removeFirst() }
        if E2E.enabled { E2E.emit(["fx": line]) }
    }

    /// 자동 점검: 넘김 자리에서 들리는 공백(+)·겹침(−)을 잰다. 두 덱은 예약한 호스트 시각에 맞춰 시작하므로
    /// 앞 덱의 at · 다음 덱의 target이 같은 순간이다 → 각 덱 탭이 잰 마지막/첫 소리 시각의 차이
    private func measureHandoff(_ p: Plan, old: Deck, new: Deck) {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(3, p.fade + 2)))
            guard let self else { return }
            let a = old.fx.readMeter(), b = new.fx.readMeter()
            guard let last = a.lastLoud, let first = b.firstLoud else { return self.transition("측정 못 함") }
            let gap = (first - p.target) - (last - p.at)
            let eqDb = b.inEnergy > 0 && b.outEnergy > 0 ? 10 * log10(b.outEnergy / b.inEnergy) : 0
            self.transition(String(format: "측정: 공백 %+.0fms (앞 곡 마지막 소리 %.3f / 넘김 %.3f, 다음 곡 첫소리 %.3f / 시작 %.3f) · 탭 게인 %+.2fdB",
                                   gap * 1000, last, p.at, first, p.target, eqDb))
            old.fx.resetMeter()
        }
    }

    /// 점검용: 지금 덱 탭이 지금까지 바꾼 소리 크기 (dB, 들어온 것 대비) + 다시 재기 시작
    func takeTapGainDb() -> Double? {
        let m = deck.fx.readMeter()
        deck.fx.resetMeter()
        guard m.inEnergy > 0, m.outEnergy > 0 else { return nil }
        return 10 * log10(m.outEnergy / m.inEnergy)
    }

    // MARK: - 제어 센터 / 미디어 키

    private func emitTrack(position p: Double) {
        guard let loaded, let entry = loaded.timeline[safe: pos] else { return }
        position = p
        duration = entry.duration
        shownItem = loaded.items[safe: entry.index]
        indexHint = entry.index
        setCurrent((trackId: entry.trackId, index: entry.index, version: loaded.version), duration: entry.duration, position: p)
        current?.lastPos = p
        setDeckItem(deck, shownItem)
        updateNowPlaying()
        if let urlString = shownItem?.artworkUrl, artwork?.url != urlString, let url = artworkURL(urlString, size: nil) {
            Task { [weak self] in
                // 오프라인이면 저장해 둔 그림. 서버의 그림(올린 곡 커버)은 로그인 쿠키를 붙여서
                let req = OfflineArt.local(url).map { URLRequest(url: $0) } ?? APIClient.current.imageRequest(url)
                guard let (data, _) = try? await URLSession.shared.data(for: req), let image = NSImage(data: data) else { return }
                let art = makeArtwork(image)
                self?.artwork = (urlString, art)
                self?.updateNowPlaying()
            }
        }
    }

    private func refreshPlaybackState() {
        // 서버 스트림이 끊겨 기다리는 중: 오프라인이면 저장 곡으로, 아니면 정말 끊겼는지 확인 (5초에 한 번)
        if loaded?.isLocal == false, startingItem == nil, wantPlay, player.timeControlStatus == .waitingToPlayAtSpecifiedRate {
            if offline {
                Task { @MainActor [weak self] in self?.offlineFallback() }
            } else if Date().timeIntervalSince(lastStallCheck) > 5 {
                lastStallCheck = Date()
                Net.shared.check()
            }
        }
        let starting = startingItem != nil && wantPlay
        let wasBuffering = buffering
        buffering = player.timeControlStatus == .waitingToPlayAtSpecifiedRate || starting
        let playing = player.timeControlStatus != .paused || starting
        if playing != isPlaying || buffering != wasBuffering {
            if playing != isPlaying { isPlaying = playing }
            updateNowPlaying() // 버퍼링 중엔 속도 0: 제어 센터 시간이 혼자 흘러가지 않게
        }
        MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
    }

    /// 제어 센터 스크러버는 큐 전체가 아니라 '현재 곡' 기준
    private func updateNowPlaying() {
        guard let item = shownItem, loaded != nil || waiting else {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            return
        }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: item.title,
            MPMediaItemPropertyArtist: item.artist,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying && !buffering ? 1.0 : 0.0,
        ]
        if let album = item.album { info[MPMediaItemPropertyAlbumTitle] = album }
        if let artwork, artwork.url == item.artworkUrl { info[MPMediaItemPropertyArtwork] = artwork.art }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func setupRemoteCommands() {
        let c = MPRemoteCommandCenter.shared()
        c.playCommand.addTarget { [weak self] _ in Task { @MainActor in self?.play() }; return .success }
        c.pauseCommand.addTarget { [weak self] _ in Task { @MainActor in self?.pause() }; return .success }
        c.togglePlayPauseCommand.addTarget { [weak self] _ in Task { @MainActor in self?.togglePlay() }; return .success }
        c.nextTrackCommand.addTarget { [weak self] _ in Task { @MainActor in self?.next() }; return .success }
        c.previousTrackCommand.addTarget { [weak self] _ in Task { @MainActor in self?.prev() }; return .success }
        c.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let e = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let t = e.positionTime
            Task { @MainActor in self?.seekTrack(t) }
            return .success
        }
        // ±15초 대신 이전/다음 곡
        c.skipForwardCommand.isEnabled = false
        c.skipBackwardCommand.isEnabled = false
    }
}

/// MediaPlayer는 아트워크 이미지를 자기 백그라운드 큐에서 요청한다.
/// 메인 액터 안에서 만든 클로저는 메인 액터에 묶여서 거기서 불리면 Swift 6 격리 검사에 걸려 죽는다 → 액터 밖에서 만든다
nonisolated private func makeArtwork(_ image: NSImage) -> MPMediaItemArtwork {
    MPMediaItemArtwork(boundsSize: image.size) { @Sendable _ in image }
}

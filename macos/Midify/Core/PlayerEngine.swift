import AppKit
import AVFoundation
import Combine
import MediaPlayer
import Observation

/// 웹 엔진(apps/web/src/player/engine.ts)과 같은 모델:
/// - 큐 = HLS 스트림 하나(커서 곡을 포함하는 준비된 구간), 다음/이전 곡 = 스트림 안 seek, 곡 정보 = timeline으로 판정.
/// - `pos`는 스트림(timeline) 안 위치, 큐 인덱스는 `timeline[pos].index`. 둘은 다를 수 있다.
/// - 곡이 바뀌는 판단은 `setCurrent` 한 곳에서만 (trackId 기준) → 재생 기록·커서·자동 재생을 서버에 알린다.
/// - 큐가 바뀌면(셔플·다음에 재생·빼기·새로 준비된 곡) 지금 곡은 끊지 않고, 그 곡이 끝나는 순간 새 큐의 다음 곡으로 갈아탄다.
///   멈춰 있거나 지금 곡이 큐에서 빠졌을 때만 바로 다시 부른다.
/// - 반복(끔·전체·한 곡)은 사용자 설정이고 여기서 실행한다. 셔플은 서버가 큐 순서로 처리한다.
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
        player.volume = Float(volume)
        player.isMuted = muted || E2E.enabled // 자동 점검은 소리 없이
        // 자동 점검은 저장하지 않는다 (같은 앱 설정을 쓰는 설치본의 음량을 바꾸지 않게)
        if !E2E.enabled { UserDefaults.standard.set(["level": volume, "muted": muted], forKey: Self.volumeKey) }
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

    @ObservationIgnored private let player = AVPlayer()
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
    @ObservationIgnored private var statusWatch: AnyCancellable?

    init() {
        player.automaticallyWaitsToMinimizeStalling = true
        applyVolume()
        _ = player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: Self.tickInterval, preferredTimescale: 600), queue: .main
        ) { [weak self] time in
            MainActor.assumeIsolated { self?.tick(time.seconds) }
        }
        NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.onEnded() }
        }
        // 재생/버퍼링 상태가 바뀔 때마다 (메인 큐로 받아서 메인 액터에서 처리)
        statusWatch = player.publisher(for: \.timeControlStatus)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.refreshPlaybackState() } }
        // 자동 점검 앱은 미디어 키를 가져가지 않는다 (같이 켜 둔 진짜 앱의 재생을 멈추게 했다)
        if !E2E.enabled { setupRemoteCommands() }
        startPolling()
    }

    /// 사용자를 바꿀 때: 재생·기록 상태를 모두 버리고 새로 (다른 사람 큐에 커서·기록이 섞이지 않게)
    func reset() {
        player.pause()
        player.replaceCurrentItem(with: nil)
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
                await self.refresh()
                await self.maybeAutofillNow()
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
            errorText = error.localizedDescription
        }
    }

    private func apply(_ state: QueueState) {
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
        if state.playlistUrl == loaded.playlistUrl {
            self.loaded = state // 상태 표시(인제스트 진행 등)만 갱신
            return
        }
        reconcile(state)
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
        waitingFor = qi
        extendPending = false
        pendingIndex = -1
        player.replaceCurrentItem(with: nil)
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
        guard let path = state.playlistUrl, let entry = state.timeline[safe: p] else { return }
        loaded = state
        pos = p
        extendPending = false
        pendingIndex = -1
        waitingFor = nil
        waiting = false
        wantPlay = play
        let target = entry.start + offset
        // 스트림도 로그인한 사람만: 플레이리스트·세그먼트 요청에 세션 쿠키를 붙인다
        let api = APIClient.current
        let item = AVPlayerItem(asset: AVURLAsset(url: api.url(path), options: [AVURLAssetHTTPCookiesKey: api.playerCookies]))
        startingItem = item
        player.pause() // 재생 중에 갈아 끼우면 새 스트림이 맨 앞(첫 곡)부터 잠깐 나온다
        player.replaceCurrentItem(with: item)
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
            seekTarget = nil
            errorText = item.error?.localizedDescription ?? "스트림을 열 수 없어요"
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
    }

    private func seek(_ t: Double) {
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
        let ok = (try? await APIClient.current.putCursor(version: q.version, index: idx, position: p)) ?? true
        if !ok && retry {
            // 그새 큐가 바뀜(웹·자동 재생) → 새 버전 받아서 한 번만 다시
            await refresh()
            await putCursor(trackId: trackId, hint: hint, position: p, retry: false)
        }
    }

    private func maybeAutofill(trackId: Int, hint: Int) async {
        guard let q = latest, let idx = q.queueIndexOf(trackId: trackId, hint: hint), q.items.count - 1 - idx < 3 else { return }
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

    // MARK: - 제어 센터 / 미디어 키

    private func emitTrack(position p: Double) {
        guard let loaded, let entry = loaded.timeline[safe: pos] else { return }
        position = p
        duration = entry.duration
        shownItem = loaded.items[safe: entry.index]
        indexHint = entry.index
        setCurrent((trackId: entry.trackId, index: entry.index, version: loaded.version), duration: entry.duration, position: p)
        current?.lastPos = p
        updateNowPlaying()
        if let urlString = shownItem?.artworkUrl, artwork?.url != urlString, let url = URL(string: urlString) {
            Task { [weak self] in
                guard let (data, _) = try? await URLSession.shared.data(from: url), let image = NSImage(data: data) else { return }
                let art = makeArtwork(image)
                self?.artwork = (urlString, art)
                self?.updateNowPlaying()
            }
        }
    }

    private func refreshPlaybackState() {
        let starting = startingItem != nil && wantPlay
        buffering = player.timeControlStatus == .waitingToPlayAtSpecifiedRate || starting
        let playing = player.timeControlStatus != .paused || starting
        if playing != isPlaying {
            isPlaying = playing
            updateNowPlaying()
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
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0,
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

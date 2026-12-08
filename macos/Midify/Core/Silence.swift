import AVFoundation
import Foundation

/// 곡 앞뒤 무음 길이 (곡 사이 공백 없애기: 곡 끝·시작의 무음을 건너뛰고 바로 잇는다). 웹 apps/web/src/player/silence.ts와 같은 규칙.
///
/// YouTube 음원은 앞뒤에 0.5~3초씩 무음이 붙은 경우가 많다. 서버엔 디코더가 없으니 기기가 앞 두 조각·뒤 두 조각만 받아 풀어서 잰다
/// (조각 URL은 웹 큐 스트림과 같은 ?r=rev). 이 기기에 저장한 곡은 파일에서 바로. 결과는 서버·곡·rev마다 기억한다
struct SilenceInfo: Sendable, Equatable {
    /// 곡 앞 무음 (초). 이만큼 건너뛰고 시작해도 들리는 소리는 그대로
    let lead: Double
    /// 곡 끝 무음 (초)
    let trail: Double
}

@MainActor
enum Silence {
    /// -56 dBFS 아래를 무음으로 본다 (잡음이 깔린 녹음은 무음이 아니라 안 자른다)
    nonisolated static let threshold: Float = 0.0015
    /// 자르는 쪽 여유: 소리 시작·끝을 조금이라도 먹지 않게
    nonisolated static let leadMargin = 0.02
    nonisolated static let trailMargin = 0.03
    /// 이보다 긴 무음은 일부러 둔 것일 수 있어 이만큼만 자른다
    nonisolated static let maxTrim = 6.0

    private static let defaultsKey = "midify.silence"
    private static let maxSaved = 800

    private static var memory: [String: SilenceInfo]?
    private static var order: [String] = []
    private static var pending = Set<String>()
    /// 못 잰 곡: 잠시 다시 안 잰다 (재생 중 매 틱 다시 받지 않게)
    private static var failedUntil: [String: Date] = [:]

    private static func key(_ item: QueueItem) -> String {
        "\(Settings.serverURL.host ?? "-")|\(item.trackId):\(item.rev ?? 0)"
    }

    private static func mem() -> [String: SilenceInfo] {
        if let memory { return memory }
        var m: [String: SilenceInfo] = [:]
        // 자동 점검은 이 기기에 남기지도 읽지도 않는다 (다른 서버의 같은 곡 번호와 섞이지 않게)
        if !E2E.enabled, let saved = UserDefaults.standard.array(forKey: defaultsKey) as? [[String: Any]] {
            for e in saved {
                guard let k = e["k"] as? String, let l = e["l"] as? Double, let t = e["t"] as? Double else { continue }
                m[k] = SilenceInfo(lead: l, trail: t)
                order.append(k)
            }
        }
        memory = m
        return m
    }

    private static func save() {
        guard !E2E.enabled, let memory else { return }
        if order.count > maxSaved { order.removeFirst(order.count - maxSaved) }
        let list: [[String: Any]] = order.compactMap { k in memory[k].map { ["k": k, "l": $0.lead, "t": $0.trail] } }
        UserDefaults.standard.set(list, forKey: defaultsKey)
    }

    /// 이미 잰 값 (안 쟀으면 nil)
    static func known(_ item: QueueItem) -> SilenceInfo? { mem()[key(item)] }

    /// 재 둔다 (이미 쟀거나 재는 중이면 그대로). file = 이 기기에 저장한 파일 (있으면 거기서)
    static func measure(_ item: QueueItem, file: URL?) {
        let k = key(item)
        guard mem()[k] == nil, !pending.contains(k), (failedUntil[k] ?? .distantPast) < .now else { return }
        pending.insert(k)
        let trackId = item.trackId, rev = item.rev ?? 0
        Task {
            let result: SilenceInfo?
            if let file {
                result = await Task.detached(priority: .utility) { try? measureFile(file) }.value
            } else {
                result = try? await measureStream(trackId: trackId, rev: rev)
            }
            pending.remove(k)
            if let result {
                memory?[k] = result
                order.removeAll { $0 == k }
                order.append(k)
                save()
            } else {
                failedUntil[k] = Date.now.addingTimeInterval(5 * 60)
            }
        }
    }

    /// 서버 HLS: 플레이리스트 → init + 앞 두 조각 · init + 뒤 두 조각을 받아 이어 붙여 푼다
    private static func measureStream(trackId: Int, rev: Int) async throws -> SilenceInfo {
        let api = APIClient.current
        let base = "/hls/tracks/\(trackId)/"
        let text = String(decoding: try await api.bytes(base + "index.m3u8"), as: UTF8.self)
        guard let initUri = text.firstMatch(of: /#EXT-X-MAP:URI="([^"]+)"/)?.1 else { throw URLError(.cannotParseResponse) }
        let segs = text.split(whereSeparator: \.isNewline).map(String.init).filter { !$0.isEmpty && !$0.hasPrefix("#") }
        guard !segs.isEmpty else { throw URLError(.cannotParseResponse) }
        let get = { (uri: String) in try await api.bytes("\(base)\(uri)?r=\(rev)") }
        let initData = try await get(String(initUri))
        var head = initData
        for s in segs.prefix(2) { head.append(try await get(s)) }
        var tail = initData
        if segs.count > 2 { for s in segs.suffix(2) { tail.append(try await get(s)) } } else { tail = head }
        return try await Task.detached(priority: .utility) { () throws -> SilenceInfo in
            let dir = FileManager.default.temporaryDirectory
            let h = dir.appending(path: "midify-silence-\(UUID().uuidString)-h.mp4")
            let t = dir.appending(path: "midify-silence-\(UUID().uuidString)-t.mp4")
            defer {
                try? FileManager.default.removeItem(at: h)
                try? FileManager.default.removeItem(at: t)
            }
            try head.write(to: h)
            try tail.write(to: t)
            let hf = try AVAudioFile(forReading: h)
            let tf = try AVAudioFile(forReading: t)
            let headSec = try loudRange(hf, from: 0, count: hf.length)
            let tailSec = try loudRange(tf, from: 0, count: tf.length)
            let tailDur = Double(tf.length) / tf.processingFormat.sampleRate
            let skip = editSkip(initData)
            return SilenceInfo(lead: clampTrim(headSec.first - skip - leadMargin), trail: clampTrim(tailDur - tailSec.last - trailMargin))
        }.value
    }

    /// 이 기기의 m4a: 앞 20초 · 뒤 12초만 읽는다
    nonisolated private static func measureFile(_ url: URL) throws -> SilenceInfo {
        let f = try AVAudioFile(forReading: url)
        let sr = f.processingFormat.sampleRate
        // moov는 파일 앞에 있다 (서버가 faststart로 만든다)
        let skip = (try? FileHandle(forReadingFrom: url)).map { h in
            defer { try? h.close() }
            return editSkip((try? h.read(upToCount: 1 << 20)) ?? Data())
        } ?? 0
        let headCount = min(f.length, AVAudioFramePosition(sr * 20))
        let tailCount = min(f.length, AVAudioFramePosition(sr * 12))
        let head = try loudRange(f, from: 0, count: headCount)
        let tailStart = f.length - tailCount
        let tail = try loudRange(f, from: tailStart, count: tailCount)
        let total = Double(f.length) / sr
        let lastLoud = Double(tailStart) / sr + tail.last
        return SilenceInfo(lead: clampTrim(head.first - skip - leadMargin), trail: clampTrim(total - lastLoud - trailMargin))
    }

    /// 편집 목록(moov/trak/edts/elst)이 곡 앞에서 건너뛰는 길이 (초). 인코더가 앞에 붙인 프라이밍 (YouTube 음원은 1600표본 = 36ms).
    /// AVPlayer는 이만큼 건너뛰고 트는데 AVAudioFile은 안 건너뛴다 → 파일에서 잰 앞 무음은 재생 시각보다 이만큼 늦다 (2026-12 잼).
    /// 끝에서 잰 뒤 무음은 둘이 같다
    nonisolated static func editSkip(_ d: Data) -> Double {
        let b = [UInt8](d)
        func u32(_ i: Int) -> UInt64 { i + 4 <= b.count ? UInt64(b[i]) << 24 | UInt64(b[i + 1]) << 16 | UInt64(b[i + 2]) << 8 | UInt64(b[i + 3]) : 0 }
        func u64(_ i: Int) -> UInt64 { u32(i) << 32 | u32(i + 4) }
        /// [s, e) 안에서 type 상자의 본문 범위
        func child(_ type: String, _ s: Int, _ e: Int) -> (Int, Int)? {
            var p = s
            while p + 8 <= e {
                var size = Int(u32(p)), hdr = 8
                if size == 1 { size = Int(u64(p + 8)); hdr = 16 } else if size == 0 { size = e - p }
                guard size >= hdr, p + size <= e else { return nil }
                if String(bytes: b[(p + 4)..<(p + 8)], encoding: .ascii) == type { return (p + hdr, p + size) }
                p += size
            }
            return nil
        }
        guard let moov = child("moov", 0, b.count), let trak = child("trak", moov.0, moov.1),
              let mdia = child("mdia", trak.0, trak.1), let mdhd = child("mdhd", mdia.0, mdia.1),
              let edts = child("edts", trak.0, trak.1), let elst = child("elst", edts.0, edts.1) else { return 0 }
        let timescale = Double(b[mdhd.0] == 1 ? u32(mdhd.0 + 20) : u32(mdhd.0 + 12))
        let v1 = b[elst.0] == 1
        let count = Int(u32(elst.0 + 4))
        var p = elst.0 + 8
        for _ in 0..<min(count, 8) {
            let mediaTime = v1 ? Int64(bitPattern: u64(p + 8)) : Int64(Int32(bitPattern: UInt32(u32(p + 4))))
            p += v1 ? 20 : 12
            if mediaTime >= 0 { return timescale > 0 ? Double(mediaTime) / timescale : 0 } // -1 = 빈 편집 (건너뜀)
        }
        return 0
    }

    /// [from, from+count) 구간에서 처음·마지막으로 들리는 소리의 시각 (구간 시작 기준 초). 다 무음이면 (구간 길이, 0)
    nonisolated private static func loudRange(_ f: AVAudioFile, from: AVAudioFramePosition, count: AVAudioFramePosition) throws -> (first: Double, last: Double) {
        let sr = f.processingFormat.sampleRate
        guard count > 0, let buf = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(count)) else { return (0, 0) }
        f.framePosition = from
        try f.read(into: buf, frameCount: AVAudioFrameCount(count))
        guard let ch = buf.floatChannelData else { throw URLError(.cannotDecodeContentData) }
        let n = Int(buf.frameLength), nch = Int(buf.format.channelCount)
        var first = -1, last = -1
        for i in 0..<n {
            for c in 0..<nch where abs(ch[c][i]) > threshold {
                if first < 0 { first = i }
                last = i
                break
            }
        }
        if first < 0 { return (Double(n) / sr, 0) }
        return (Double(first) / sr, Double(last + 1) / sr)
    }

    nonisolated private static func clampTrim(_ sec: Double) -> Double {
        (min(max(sec, 0), maxTrim) * 1000).rounded() / 1000
    }
}

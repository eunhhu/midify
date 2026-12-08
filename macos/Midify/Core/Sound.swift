import Foundation
import Observation

/// 소리 설정 (음량 평준화 · 곡 사이 공백 없애기 · 크로스페이드 · 이퀄라이저). 웹 apps/web/src/lib/sound.ts와 같은 모양·기본값·규칙.
/// 기기마다 따로 기억한다 (UserDefaults "midify.sound", 웹 localStorage와 같은 JSON): 이어폰·스피커가 기기마다 달라서.
/// 실제 처리는 Core/AudioTap.swift(이퀄라이저·페이드) · PlayerEngine(평준화 = 덱 음량, 곡 넘김)
struct SoundSettings: Codable, Equatable, Sendable {
    /// 곡마다 음량을 맞춘다 (YouTube 라우드니스 기준으로 큰 곡을 줄인다)
    var normalize = true
    /// 곡 끝·시작의 무음을 건너뛰고 바로 잇는다
    var gapless = true
    /// 크로스페이드 길이(초). 0 = 끔
    var crossfade = 0
    var eq = Eq()

    struct Eq: Codable, Equatable, Sendable {
        var preset = "flat"
        var gains: [Double] = [0, 0, 0, 0, 0]
    }

    var eqActive: Bool { eq.gains.contains { $0 != 0 } }
    /// 곡 파일로 틀어야 하는가: 이퀄라이저·페이드는 AVPlayer가 HLS엔 소리 처리(탭)를 못 끼워서 곡 파일(m4a)로만 된다.
    /// 평준화만 켰으면 큐 HLS 스트림 그대로 (덱 음량으로)
    var needsTrackPlayback: Bool { eqActive || gapless || crossfade > 0 }

    /// 저장값 읽기: 모르는 값·범위 밖은 기본값으로 (웹 parseSound)
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        normalize = (try? c.decodeIfPresent(Bool.self, forKey: .normalize)) ?? true
        gapless = (try? c.decodeIfPresent(Bool.self, forKey: .gapless)) ?? true
        let cf = (try? c.decodeIfPresent(Double.self, forKey: .crossfade)) ?? 0
        crossfade = cf.isFinite ? Int(min(Double(Sound.crossfadeMax), max(0, cf)).rounded()) : 0
        let raw = (try? c.decodeIfPresent(Eq.self, forKey: .eq)) ?? Eq()
        let gains = Sound.bands.indices.map { i -> Double in
            let g = raw.gains[safe: i] ?? 0
            return g.isFinite ? min(Sound.eqMaxDb, max(-Sound.eqMaxDb, g)) : 0
        }
        let known = Sound.presets.map(\.id) + ["custom"]
        eq = Eq(preset: known.contains(raw.preset) ? raw.preset : "flat", gains: gains)
    }

    init() {}
}

enum Sound {
    static let crossfadeMax = 12
    static let eqMaxDb = 12.0

    struct Band: Sendable {
        let freq: Double
        let type: EqFilterType
        let label: String
    }
    /// 5밴드: 양 끝은 쉘빙, 가운데 셋은 피킹 (Q 1) — 웹 EQ_BANDS
    static let bands: [Band] = [
        Band(freq: 60, type: .lowShelf, label: "60"),
        Band(freq: 230, type: .peaking, label: "230"),
        Band(freq: 910, type: .peaking, label: "910"),
        Band(freq: 3600, type: .peaking, label: "3.6k"),
        Band(freq: 14000, type: .highShelf, label: "14k"),
    ]

    struct Preset: Sendable {
        let id: String
        let name: String
        let gains: [Double]
    }
    static let presets: [Preset] = [
        Preset(id: "flat", name: "끔", gains: [0, 0, 0, 0, 0]),
        Preset(id: "bass", name: "저음 강조", gains: [6, 4, 0, 0, 0]),
        Preset(id: "treble", name: "고음 강조", gains: [0, 0, 0, 3, 6]),
        Preset(id: "vocal", name: "보컬", gains: [-2, -1, 3, 4, 1]),
        Preset(id: "acoustic", name: "어쿠스틱", gains: [3, 2, 0, 2, 3]),
        Preset(id: "electronic", name: "일렉트로닉", gains: [5, 2, -1, 2, 4]),
    ]

    /// 음량 평준화 게인(dB). 줄이기만 한다 (YouTube와 같음: 키우면 리미터 없이 찢어질 수 있다). 모르면 0dB
    static func normGainDb(_ loudnessDb: Double?) -> Double {
        guard let l = loudnessDb, l.isFinite else { return 0 }
        return min(0, max(-12, -l))
    }

    static func dbToGain(_ db: Double) -> Double { pow(10, db / 20) }

    /// EQ로 키운 만큼 미리 줄여 찢어지지 않게
    static func eqPreampDb(_ gains: [Double]) -> Double { -max(0, gains.max() ?? 0) }
}

/// 소리 설정 (앱 전체에 하나). 바뀌면 엔진이 바로 반영한다 (onChange)
@MainActor
@Observable
final class SoundStore {
    static let shared = SoundStore()
    private static let key = "midify.sound"

    private(set) var settings: SoundSettings
    /// (이전, 새) 설정. PlayerEngine이 채운다
    @ObservationIgnored var onChange: ((SoundSettings, SoundSettings) -> Void)?

    private init() {
        // 자동 점검은 늘 기본값에서 (같은 앱 설정을 쓰는 설치본의 설정을 읽지도 바꾸지도 않는다)
        if !E2E.enabled, let data = UserDefaults.standard.data(forKey: Self.key),
           let s = try? JSONDecoder().decode(SoundSettings.self, from: data) {
            settings = s
        } else {
            settings = SoundSettings()
        }
    }

    private func update(_ change: (inout SoundSettings) -> Void) {
        let old = settings
        var s = settings
        change(&s)
        guard s != old else { return }
        settings = s
        if !E2E.enabled, let data = try? JSONEncoder().encode(s) { UserDefaults.standard.set(data, forKey: Self.key) }
        onChange?(old, s)
    }

    func setNormalize(_ on: Bool) { update { $0.normalize = on } }
    func setGapless(_ on: Bool) { update { $0.gapless = on } }
    func setCrossfade(_ sec: Int) { update { $0.crossfade = min(Sound.crossfadeMax, max(0, sec)) } }

    func setEqPreset(_ id: String) {
        guard let p = Sound.presets.first(where: { $0.id == id }) else { return }
        update { $0.eq = .init(preset: p.id, gains: p.gains) }
    }

    /// 밴드 하나를 손으로 바꾸면 '사용자 지정' (프리셋과 같아지면 그 프리셋 이름으로)
    func setEqGain(_ band: Int, _ db: Double) {
        update {
            guard $0.eq.gains.indices.contains(band) else { return }
            $0.eq.gains[band] = min(Sound.eqMaxDb, max(-Sound.eqMaxDb, db.rounded()))
            let gains = $0.eq.gains
            $0.eq.preset = Sound.presets.first { $0.gains == gains }?.id ?? "custom"
        }
    }
}

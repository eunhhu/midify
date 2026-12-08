import Foundation

/// 소리 계산만 (AVFoundation 없이 따로 시험할 수 있게). 실시간 오디오 스레드에서 돈다: 할당·잠금·Swift 배열 복사 없음.
/// 이퀄라이저 = 웹(Web Audio BiquadFilterNode)과 같은 식 (RBJ Audio EQ Cookbook, 쉘빙은 S = 1, 피킹은 Q 1).

enum EqFilterType: Sendable { case lowShelf, peaking, highShelf }

struct Biquad: Sendable {
    var b0 = 1.0, b1 = 0.0, b2 = 0.0, a1 = 0.0, a2 = 0.0

    static func make(_ type: EqFilterType, freq: Double, gainDb: Double, q: Double = 1, sampleRate: Double) -> Biquad {
        let a = pow(10, gainDb / 40)
        let w0 = 2 * Double.pi * min(freq, sampleRate * 0.499) / sampleRate
        let cosw = cos(w0), sinw = sin(w0)
        var b0, b1, b2, a0, a1, a2: Double
        switch type {
        case .peaking:
            let alpha = sinw / (2 * q)
            b0 = 1 + alpha * a; b1 = -2 * cosw; b2 = 1 - alpha * a
            a0 = 1 + alpha / a; a1 = -2 * cosw; a2 = 1 - alpha / a
        case .lowShelf:
            let sa = 2 * a.squareRoot() * (sinw / 2 * 2.0.squareRoot())
            b0 = a * ((a + 1) - (a - 1) * cosw + sa)
            b1 = 2 * a * ((a - 1) - (a + 1) * cosw)
            b2 = a * ((a + 1) - (a - 1) * cosw - sa)
            a0 = (a + 1) + (a - 1) * cosw + sa
            a1 = -2 * ((a - 1) + (a + 1) * cosw)
            a2 = (a + 1) + (a - 1) * cosw - sa
        case .highShelf:
            let sa = 2 * a.squareRoot() * (sinw / 2 * 2.0.squareRoot())
            b0 = a * ((a + 1) + (a - 1) * cosw + sa)
            b1 = -2 * a * ((a - 1) + (a + 1) * cosw)
            b2 = a * ((a + 1) + (a - 1) * cosw - sa)
            a0 = (a + 1) - (a - 1) * cosw + sa
            a1 = 2 * ((a - 1) - (a + 1) * cosw)
            a2 = (a + 1) - (a - 1) * cosw - sa
        }
        return Biquad(b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0)
    }

    /// 주파수 f에서의 크기 (dB) — 시험용
    func magnitudeDb(at f: Double, sampleRate: Double) -> Double {
        let w = 2 * Double.pi * f / sampleRate
        let (c1, s1, c2, s2) = (cos(w), sin(w), cos(2 * w), sin(2 * w))
        let nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2)
        let dr = 1 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2)
        return 10 * log10((nr * nr + ni * ni) / (dr * dr + di * di))
    }
}

/// 밴드 다섯 개의 이퀄라이저 (채널마다 상태). 게인이 바뀌면 30ms에 걸쳐 따라간다 (웹 setTargetAtTime 0.03과 같은 느낌)
final class EqChain: @unchecked Sendable {
    static let bandCount = 5
    static let maxChannels = 8
    private static let block = 64
    private static let smoothing = 0.03

    let types: [EqFilterType]
    let freqs: [Double]
    private(set) var sampleRate: Double = 44100
    private let coeffs = UnsafeMutablePointer<Biquad>.allocate(capacity: bandCount)
    private let current = UnsafeMutablePointer<Double>.allocate(capacity: bandCount)
    /// [채널 × 밴드] 상태 (transposed direct form II)
    private let z1 = UnsafeMutablePointer<Double>.allocate(capacity: bandCount * maxChannels)
    private let z2 = UnsafeMutablePointer<Double>.allocate(capacity: bandCount * maxChannels)
    private var preamp = 1.0
    private var bypassed = true

    init(types: [EqFilterType], freqs: [Double]) {
        precondition(types.count == Self.bandCount && freqs.count == Self.bandCount)
        self.types = types
        self.freqs = freqs
        coeffs.initialize(repeating: Biquad(), count: Self.bandCount)
        current.initialize(repeating: 0, count: Self.bandCount)
        z1.initialize(repeating: 0, count: Self.bandCount * Self.maxChannels)
        z2.initialize(repeating: 0, count: Self.bandCount * Self.maxChannels)
    }

    deinit {
        coeffs.deallocate(); current.deallocate(); z1.deallocate(); z2.deallocate()
    }

    /// 새 곡·새 형식: 상태를 비우고 게인은 목표로 바로 (첫소리부터 맞는 소리)
    func prepare(sampleRate sr: Double, gains: SIMD8<Double>) {
        sampleRate = sr > 0 ? sr : 44100
        var peak = 0.0
        for i in 0..<Self.bandCount {
            current[i] = gains[i]
            peak = max(peak, gains[i])
            coeffs[i] = Biquad.make(types[i], freq: freqs[i], gainDb: gains[i], sampleRate: sampleRate)
        }
        preamp = pow(10, -peak / 20)
        reset()
        bypassed = isFlat(gains)
    }

    private func reset() {
        z1.update(repeating: 0, count: Self.bandCount * Self.maxChannels)
        z2.update(repeating: 0, count: Self.bandCount * Self.maxChannels)
    }

    private func isFlat(_ g: SIMD8<Double>) -> Bool {
        for i in 0..<Self.bandCount where g[i] != 0 || current[i] != 0 { return false }
        return preamp == 1
    }

    /// channels[c]부터 stride 간격의 Float frames개를 제자리에서 (비인터리브면 stride 1)
    func process(_ channels: UnsafeMutablePointer<UnsafeMutablePointer<Float>>, channelCount: Int, stride: Int, frames: Int, target: SIMD8<Double>) {
        if isFlat(target) {
            if !bypassed { bypassed = true }
            return
        }
        if bypassed {
            bypassed = false
            reset()
        }
        let nch = min(channelCount, Self.maxChannels)
        let k = 1 - exp(-Double(Self.block) / (sampleRate * Self.smoothing))
        var peakTarget = 0.0
        for i in 0..<Self.bandCount { peakTarget = max(peakTarget, target[i]) }
        let preTarget = pow(10, -peakTarget / 20)
        var pos = 0
        while pos < frames {
            let n = min(Self.block, frames - pos)
            // 게인 따라가기 (바뀐 밴드만 계수를 다시)
            for i in 0..<Self.bandCount where current[i] != target[i] {
                var g = current[i] + (target[i] - current[i]) * k
                if abs(target[i] - g) < 0.01 { g = target[i] }
                current[i] = g
                coeffs[i] = Biquad.make(types[i], freq: freqs[i], gainDb: g, sampleRate: sampleRate)
            }
            let pre0 = preamp
            preamp += (preTarget - preamp) * k
            if abs(preTarget - preamp) < 1e-5 { preamp = preTarget }
            for c in 0..<nch {
                let p = channels[c]
                for b in 0..<Self.bandCount {
                    let q = coeffs[b]
                    let zi = c * Self.bandCount + b
                    var s1 = z1[zi], s2 = z2[zi]
                    for j in 0..<n {
                        let idx = (pos + j) * stride
                        let x = Double(p[idx])
                        let y = q.b0 * x + s1
                        s1 = q.b1 * x - q.a1 * y + s2
                        s2 = q.b2 * x - q.a2 * y
                        p[idx] = Float(y)
                    }
                    // 아주 작은 수(디노멀)로 느려지지 않게
                    z1[zi] = abs(s1) < 1e-25 ? 0 : s1
                    z2[zi] = abs(s2) < 1e-25 ? 0 : s2
                }
                // 프리앰프 (블록 안에서 선형으로)
                let step = (preamp - pre0) / Double(n)
                for j in 0..<n {
                    let idx = (pos + j) * stride
                    p[idx] = Float(Double(p[idx]) * (pre0 + step * Double(j + 1)))
                }
            }
            pos += n
        }
    }
}

/// 곡 넘김 페이드: 아이템 시각(초)으로 정한다 → 탭이 받은 소리 구간의 시각으로 표본마다 정확히
struct Fade: Sendable, Equatable {
    /// 시작 (아이템 시각)
    var start: Double
    var length: Double
    /// true = 커진다 (다음 곡), false = 작아진다 (지금 곡)
    var rising: Bool
    /// 등전력(sin/cos, 크로스페이드) · 아니면 선형 (짧은 컷)
    var equalPower: Bool

    func gain(at t: Double) -> Float {
        if t <= start { return rising ? 0 : 1 }
        if length <= 0 || t >= start + length { return rising ? 1 : 0 }
        let x = (t - start) / length
        if equalPower {
            let a = x * Double.pi / 2
            return Float(rising ? sin(a) : cos(a))
        }
        return Float(rising ? x : 1 - x)
    }
}

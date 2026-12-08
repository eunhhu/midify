import AVFoundation
import MediaToolbox
import os

/// 덱(AVPlayer 하나)의 소리 처리: 이퀄라이저 · 곡 넘김 페이드. AVPlayerItem에 MTAudioProcessingTap으로 끼운다.
/// 탭은 곡 파일(m4a, 이 기기 파일이든 HTTP 스트리밍이든)에만 된다 — AVPlayer는 HLS엔 탭을 부르지 않는다 (2026-12 맥에서 확인).
/// 메인 스레드가 설정을 바꾸고(잠금), 탭은 실시간 오디오 스레드에서 잠금을 기다리지 않고 읽는다 (못 잡으면 직전 값으로)
final class DeckFx: @unchecked Sendable {
    struct Params: Sendable {
        /// 밴드 게인 (dB, 앞 5칸)
        var gains = SIMD8<Double>(repeating: 0)
        var fade: Fade?
        /// 자동 점검: 소리 크기·첫/끝 소리 시각을 잰다
        var meter = false
    }

    /// 자동 점검용 측정 (아이템 시각)
    struct Meter: Sendable {
        var inEnergy = 0.0
        var outEnergy = 0.0
        /// 처리 뒤 처음 들리는 소리 (페이드 뒤)
        var firstLoud: Double?
        /// 처리 뒤 마지막으로 들린 소리
        var lastLoud: Double?
        /// 탭 호출 수 · 원음을 못 받은 수 · 준비(형식) 수 · 마지막 형식 (점검용)
        var calls = 0
        var errors = 0
        var prepares = 0
        var format = ""
    }

    let params = OSAllocatedUnfairLock(initialState: Params())
    let meter = OSAllocatedUnfairLock(initialState: Meter())

    func setGains(_ gains: [Double]) {
        var g = SIMD8<Double>(repeating: 0)
        for i in 0..<min(gains.count, EqChain.bandCount) { g[i] = gains[i].isFinite ? gains[i] : 0 }
        let fixed = g
        params.withLock { $0.gains = fixed }
    }

    func setFade(_ f: Fade?) { params.withLock { $0.fade = f } }
    func setMeter(_ on: Bool) { params.withLock { $0.meter = on } }
    func resetMeter() { meter.withLock { $0 = Meter() } }
    func readMeter() -> Meter { meter.withLock { $0 } }

    /// 이 아이템에 탭을 단다. 준비(readyToPlay)된 뒤·재생 전에 불러야 첫소리부터 탭을 지난다
    @MainActor
    @discardableResult
    func attach(to item: AVPlayerItem) -> Bool {
        guard let track = item.tracks.compactMap({ $0.assetTrack }).first(where: { $0.mediaType == .audio }) else { return false }
        let state = Unmanaged.passRetained(TapState(fx: self))
        var cbs = MTAudioProcessingTapCallbacks(
            version: kMTAudioProcessingTapCallbacksVersion_0, clientInfo: state.toOpaque(),
            init: tapInit, finalize: tapFinalize, prepare: tapPrepare, unprepare: tapUnprepare, process: tapProcess)
        var tap: MTAudioProcessingTap?
        guard MTAudioProcessingTapCreate(kCFAllocatorDefault, &cbs, kMTAudioProcessingTapCreationFlag_PostEffects, &tap) == noErr, let tap else {
            state.release()
            return false
        }
        let input = AVMutableAudioMixInputParameters(track: track)
        input.audioTapProcessor = tap
        let mix = AVMutableAudioMix()
        mix.inputParameters = [input]
        item.audioMix = mix
        return true
    }
}

/// 탭 하나(아이템 하나)의 실시간 상태. 오디오 스레드만 만진다
private final class TapState {
    let fx: DeckFx
    let eq = EqChain(types: Sound.bands.map(\.type), freqs: Sound.bands.map(\.freq))
    let channelPtrs = UnsafeMutablePointer<UnsafeMutablePointer<Float>>.allocate(capacity: EqChain.maxChannels)
    var sampleRate = 44100.0
    var channels = 2
    var interleaved = false
    var isFloat32 = true
    var last = DeckFx.Params()

    init(fx: DeckFx) { self.fx = fx }
    deinit { channelPtrs.deallocate() }
}

private let loudThreshold: Float = 0.0015 // 곡 앞뒤 무음 재기(Core/Silence.swift)와 같은 기준

private let tapInit: MTAudioProcessingTapInitCallback = { _, clientInfo, storage in
    storage.pointee = clientInfo
}

private let tapFinalize: MTAudioProcessingTapFinalizeCallback = { tap in
    Unmanaged<TapState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).release()
}

private let tapPrepare: MTAudioProcessingTapPrepareCallback = { tap, _, format in
    let s = Unmanaged<TapState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
    let f = format.pointee
    s.sampleRate = f.mSampleRate > 0 ? f.mSampleRate : 44100
    s.channels = Int(max(1, f.mChannelsPerFrame))
    s.interleaved = f.mFormatFlags & kAudioFormatFlagIsNonInterleaved == 0
    s.isFloat32 = f.mFormatFlags & kAudioFormatFlagIsFloat != 0 && f.mBitsPerChannel == 32
    s.last = s.fx.params.withLock { $0 }
    s.eq.prepare(sampleRate: s.sampleRate, gains: s.last.gains)
    let desc = "\(Int(f.mSampleRate))Hz \(f.mChannelsPerFrame)ch flags \(f.mFormatFlags) \(f.mBitsPerChannel)bit"
    s.fx.meter.withLock { $0.prepares += 1; $0.format = desc }
}

private let tapUnprepare: MTAudioProcessingTapUnprepareCallback = { _ in }

private let tapProcess: MTAudioProcessingTapProcessCallback = { tap, frameCount, _, bufferList, framesOut, flagsOut in
    var range = CMTimeRange()
    let status = MTAudioProcessingTapGetSourceAudio(tap, frameCount, bufferList, flagsOut, &range, framesOut)
    let s = Unmanaged<TapState>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
    if s.last.meter {
        let failed = status != noErr
        s.fx.meter.withLockIfAvailable { $0.calls += 1; if failed { $0.errors += 1 } }
    }
    guard status == noErr, s.isFloat32 else { return } // 모르는 형식은 그대로 통과
    if let p = s.fx.params.withLockIfAvailable({ $0 }) { s.last = p }
    let p = s.last
    let frames = Int(framesOut.pointee)
    guard frames > 0 else { return }

    // 채널 포인터 (비인터리브: 버퍼 하나 = 채널 하나 / 인터리브: 버퍼 하나에 채널이 번갈아)
    let abl = UnsafeMutableAudioBufferListPointer(bufferList)
    var nch = 0
    var stride = 1
    if s.interleaved {
        guard let d = abl.first?.mData else { return }
        let base = d.assumingMemoryBound(to: Float.self)
        nch = min(s.channels, EqChain.maxChannels)
        stride = s.channels
        for c in 0..<nch { s.channelPtrs[c] = base + c }
    } else {
        for b in abl where nch < EqChain.maxChannels {
            guard let d = b.mData else { continue }
            s.channelPtrs[nch] = d.assumingMemoryBound(to: Float.self)
            nch += 1
        }
    }
    guard nch > 0 else { return }

    var inE = 0.0
    if p.meter {
        for c in 0..<nch { for i in 0..<frames { let x = Double(s.channelPtrs[c][i * stride]); inE += x * x } }
    }

    s.eq.process(s.channelPtrs, channelCount: nch, stride: stride, frames: frames, target: p.gains)

    // 페이드: 이 버퍼 표본들의 아이템 시각으로
    let t0 = range.start.isValid ? range.start.seconds : -1
    if let fade = p.fade, t0 >= 0 {
        let dt = 1 / s.sampleRate
        let g0 = fade.gain(at: t0)
        let g1 = fade.gain(at: t0 + Double(frames - 1) * dt)
        let inside = t0 + Double(frames) * dt > fade.start && t0 < fade.start + fade.length
        if inside || g0 != g1 {
            for i in 0..<frames {
                let g = fade.gain(at: t0 + Double(i) * dt)
                for c in 0..<nch { s.channelPtrs[c][i * stride] *= g }
            }
        } else if g0 != 1 {
            for c in 0..<nch { for i in 0..<frames { s.channelPtrs[c][i * stride] *= g0 } }
        }
    }

    if p.meter {
        var outE = 0.0
        var first = -1
        var lastI = -1
        for i in 0..<frames {
            var loud = false
            for c in 0..<nch {
                let x = s.channelPtrs[c][i * stride]
                outE += Double(x) * Double(x)
                if abs(x) > loudThreshold { loud = true }
            }
            if loud {
                if first < 0 { first = i }
                lastI = i
            }
        }
        let sr = s.sampleRate
        let (inSum, outSum, firstI, endI) = (inE, outE, first, lastI + 1)
        s.fx.meter.withLockIfAvailable { m in
            m.inEnergy += inSum
            m.outEnergy += outSum
            if t0 >= 0, firstI >= 0 {
                if m.firstLoud == nil { m.firstLoud = t0 + Double(firstI) / sr }
                m.lastLoud = t0 + Double(endI) / sr
            }
        }
    }
}

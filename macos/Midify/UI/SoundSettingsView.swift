import SwiftUI

/// 설정 › 소리: 음량 평준화 · 곡 사이 공백 없애기 · 크로스페이드 · 이퀄라이저. 이 기기에만 저장 (Core/Sound.swift).
/// 문구는 웹 설정(apps/web/src/components/SoundSettings.tsx)과 같다
struct SoundSettingsSection: View {
    private var sound: SoundStore { SoundStore.shared }

    var body: some View {
        let s = sound.settings
        Section("소리") {
            Toggle(isOn: Binding(get: { s.normalize }, set: { sound.setNormalize($0) })) {
                Text("음량 평준화")
                Text("곡마다 소리 크기를 맞춰요. 유난히 큰 곡을 줄여요")
            }
            .accessibilityIdentifier("settings-normalize")

            Toggle(isOn: Binding(get: { s.gapless }, set: { sound.setGapless($0) })) {
                Text("곡 사이 공백 없애기")
                Text("곡 끝·시작의 무음을 건너뛰고 바로 이어요")
            }
            .accessibilityIdentifier("settings-gapless")

            LabeledContent {
                HStack(spacing: 10) {
                    Slider(value: Binding(get: { Double(s.crossfade) }, set: { sound.setCrossfade(Int($0.rounded())) }),
                           in: 0...Double(Sound.crossfadeMax), step: 1)
                        .frame(width: 160)
                        .accessibilityLabel("크로스페이드 길이")
                    Text(s.crossfade > 0 ? "\(s.crossfade)초" : "끔")
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .frame(width: 34, alignment: .trailing)
                }
            } label: {
                Text("크로스페이드")
                Text("곡이 끝날 때 다음 곡과 겹쳐서 넘어가요")
            }

            VStack(alignment: .leading, spacing: 12) {
                LabeledContent {
                    Picker("이퀄라이저 프리셋", selection: Binding(get: { s.eq.preset }, set: { sound.setEqPreset($0) })) {
                        ForEach(Sound.presets, id: \.id) { p in Text(p.name).tag(p.id) }
                        if s.eq.preset == "custom" { Text("사용자 지정").tag("custom") }
                    }
                    .labelsHidden()
                    .fixedSize()
                } label: {
                    Text("이퀄라이저")
                    Text("이 기기에서만 적용돼요")
                }
                HStack(spacing: 0) {
                    ForEach(Array(Sound.bands.enumerated()), id: \.offset) { i, band in
                        let g = s.eq.gains[safe: i] ?? 0
                        VStack(spacing: 6) {
                            Text(g > 0 ? "+\(Int(g))" : "\(Int(g))")
                                .font(.caption).monospacedDigit().foregroundStyle(.secondary)
                            EqSlider(value: g, range: Sound.eqMaxDb) { sound.setEqGain(i, $0) }
                                .accessibilityLabel("\(band.label)Hz")
                            Text(band.label).font(.caption).foregroundStyle(.tertiary)
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
                .padding(.vertical, 4)
            }
        }
    }
}

/// 이퀄라이저 밴드 하나: 세로 막대 (가운데 0dB, 위로 키우고 아래로 줄인다). 끌면 1dB씩, VoiceOver는 위·아래로 조절
private struct EqSlider: View {
    let value: Double
    let range: Double
    let onChange: (Double) -> Void
    private let height: CGFloat = 120
    private let knob: CGFloat = 14

    var body: some View {
        GeometryReader { geo in
            let h = geo.size.height - knob
            let y = { (v: Double) in knob / 2 + h * CGFloat((range - v) / (2 * range)) } // 값 → 세로 자리
            let mid = y(0), cur = y(value)
            ZStack(alignment: .top) {
                Capsule().fill(Theme.chipHover).frame(width: 4).padding(.vertical, knob / 2)
                Rectangle().fill(Theme.dim.opacity(0.6)).frame(width: 12, height: 1).offset(y: mid - 0.5)
                Capsule().fill(Theme.accentStrong).frame(width: 4, height: max(abs(cur - mid), 0)).offset(y: min(cur, mid))
                Circle().fill(Theme.fg).frame(width: knob, height: knob).shadow(radius: 1, y: 0.5).offset(y: cur - knob / 2)
            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .top)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { g in
                let v = range - Double((g.location.y - knob / 2) / h) * 2 * range
                let snapped = min(range, max(-range, v.rounded()))
                if snapped != value { onChange(snapped) }
            })
        }
        .frame(width: 28, height: height)
        .accessibilityElement()
        .accessibilityValue("\(Int(value))dB")
        .accessibilityAdjustableAction { dir in
            switch dir {
            case .increment: onChange(min(range, value + 1))
            case .decrement: onChange(max(-range, value - 1))
            @unknown default: break
            }
        }
    }
}

import CoreImage.CIFilterBuiltins
import SwiftUI

/// 로그인 전 첫 화면 — 웹 랜딩(apps/web/src/routes/Login.tsx · landing.css)과 같은 그림:
/// 잉크 바탕 위 오로라, 오른쪽 위에 걸친 레코드판(라임 라벨이 돈다), 필름 그레인, 큰 세리프 워드마크,
/// 유리 카드 로그인, 아래로 흐르는 분위기 띠. 가입은 없고 관리자가 만든 아이디로만 들어온다.
/// 맥 앱은 서버 주소도 여기서 정한다 (카드 아래 SERVER 줄).
/// 아이디·비밀번호 대신 QR로도 들어온다 (Steam처럼: 휴대폰 앱 '나 → PC 로그인'이 승인)
struct LoginView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var server = Settings.serverURL.absoluteString
    @State private var username = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var editingServer = false
    @State private var shakes: CGFloat = 0
    @State private var shown = false
    @State private var hoverGo = false
    @State private var pointer: CGPoint = .zero // -1…1, 레코드판·오로라 시차
    @State private var spin = Spin()
    @State private var irisCenter: CGPoint = .zero
    @State private var irisOpen = false
    @State private var mode: Mode = .password
    /// 띄워 둔 QR (아이디·비밀번호로 갔다 와도 아직 유효하면 그대로)
    @State private var qrSession: QrSession?
    @FocusState private var focus: Field?

    private enum Field { case server, username, password }
    /// 아이디·비밀번호 / QR
    private enum Mode { case password, qr }

    var body: some View {
        GeometryReader { geo in
            let size = geo.size
            ZStack {
                Brand.ink
                AuraView(size: size, paused: reduceMotion)
                    .offset(x: -pointer.x * 0.016 * max(size.width, size.height), y: -pointer.y * 0.012 * max(size.width, size.height))
                vinyl(size)
                GrainView(paused: reduceMotion)
                vignette
                content.frame(width: size.width, height: size.height)
                iris(size)
            }
            .coordinateSpace(.named("login"))
            .clipped()
            .onContinuousHover(coordinateSpace: .local) { phase in
                guard !reduceMotion else { return }
                if case .active(let p) = phase {
                    withAnimation(.spring(duration: 0.9)) {
                        pointer = CGPoint(x: p.x / max(size.width, 1) * 2 - 1, y: p.y / max(size.height, 1) * 2 - 1)
                    }
                }
            }
        }
        .foregroundStyle(Brand.cream)
        .environment(\.colorScheme, .dark)
        .onAppear {
            focus = username.isEmpty ? .username : .password
            editingServer = URL(string: server)?.host == nil
            shown = true
            if E2E.enabled { E2E.loginMode = { qr in mode = qr ? .qr : .password } }
        }
        .onDisappear { E2E.loginMode = nil }
        .onChange(of: username) { spin.boost(reduceMotion) }
        .onChange(of: password) { spin.boost(reduceMotion) }
    }

    // MARK: - 배경

    private func vinyl(_ size: CGSize) -> some View {
        // 웹: width min(112vh, 1100px), right -14vw, top -38vh
        let d = min(size.height * 1.12, 1100)
        let vmax = max(size.width, size.height)
        return VinylView(diameter: d, spin: spin, paused: reduceMotion)
            .position(x: size.width * 1.14 - d / 2, y: -size.height * 0.38 + d / 2)
            .offset(x: pointer.x * 0.014 * vmax, y: pointer.y * 0.011 * vmax)
            .opacity(shown ? 1 : 0)
            .scaleEffect(shown || reduceMotion ? 1 : 0.94)
            .animation(.easeOut(duration: 1.6), value: shown)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private var vignette: some View {
        ZStack {
            EllipticalGradient(stops: [.init(color: .clear, location: 0.35), .init(color: .black.opacity(0.55), location: 1)],
                               center: UnitPoint(x: 0.3, y: 0.4), startRadiusFraction: 0, endRadiusFraction: 1.05)
            LinearGradient(stops: [.init(color: Brand.ink.opacity(0.55), location: 0), .init(color: .clear, location: 0.28)],
                           startPoint: .top, endPoint: .bottom)
        }
        .allowsHitTesting(false)
    }

    /// 들어가기에 성공하면 버튼에서부터 잉크가 번져 화면을 덮고 앱으로 넘어간다 (웹 .iris)
    private func iris(_ size: CGSize) -> some View {
        let r = hypot(size.width, size.height) * 1.1
        return Brand.ink
            .mask {
                Circle()
                    .frame(width: irisOpen ? r * 2 : 0, height: irisOpen ? r * 2 : 0)
                    .position(irisCenter)
            }
            .allowsHitTesting(false)
    }

    // MARK: - 글자와 카드

    private var content: some View {
        VStack(spacing: 0) {
            topBar
                .padding(.horizontal, 40).padding(.top, 34)
                .reveal(shown, delay: 0.1, rise: false, reduce: reduceMotion)
            HStack(alignment: .bottom, spacing: 40) {
                hero
                    .frame(maxHeight: .infinity, alignment: .center)
                card
                    .frame(width: 380)
                    .reveal(shown, delay: 1.25, reduce: reduceMotion)
            }
            .padding(.horizontal, 40).padding(.bottom, 40)
            Marquee(paused: reduceMotion)
                .reveal(shown, delay: 1.6, rise: false, reduce: reduceMotion)
        }
    }

    private var topBar: some View {
        HStack {
            HStack(spacing: 10) {
                LiveDot(paused: reduceMotion)
                Mono("Private listening club").foregroundStyle(Brand.cream.opacity(0.8))
            }
            Spacer()
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                HStack(spacing: 6) {
                    Mono(Self.city).foregroundStyle(Brand.cream.opacity(0.55))
                    Mono(Self.clock.string(from: ctx.date)).foregroundStyle(Brand.cream.opacity(0.85))
                }
            }
        }
        // 창 왼쪽 위 신호등 단추와 겹치지 않게
        .padding(.leading, 56)
    }

    /// 오른쪽 위 시계: 이 맥의 시간대와 그 도시 이름 ('Asia/Seoul' → 'Seoul')
    private static let city = TimeZone.current.identifier.split(separator: "/").last.map { $0.replacingOccurrences(of: "_", with: " ") } ?? "Local"
    private static let clock: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "HH:mm"
        return f
    }()

    private var hero: some View {
        GeometryReader { g in
            // 웹: clamp(132px, 15.5vw, 290px) — 창 폭이 아니라 이 칸 폭으로 맞춘다
            let wm = min(max(g.size.width * 0.3, 120), 250)
            VStack(alignment: .leading, spacing: 0) {
                Mono("No.01 — invite only").foregroundStyle(Brand.cream.opacity(0.55))
                    .padding(.bottom, 24)
                    .reveal(shown, delay: 0.2, rise: false, reduce: reduceMotion)
                Wordmark(size: wm, shown: shown, reduce: reduceMotion)
                Text("우리끼리 듣는 음악.")
                    .font(.pd(28, .semibold)).tracking(-0.5)
                    .padding(.top, 30)
                    .reveal(shown, delay: 1.05, reduce: reduceMotion)
                Text("광고도, 남의 취향도 없이. 친구가 만들어 준 아이디로 들어오세요.")
                    .font(.pd(15)).lineSpacing(4).foregroundStyle(Brand.cream.opacity(0.55))
                    .frame(maxWidth: 352, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
                    .reveal(shown, delay: 1.15, reduce: reduceMotion)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
        .frame(minWidth: 360)
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center) {
                Text("Sign in").font(.serif(30, italic: true))
                Spacer()
                modeToggle
            }
            .padding(.bottom, 18)

            if mode == .qr {
                QrPanel(server: server, session: $qrSession) { s, url, token in
                    await store.enter(server: s, url: url, token: token) {
                        guard !reduceMotion else { return }
                        withAnimation(.timingCurve(0.7, 0, 0.2, 1, duration: 0.75)) { irisOpen = true }
                        try? await Task.sleep(for: .milliseconds(760))
                    }
                }
                // 승인되면 잉크가 QR에서부터 번진다
                .onGeometryChange(for: CGPoint.self) { g in
                    let f = g.frame(in: .named("login"))
                    return CGPoint(x: f.midX, y: f.midY)
                } action: { irisCenter = $0 }
                serverRow.padding(.top, 16)
            } else {
                passwordForm
            }
        }
        .padding(26)
        .background {
            RoundedRectangle(cornerRadius: 28)
                .fill(.ultraThinMaterial)
                .overlay(RoundedRectangle(cornerRadius: 28).fill(LinearGradient(
                    colors: [Color(red: 28 / 255, green: 28 / 255, blue: 33 / 255).opacity(0.78), Color(red: 12 / 255, green: 12 / 255, blue: 15 / 255).opacity(0.66)],
                    startPoint: .topLeading, endPoint: .bottomTrailing)))
                .overlay(RoundedRectangle(cornerRadius: 28).strokeBorder(.white.opacity(0.1)))
                .shadow(color: .black.opacity(0.45), radius: 40, y: 30)
        }
        .modifier(Shake(animatableData: shakes))
    }

    /// 카드 머리 오른쪽: 아이디·비밀번호 ↔ QR
    private var modeToggle: some View {
        HStack(spacing: 2) {
            ForEach([Mode.password, .qr], id: \.self) { m in
                Button {
                    error = nil
                    withAnimation(.easeOut(duration: 0.2)) { mode = m }
                    focus = m == .password ? (username.isEmpty ? .username : .password) : nil
                } label: {
                    Mono(m == .qr ? "QR" : "ID · PW")
                        .foregroundStyle(Brand.cream.opacity(mode == m ? 1 : 0.45))
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(Capsule().fill(Brand.cream.opacity(mode == m ? 0.15 : 0)))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(mode == m ? .isSelected : [])
                .accessibilityLabel(m == .qr ? "QR로 로그인" : "아이디·비밀번호로 로그인")
                .accessibilityIdentifier(m == .qr ? "login-mode-qr" : "login-mode-password")
            }
        }
        .padding(2)
        .background(Capsule().fill(Brand.cream.opacity(0.06)))
    }

    private var passwordForm: some View {
        VStack(alignment: .leading, spacing: 0) {
            UnderlineField(label: String(localized: "아이디"), text: $username, secure: false, focused: focus == .username)
                .focused($focus, equals: .username)
                .onSubmit { focus = .password }
                .accessibilityIdentifier("login-username")
            UnderlineField(label: String(localized: "비밀번호"), text: $password, secure: true, focused: focus == .password)
                .focused($focus, equals: .password)
                .onSubmit(submit)
                .padding(.top, 16)
                .accessibilityIdentifier("login-password")

            if let error {
                Text(error).font(.pd(13)).foregroundStyle(Color(hex: 0xFF9A7A))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 14)
                    .accessibilityIdentifier("login-error")
            }

            Button(action: submit) {
                HStack(spacing: 8) {
                    if busy { ProgressView().controlSize(.small).tint(Brand.ink) }
                    Text(busy ? "확인하는 중…" : "들어가기").font(.pd(15, .semibold))
                    if !busy { Image(systemName: "arrow.right").font(.system(size: 13, weight: .semibold)).offset(x: hoverGo ? 3 : 0) }
                }
                .foregroundStyle(Brand.ink)
                .frame(maxWidth: .infinity).frame(height: 48)
                .background(Capsule().fill(hoverGo && canSubmit ? Brand.lime : Brand.cream))
                .opacity(canSubmit || busy ? 1 : 0.45)
                .contentShape(Capsule())
                .animation(.easeOut(duration: 0.2), value: hoverGo)
            }
            .buttonStyle(.plain)
            .disabled(!canSubmit)
            .onHover { hoverGo = $0 }
            .keyboardShortcut(.defaultAction)
            .padding(.top, 22)
            .onGeometryChange(for: CGPoint.self) { g in
                let f = g.frame(in: .named("login"))
                return CGPoint(x: f.midX, y: f.midY)
            } action: { irisCenter = $0 }
            .accessibilityIdentifier("login-submit")

            Text("계정이 없으면 midify를 운영하는 친구에게 만들어 달라고 하세요.")
                .font(.pd(12)).lineSpacing(3).foregroundStyle(Brand.cream.opacity(0.4))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 14)

            serverRow.padding(.top, 16)
        }
    }

    private var serverRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Rectangle().fill(Brand.cream.opacity(0.1)).frame(height: 1)
            HStack(spacing: 8) {
                Mono("Server").foregroundStyle(Brand.cream.opacity(0.4))
                if !editingServer {
                    Text(URL(string: server)?.host ?? server).font(.label(11.5)).foregroundStyle(Brand.cream.opacity(0.7)).lineLimit(1)
                }
                Spacer(minLength: 0)
                Button(editingServer ? "닫기" : "변경") {
                    editingServer.toggle()
                    focus = editingServer ? .server : mode == .qr ? nil : (username.isEmpty ? .username : .password)
                }
                .buttonStyle(.plain)
                .font(.pd(12, .medium))
                .foregroundStyle(Brand.cream.opacity(0.6))
                .accessibilityLabel(editingServer ? "서버 주소 닫기" : "서버 주소 변경")
            }
            .padding(.top, 4)
            if editingServer {
                TextField("https://music.example.com", text: $server)
                    .textFieldStyle(.plain)
                    .font(.label(12.5))
                    .focused($focus, equals: .server)
                    .onSubmit {
                        if mode == .qr { editingServer = false } else { focus = .username }
                    }
                    .padding(.horizontal, 12).frame(height: 34)
                    .background(RoundedRectangle(cornerRadius: 10).fill(.white.opacity(0.05)))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(focus == .server ? Brand.lime.opacity(0.8) : Brand.cream.opacity(0.15)))
                    .accessibilityLabel("서버 주소")
                    .accessibilityIdentifier("login-server")
            }
        }
    }

    private var canSubmit: Bool {
        !busy && !server.trimmingCharacters(in: .whitespaces).isEmpty && !username.trimmingCharacters(in: .whitespaces).isEmpty && !password.isEmpty
    }

    private func submit() {
        guard canSubmit else { return }
        busy = true
        error = nil
        spin.boost(reduceMotion)
        Task {
            let failure = await store.login(server: server, username: username.trimmingCharacters(in: .whitespaces), password: password) {
                guard !reduceMotion else { return }
                withAnimation(.timingCurve(0.7, 0, 0.2, 1, duration: 0.75)) { irisOpen = true }
                try? await Task.sleep(for: .milliseconds(760))
            }
            busy = false
            if let failure {
                error = failure.message
                password = ""
                if failure.server { editingServer = true }
                focus = .password
                if !reduceMotion { withAnimation(.linear(duration: 0.45)) { shakes += 1 } }
                AccessibilityNotification.Announcement(failure.message).post()
            }
        }
    }
}

// MARK: - QR로 로그인

/// QR로 로그인 (Steam처럼, 서버 routes/qr.ts · 웹 routes/Login.tsx QrPanel): QR·코드를 띄우고 휴대폰 승인을 기다린다.
/// 세션을 받는 열쇠(secret)는 여기만 갖고 QR엔 싣지 않는다. 2초마다 묻고, 승인되면 비밀번호 로그인과 같은 길로 들어간다
/// 띄워 둔 QR 하나. 탭을 오갈 때마다 새로 만들면 서버가 막으니(너무 잦으면 429) 아직 유효하면 다시 기다리기만
private struct QrSession {
    let server: String
    let code: String
    let secret: String
    let until: Date
    let image: CGImage?
}

private struct QrPanel: View {
    /// 로그인 화면의 서버 주소 칸 (고치는 중이면 다 쓸 때까지 기다렸다 새 QR)
    let server: String
    @Binding var session: QrSession?
    /// 휴대폰이 승인함: 서버 주소(입력한 글자 · URL)와 받은 토큰
    let onApproved: @MainActor (String, URL, String) async -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase: Phase = .loading
    @State private var code: String?
    @State private var image: CGImage?
    @State private var message: String?
    /// '새 QR 받기'를 누를 때마다 하나씩 (기다리기를 처음부터)
    @State private var round = 0

    private enum Phase { case loading, waiting, expired, error, approved }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                RoundedRectangle(cornerRadius: 18).fill(Brand.cream.opacity(0.06))
                if let image, phase != .error {
                    // 흰 바탕 + 바깥 여백(조용한 칸), 칸은 보간 없이 키운다 (흐리면 카메라가 못 읽는다)
                    Image(image, scale: 1, label: Text("PC 로그인 QR"))
                        .interpolation(.none)
                        .resizable()
                        .padding(14)
                        .background(RoundedRectangle(cornerRadius: 18).fill(.white))
                        .opacity(phase == .expired ? 0.15 : 1)
                        .accessibilityIdentifier("qr-image")
                } else if phase == .loading {
                    ProgressView().controlSize(.small).tint(Brand.cream)
                }
                if phase == .expired || phase == .error {
                    Button {
                        session = nil
                        round += 1
                    } label: {
                        Text("새 QR 받기").font(.pd(13, .semibold)).foregroundStyle(Brand.ink)
                            .padding(.horizontal, 16).padding(.vertical, 8)
                            .background(Capsule().fill(Brand.cream))
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("qr-renew")
                }
            }
            .frame(width: 200, height: 200)

            if let code, phase != .error {
                Text(verbatim: "\(code.prefix(4))-\(code.dropFirst(4))")
                    .font(.label(20)).tracking(5)
                    .padding(.top, 16)
                    .textSelection(.enabled)
                    .accessibilityLabel(code.map { String($0) }.joined(separator: " "))
                    .accessibilityIdentifier("qr-code")
            }
            Group {
                switch phase {
                case .expired: Text("QR이 만료됐어요")
                case .error: Text(message ?? String(localized: "QR을 만들지 못했어요"))
                default: Text("휴대폰의 midify 앱에서 '나' → 'PC 로그인'을 열고 이 QR을 찍거나 코드를 입력하세요")
                }
            }
            .font(.pd(13)).lineSpacing(3).multilineTextAlignment(.center)
            .foregroundStyle(phase == .error ? Color(hex: 0xFF9A7A) : Brand.cream.opacity(0.6))
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 12)
            if phase == .waiting || phase == .approved {
                HStack(spacing: 8) {
                    LiveDot(paused: reduceMotion)
                    Text("휴대폰에서 승인하길 기다리는 중…").font(.label(10.5)).tracking(1)
                }
                .foregroundStyle(Brand.cream.opacity(0.45))
                .padding(.top, 12)
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("qr-panel")
        .task(id: "\(server)#\(round)") { await run() }
    }

    private func run() async {
        guard let url = AppStore.loginServer(server) else {
            code = nil
            image = nil
            message = String(localized: "서버 주소를 확인해 주세요 (예: https://music.example.com)")
            phase = .error
            return
        }
        let api = APIClient(base: url, devUser: nil, token: nil)
        // 아직 유효한 QR이 있으면 그대로 다시 기다린다
        if let s = session, s.server == server, s.until > .now {
            show(s)
        } else {
            // 서버 주소를 고치는 중이면 다 쓸 때까지 (글자마다 새 QR을 만들면 서버가 막는다)
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            phase = .loading
            code = nil
            image = nil
            message = nil
            let start: QrStart
            do {
                start = try await api.qrStart()
            } catch {
                guard !Task.isCancelled else { return }
                if let e = error as? APIError, e.status != 0 { message = e.localizedDescription } else { message = String(localized: "서버에 연결할 수 없어요") }
                phase = .error
                return
            }
            guard !Task.isCancelled else { return }
            let s = QrSession(server: server, code: start.code, secret: start.secret, until: .now.addingTimeInterval(Double(start.expiresInSec)),
                              image: Self.qr(api.url("/pair/\(start.code)").absoluteString))
            session = s
            show(s)
        }
        guard let s = session else { return }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            if Date.now > s.until { return expire() }
            // 잠깐 못 붙으면 계속 기다린다
            guard let r = try? await api.qrPoll(secret: s.secret), !Task.isCancelled else { continue }
            switch r.status {
            case "approved":
                guard let token = r.token else { continue }
                phase = .approved
                session = nil
                // 들어가면 이 화면이 사라지며 기다리기가 취소된다: 들어가기는 따로 (취소가 번지지 않게)
                let typed = server
                Task { await onApproved(typed, url, token) }
                return
            case "gone": return expire()
            default: continue
            }
        }
    }

    private func show(_ s: QrSession) {
        code = s.code
        image = s.image
        message = nil
        phase = .waiting
    }

    private func expire() {
        session = nil
        phase = .expired
    }

    /// QR 그림 (흰 바탕 · 검은 칸, 오류 정정 M). 한 칸 = 1픽셀로 나오는 걸 여기서 미리 크게 키운다:
    /// 가까운 픽셀 그대로(흐리게 섞지 않고) 한 칸 = 16픽셀. 화면에선 이걸 조금 줄여 그리니 칸 경계가 또렷하다
    private static func qr(_ text: String) -> CGImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        f.correctionLevel = "M"
        guard let out = f.outputImage?.samplingNearest().transformed(by: CGAffineTransform(scaleX: 16, y: 16)) else { return nil }
        return CIContext().createCGImage(out, from: out.extent.integral)
    }
}

// MARK: - 조각들

/// 웹 .mono: 고정폭 · 대문자 · 넓은 자간
private struct Mono: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text.uppercased()).font(.label(10.5)).tracking(1.7)
    }
}

private struct LiveDot: View {
    var paused: Bool
    @State private var dim = false
    var body: some View {
        Circle().fill(Brand.lime)
            .frame(width: 7, height: 7)
            .shadow(color: Brand.lime, radius: 6)
            .opacity(dim ? 0.25 : 1)
            .onAppear {
                guard !paused else { return }
                withAnimation(.easeInOut(duration: 0.8).repeatForever(autoreverses: true)) { dim = true }
            }
            .accessibilityHidden(true)
    }
}

/// 한 글자씩 아래에서 올라오는 워드마크 + 마지막에 라임 점
private struct Wordmark: View {
    let size: CGFloat
    let shown: Bool
    let reduce: Bool
    var body: some View {
        HStack(alignment: .lastTextBaseline, spacing: 0) {
            ForEach(Array("midify".enumerated()), id: \.offset) { i, ch in
                Text(String(ch))
                    .font(.serif(size, italic: true))
                    .offset(y: shown || reduce ? 0 : size * 0.55)
                    .opacity(shown ? 1 : 0)
                    .animation(reduce ? .easeOut(duration: 0.3) : .spring(response: 0.9, dampingFraction: 0.78).delay(0.35 + Double(i) * 0.07), value: shown)
            }
            BrandDot(size: size)
                .scaleEffect(shown || reduce ? 1 : 0.01, anchor: .bottom)
                .animation(reduce ? .easeOut(duration: 0.3) : .spring(response: 0.5, dampingFraction: 0.55).delay(0.95), value: shown)
        }
        .tracking(-size * 0.02)
        .frame(height: size * 0.86, alignment: .bottom)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("midify")
        .accessibilityAddTraits(.isHeader)
    }
}

/// 아래 줄 · 비밀번호처럼 밑줄만 있는 입력칸. 포커스되면 라임 줄이 왼쪽에서 차오른다
private struct UnderlineField: View {
    let label: String
    @Binding var text: String
    let secure: Bool
    let focused: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Mono(label).foregroundStyle(Brand.cream.opacity(0.5))
            Group {
                if secure { SecureField("", text: $text) } else { TextField("", text: $text) }
            }
            .textFieldStyle(.plain)
            .font(.pd(17))
            .frame(height: 42)
            .accessibilityLabel(label)
            ZStack(alignment: .leading) {
                Rectangle().fill(Brand.cream.opacity(0.2)).frame(height: 1)
                Rectangle().fill(Brand.lime).frame(height: 1.5)
                    .scaleEffect(x: focused ? 1 : 0, anchor: .leading)
                    .animation(.easeOut(duration: 0.3), value: focused)
            }
        }
    }
}

/// 로그인에 실패하면 카드가 좌우로 떤다
private struct Shake: GeometryEffect {
    var animatableData: CGFloat
    func effectValue(size: CGSize) -> ProjectionTransform {
        let x = 9 * sin(animatableData * .pi * 6) * (1 - (animatableData - animatableData.rounded(.down)))
        return ProjectionTransform(CGAffineTransform(translationX: x, y: 0))
    }
}

private extension View {
    /// 첫 등장: delay 뒤에 흐릿하게 떠오른다 (웹 .r-fade / .r-rise)
    func reveal(_ shown: Bool, delay: Double, rise: Bool = true, reduce: Bool) -> some View {
        self
            .opacity(shown ? 1 : 0)
            .offset(y: shown || reduce || !rise ? 0 : 18)
            .animation(reduce ? .easeOut(duration: 0.3) : .easeOut(duration: 0.9).delay(delay), value: shown)
    }
}

/// 라벨이 도는 속도. 타이핑하면 잠깐 빨라진다 (웹 rev()) — 각도를 끊김 없이 이어 가려고 기준점을 옮긴다
final class Spin {
    private var base: Double = 0
    private var t0 = Date()
    private var rate: Double = Spin.normal
    private var settle: Task<Void, Never>?
    private static let normal = 360 / 4.2

    func angle(at d: Date) -> Double { (base + rate * d.timeIntervalSince(t0)).truncatingRemainder(dividingBy: 360) }

    private func set(_ r: Double) {
        let now = Date()
        base = angle(at: now)
        t0 = now
        rate = r
    }

    @MainActor func boost(_ reduce: Bool) {
        guard !reduce else { return }
        set(Spin.normal * 3.2)
        settle?.cancel()
        settle = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(650))
            guard !Task.isCancelled else { return }
            self?.set(Spin.normal)
        }
    }
}

/// 레코드판: 홈(그루브) · 띠 · 고정 반사광 + 도는 라임 라벨
private struct VinylView: View {
    let diameter: CGFloat
    let spin: Spin
    let paused: Bool

    var body: some View {
        let d = diameter
        ZStack {
            Canvas { ctx, size in
                let c = CGPoint(x: size.width / 2, y: size.height / 2)
                let R = min(size.width, size.height) / 2
                func ring(_ r: CGFloat, _ color: Color, _ w: CGFloat) {
                    ctx.stroke(Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2)), with: .color(color), lineWidth: w)
                }
                ctx.fill(Path(ellipseIn: CGRect(x: 0, y: 0, width: size.width, height: size.height)), with: .color(Color(hex: 0x0E0E12)))
                var r = R * 0.33
                while r < R - 1 {
                    ring(r, Color(hex: 0x17171C), 1.4)
                    r += 3
                }
                ring(R * 0.478, .white.opacity(0.1), max(1, R * 0.004))
                ring(R * 0.67, .black.opacity(0.5), max(1, R * 0.008))
                ring(R * 0.992, .black.opacity(0.45), max(1, R * 0.008))
            }
            // 판은 돌아도 빛은 그대로
            AngularGradient(stops: [
                .init(color: .clear, location: 0), .init(color: .clear, location: 0.06),
                .init(color: .white.opacity(0.13), location: 0.11),
                .init(color: .clear, location: 0.17), .init(color: .clear, location: 0.48),
                .init(color: Color(red: 1, green: 196 / 255, blue: 160 / 255).opacity(0.1), location: 0.59),
                .init(color: .clear, location: 0.66), .init(color: .clear, location: 1),
            ], center: .center, startAngle: .degrees(-60), endAngle: .degrees(300))
            .clipShape(Circle())
            .blendMode(.screen)

            TimelineView(.animation(paused: paused)) { ctx in
                RecordLabel(diameter: d * 0.33)
                    .rotationEffect(.degrees(paused ? 0 : spin.angle(at: ctx.date)))
            }
        }
        .frame(width: d, height: d)
        .overlay(Circle().strokeBorder(.white.opacity(0.05)))
        .compositingGroup()
        .shadow(color: .black.opacity(0.65), radius: 70, y: 50)
    }

    /// 라임 라벨: 둘레 글자 + "m." + 가운데 구멍
    private struct RecordLabel: View {
        let diameter: CGFloat
        private static let ring = Array("MIDIFY. · PRIVATE LISTENING CLUB · SIDE A · 33⅓ RPM · ")

        var body: some View {
            let L = diameter
            let k = L / 200 // 웹 SVG viewBox 200 기준
            ZStack {
                Circle().fill(RadialGradient(stops: [
                    .init(color: Color(hex: 0xE8FF7A), location: 0),
                    .init(color: Brand.lime, location: 0.45),
                    .init(color: Color(hex: 0xB9E01D), location: 1),
                ], center: UnitPoint(x: 0.35, y: 0.3), startRadius: 0, endRadius: L * 0.75))
                Canvas { ctx, size in
                    let c = CGPoint(x: size.width / 2, y: size.height / 2)
                    let n = Double(Self.ring.count)
                    for (i, ch) in Self.ring.enumerated() {
                        let a = Angle.degrees(180 + Double(i) * 360 / n)
                        var g = ctx
                        g.translateBy(x: c.x + 74 * k * CGFloat(cos(a.radians)), y: c.y + 74 * k * CGFloat(sin(a.radians)))
                        g.rotate(by: a + .degrees(90))
                        g.draw(Text(String(ch)).font(.system(size: 12.5 * k, weight: .medium, design: .monospaced)).foregroundStyle(Brand.ink), at: .zero)
                    }
                }
                Text("m.").font(.serif(30 * k, italic: true)).foregroundStyle(Brand.ink)
                    .offset(y: -38 * k)
                Circle().fill(Brand.ink).frame(width: L * 0.07, height: L * 0.07)
            }
            .frame(width: L, height: L)
        }
    }
}

/// 보라 · 주황 · 호박색 빛이 천천히 떠다닌다 (웹 .aura — 블러 대신 방사형 그라데이션)
private struct AuraView: View {
    let size: CGSize
    let paused: Bool

    /// 웹 .orb-* 값 (vmax 단위). center는 원 가운데 (화면 가장자리 기준)
    private struct Orb {
        let rgb: (Double, Double, Double)
        let a: Double, b: Double, mid: Double
        let d: CGFloat
        let center: (CGSize, CGFloat) -> CGPoint
        let period: Double, reverse: Bool
        let dx: CGFloat, dy: CGFloat, scale: CGFloat
    }

    private static let orbs: [Orb] = [
        Orb(rgb: (91, 59, 255), a: 0.78, b: 0.3, mid: 0.45, d: 0.95,
            center: { s, v in CGPoint(x: 0.055 * v, y: s.height + 0.145 * v) }, period: 26, reverse: false, dx: 0.12, dy: -0.07, scale: 1.08),
        Orb(rgb: (255, 79, 31), a: 0.72, b: 0.26, mid: 0.45, d: 0.9,
            center: { s, v in CGPoint(x: s.width - 0.01 * v, y: s.height + 0.19 * v) }, period: 31, reverse: false, dx: -0.1, dy: -0.09, scale: 1.12),
        Orb(rgb: (255, 181, 71), a: 0.5, b: 0.14, mid: 0.5, d: 0.62,
            center: { s, v in CGPoint(x: s.width * 0.18 + 0.31 * v, y: s.height + 0.17 * v) }, period: 22, reverse: false, dx: -0.14, dy: -0.04, scale: 0.9),
        Orb(rgb: (91, 59, 255), a: 0.32, b: 0, mid: 0.72, d: 0.7,
            center: { s, v in CGPoint(x: s.width - 0.05 * v, y: -0.13 * v) }, period: 34, reverse: true, dx: 0.12, dy: -0.07, scale: 1.08),
    ]

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: paused)) { ctx in
            let t: Double = paused ? 0 : ctx.date.timeIntervalSinceReferenceDate
            ZStack {
                ForEach(0..<Self.orbs.count, id: \.self) { i in
                    orbView(Self.orbs[i], t: t)
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func orbView(_ o: Orb, t: Double) -> some View {
        let v: CGFloat = max(size.width, size.height)
        // 웹 drift: ease-in-out alternate → 0…1 사이를 코사인으로 오간다
        let raw: Double = (1 - cos(t / o.period * .pi)) / 2
        let p = CGFloat(o.reverse ? 1 - raw : raw)
        let d: CGFloat = o.d * v
        let c = Color(red: o.rgb.0 / 255, green: o.rgb.1 / 255, blue: o.rgb.2 / 255)
        let stops: [Gradient.Stop] = [
            .init(color: c.opacity(o.a), location: 0),
            .init(color: c.opacity(o.b), location: o.mid),
            .init(color: c.opacity(0), location: 0.76),
        ]
        let scale: CGFloat = 1 + (o.scale - 1) * p
        return Circle()
            .fill(RadialGradient(stops: stops, center: .center, startRadius: 0, endRadius: d / 2))
            .frame(width: d, height: d)
            .scaleEffect(scale)
            .offset(x: o.dx * v * p, y: o.dy * v * p)
            .position(o.center(size, v))
    }
}

/// 필름 그레인: 작은 노이즈 타일을 깔고 0.18초마다 살짝 옮긴다 (웹 steps(5))
private struct GrainView: View {
    let paused: Bool
    private static let steps: [CGPoint] = [.init(x: 0, y: 0), .init(x: -46, y: -28), .init(x: -18, y: -74), .init(x: -88, y: -40), .init(x: -60, y: -96)]

    var body: some View {
        TimelineView(.periodic(from: .now, by: paused ? 3600 : 0.18)) { ctx in
            let i = paused ? 0 : Int(ctx.date.timeIntervalSinceReferenceDate / 0.18) % Self.steps.count
            GeometryReader { g in
                Image("Grain")
                    .resizable(resizingMode: .tile)
                    .frame(width: g.size.width + 128, height: g.size.height + 128)
                    .offset(x: Self.steps[i].x, y: Self.steps[i].y)
            }
        }
        .opacity(0.075)
        .clipped()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// 아래로 흐르는 분위기 띠 (웹 .marquee)
private struct Marquee: View {
    let paused: Bool
    @State private var width: CGFloat = 0
    /// 영어 말은 어느 언어에서나 그대로
    private static let moods = [
        "late-night drive", String(localized: "새벽 두 시"), "on repeat", String(localized: "비 오는 창가"), "after hours", String(localized: "출근길"),
        "side A", String(localized: "같이 듣자"), "slow dance", String(localized: "한강 산책"), String(localized: "일요일 오후"),
    ]

    var body: some View {
        VStack(spacing: 0) {
            Rectangle().fill(Brand.cream.opacity(0.1)).frame(height: 1)
            // 띠 길이가 화면 레이아웃을 밀지 않게: 높이만 정한 빈 칸 위에 얹어서 흘린다
            Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: 60)
                .overlay(alignment: .leading) {
                    TimelineView(.animation(minimumInterval: 1 / 60, paused: paused)) { ctx in
                        let x = paused || width == 0 ? 0 : -CGFloat((ctx.date.timeIntervalSinceReferenceDate * 42).truncatingRemainder(dividingBy: Double(width)))
                        HStack(spacing: 0) {
                            strip.onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
                            strip
                        }
                        .fixedSize()
                        .offset(x: x)
                    }
                }
                .clipped()
        }
        .accessibilityHidden(true)
    }

    private var strip: some View {
        HStack(spacing: 24) {
            ForEach(Self.moods, id: \.self) { m in
                HStack(spacing: 24) {
                    Text(m).font(.serif(28, italic: true)).foregroundStyle(Brand.cream.opacity(0.45))
                    Circle().fill(Brand.lime).frame(width: 6, height: 6)
                }
            }
        }
        .padding(.trailing, 24)
    }
}

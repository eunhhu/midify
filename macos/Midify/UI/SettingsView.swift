import SwiftUI

struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var name: String?
    @State private var server = UserDefaults.standard.string(forKey: Settings.serverKey) ?? Settings.defaultServer
    @State private var devUsers: [DevUser] = []
    @State private var newUser = ""
    @State private var changingPassword = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle("설정")
                VStack(alignment: .leading, spacing: 0) {
                    if store.hasSession {
                        row {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("계정").font(.pd(15, .medium))
                                Text("\(store.me?.identity ?? "")로 로그인함 · \(Settings.serverURL.host ?? "")").font(.pd(13)).foregroundStyle(Theme.faint)
                            }
                        } control: {
                            Button("로그아웃") {
                                Task {
                                    if await store.askConfirm("로그아웃할까요?", message: "다시 들어오려면 아이디와 비밀번호가 필요해요.", confirm: "로그아웃") {
                                        await store.logout()
                                    }
                                }
                            }
                            .buttonStyle(ChipStyle())
                            .accessibilityIdentifier("settings-logout")
                        }
                        row {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("비밀번호").font(.pd(15, .medium))
                                Text("바꾸면 다른 기기는 모두 로그아웃돼요").font(.pd(13)).foregroundStyle(Theme.faint)
                            }
                        } control: {
                            if !changingPassword {
                                Button("변경") { changingPassword = true }
                                    .buttonStyle(ChipStyle())
                                    .accessibilityIdentifier("settings-password")
                            }
                        }
                        if changingPassword {
                            PasswordForm { changingPassword = false }
                        }
                    }
                    if store.me?.admin == true {
                        row {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("계정 관리").font(.pd(15, .medium))
                                Text("친구에게 아이디·비밀번호 발급, 재발급, 삭제").font(.pd(13)).foregroundStyle(Theme.faint)
                            }
                        } control: {
                            Button("열기") { store.go(.admin) }.buttonStyle(ChipStyle())
                        }
                    }
                    row {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("이름").font(.pd(15, .medium))
                            Text(store.me?.identity ?? "").font(.pd(13)).foregroundStyle(Theme.faint)
                        }
                    } control: {
                        HStack(spacing: 8) {
                            field(Binding(get: { name ?? store.me?.name ?? "" }, set: { name = $0 }), width: 160) { save() }
                            if let n = name, n != store.me?.name, !n.trimmingCharacters(in: .whitespaces).isEmpty {
                                Button("저장") { save() }.buttonStyle(SolidButton())
                            }
                        }
                    }

                    row {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("자동 재생").font(.pd(15, .medium))
                            Text("큐가 끝나갈 때 어울리는 곡을 이어서 틀어요").font(.pd(13)).foregroundStyle(Theme.faint)
                        }
                    } control: {
                        Toggle("", isOn: Binding(get: { store.me?.settings.autoplay ?? true }, set: { v in Task { await store.updateMe(autoplay: v) } }))
                            .toggleStyle(.switch).tint(Theme.accentStrong).labelsHidden()
                    }

                    row {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("홈 차트 국가").font(.pd(15, .medium))
                            Text("홈과 추천에 쓰는 인기 차트").font(.pd(13)).foregroundStyle(Theme.faint)
                        }
                    } control: {
                        Picker("", selection: Binding(get: { store.me?.settings.chartCountry ?? "kr" }, set: { v in Task { await store.updateMe(chartCountry: v) } })) {
                            ForEach(COUNTRIES, id: \.code) { c in Text("\(c.flag) \(c.name)").tag(c.code) }
                        }
                        .labelsHidden().frame(width: 140)
                    }

                    // 네이티브 앱만: 라이브 표시
                    row {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("메뉴바에 곡 정보").font(.pd(15, .medium))
                            Text("메뉴바에 아트 · 제목 · 남은 시간 · 진행 막대를 실시간으로").font(.pd(13)).foregroundStyle(Theme.faint)
                        }
                    } control: {
                        Toggle("", isOn: Binding(get: { store.liveMenuBar }, set: { store.liveMenuBar = $0 })).toggleStyle(.switch).tint(Theme.accentStrong).labelsHidden()
                    }
                    row {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("노치 플레이어").font(.pd(15, .medium))
                            Text("화면 위 가운데에 다이내믹 아일랜드처럼. 마우스를 올리면 커져요").font(.pd(13)).foregroundStyle(Theme.faint)
                        }
                    } control: {
                        Toggle("", isOn: Binding(get: { store.notchIsland }, set: { store.notchIsland = $0 })).toggleStyle(.switch).tint(Theme.accentStrong).labelsHidden()
                    }

                    // 네이티브 앱만: 자동 업데이트
                    row {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("업데이트").font(.pd(15, .medium))
                            Text(updateStatus).font(.pd(13)).foregroundStyle(updateFailed ? Theme.danger : Theme.faint)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } control: {
                        updateControl
                    }

                    // 네이티브 앱만: 접속할 서버
                    row {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("서버").font(.pd(15, .medium))
                            Text("midify 서버 주소 (집 컴퓨터)").font(.pd(13)).foregroundStyle(Theme.faint)
                        }
                    } control: {
                        field($server, width: 220) {
                            UserDefaults.standard.set(server.trimmingCharacters(in: .whitespaces), forKey: Settings.serverKey)
                            Task { await store.restart() } // 그 서버에 로그인 기록이 없으면 로그인 화면으로
                        }
                    }

                    if store.me?.dev == true { devBox }
                }
                .padding(.horizontal, 32)
            }
            // 넓은 창에선 가운데 한 줄로 (웹 설정과 같음)
            .frame(maxWidth: 744, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.bottom, 40)
        }
        .task(id: store.me?.identity) {
            if store.me?.dev == true { devUsers = (try? await APIClient.current.devUsers()) ?? [] }
        }
    }

    private var updateStatus: String {
        let u = store.updater
        let current = "v\(Updater.currentVersion)"
        switch u.phase {
        case .idle: return u.enabled ? "\(current) · 새 버전은 저절로 받아 뒀다가 앱을 끌 때 설치해요" : "\(current) · 개발 빌드라 자동 업데이트를 하지 않아요"
        case .checking: return "\(current) · 새 버전 확인 중…"
        case .upToDate: return "\(current) · 최신 버전이에요"
        case .downloading(let p): return "새 버전 받는 중… \(Int(p * 100))%"
        case .ready(let v): return "v\(v) 준비됨 · 앱을 끌 때 설치돼요"
        case .installing: return "설치하는 중…"
        case .manual(let v, let reason): return "새 버전 v\(v)이 있어요 · \(reason)"
        case .failed(let message): return message
        }
    }

    private var updateFailed: Bool {
        if case .failed = store.updater.phase { return true }
        return false
    }

    @ViewBuilder private var updateControl: some View {
        let u = store.updater
        switch u.phase {
        case .checking, .downloading, .installing:
            ProgressView().controlSize(.small)
        case .ready:
            Button("지금 다시 시작") { u.installNow() }.buttonStyle(ChipStyle()).accessibilityIdentifier("update-install")
        case .manual:
            Button("dmg 받기") { u.openDownload() }.buttonStyle(ChipStyle())
        default:
            Button("확인") { Task { await u.check(userInitiated: true) } }.buttonStyle(ChipStyle()).accessibilityIdentifier("update-check")
        }
    }

    private var devBox: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("개발: 사용자 바꾸기").font(.pd(15, .medium))
            Text("운영 서버에선 관리자가 발급한 아이디로 로그인해요. 개발 서버에선 쿠키로 친구 흉내.").font(.pd(13)).foregroundStyle(Theme.faint)
            FlowLayout(spacing: 8) {
                ForEach(devUsers) { u in
                    ChipButton(label: u.name, selected: u.identity == store.me?.identity) { Task { await store.switchUser(u.identity) } }
                }
                field($newUser, width: 128, placeholder: "새 사용자") {
                    let v = newUser
                    newUser = ""
                    Task { await store.switchUser(v) }
                }
            }
            .padding(.top, 12)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, style: StrokeStyle(lineWidth: 1, dash: [5, 4])))
        .padding(.top, 32)
    }

    private func save() {
        guard let n = name?.trimmingCharacters(in: .whitespaces), !n.isEmpty, n != store.me?.name else { return }
        Task {
            await store.updateMe(name: n)
            name = nil
        }
    }

    private func row<L: View, C: View>(@ViewBuilder _ label: () -> L, @ViewBuilder control: () -> C) -> some View {
        HStack(spacing: 16) {
            label()
            Spacer()
            control()
        }
        .padding(.vertical, 16)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
    }

    private func field(_ text: Binding<String>, width: CGFloat, placeholder: String = "", onSubmit: @escaping () -> Void) -> some View {
        TextField("", text: text, prompt: Text(placeholder).foregroundStyle(Theme.faint))
            .textFieldStyle(.plain)
            .font(.pd(14))
            .padding(.horizontal, 12).padding(.vertical, 6)
            .frame(width: width)
            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.raise))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
            .onSubmit(onSubmit)
    }
}

/// 내 비밀번호 바꾸기 (웹 설정 → 비밀번호와 같은 규칙·문구). 실패가 잦으면 서버가 로그인처럼 잠깐 막는다
private struct PasswordForm: View {
    @Environment(AppStore.self) private var store
    var done: () -> Void
    @State private var current = ""
    @State private var next = ""
    @State private var again = ""
    @State private var error: String?
    @State private var busy = false
    @FocusState private var focus: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            secure("지금 비밀번호", text: $current, index: 0)
            secure("새 비밀번호 (8자 이상)", text: $next, index: 1)
            secure("새 비밀번호 한 번 더", text: $again, index: 2)
            if let error {
                Text(error).font(.pd(13)).foregroundStyle(Color(hex: 0xFCA5A5)).accessibilityIdentifier("password-error")
            }
            HStack(spacing: 8) {
                Button(busy ? "바꾸는 중…" : "바꾸기") { submit() }
                    .buttonStyle(SolidButton())
                    .disabled(busy || current.isEmpty || next.isEmpty || again.isEmpty)
                    .accessibilityIdentifier("password-submit")
                Button("취소") { done() }.buttonStyle(ChipStyle())
            }
            .padding(.top, 4)
        }
        .padding(.vertical, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
        .onAppear { focus = 0 }
    }

    private func secure(_ label: String, text: Binding<String>, index: Int) -> some View {
        SecureField("", text: text, prompt: Text(label).foregroundStyle(Theme.faint))
            .textFieldStyle(.plain)
            .font(.pd(14))
            .focused($focus, equals: index)
            .onSubmit { if index < 2 { focus = index + 1 } else { submit() } }
            .padding(.horizontal, 12).frame(width: 300, height: 34)
            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.raise))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(focus == index ? Theme.accent : Theme.line))
    }

    private func submit() {
        guard !busy, !current.isEmpty else { return }
        if next.count < 8 { error = "새 비밀번호는 8자 이상으로 정해 주세요"; focus = 1; return }
        if next != again { error = "새 비밀번호가 서로 달라요"; focus = 2; return }
        busy = true
        error = nil
        Task {
            let message = await store.changePassword(current: current, next: next)
            busy = false
            if let message {
                error = message
                current = ""
                focus = 0
                return
            }
            store.toast("비밀번호를 바꿨어요. 다른 기기는 로그아웃됐어요")
            done()
        }
    }
}

struct SolidButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.pd(14, .semibold))
            .foregroundStyle(Theme.bg)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.fg))
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}

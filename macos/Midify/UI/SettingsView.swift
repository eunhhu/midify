import SwiftUI

/// 설정 창 (⌘,): 맥 기본 설정 창 모양 (묶은 목록 · 스위치 · 팝업). 내용과 문구는 웹 설정과 같다.
/// 메뉴 막대 앱 › 설정…, 사이드바 맨 아래 내 이름으로 연다
struct SettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var name = ""
    @State private var server = UserDefaults.standard.string(forKey: Settings.serverKey) ?? Settings.defaultServer
    @State private var devUsers: [DevUser] = []
    @State private var newUser = ""
    @State private var changingPassword = false
    @State private var passwordChanged = false
    @State private var showPasswordChanged = false
    @State private var confirmLogout = false
    @State private var confirmClear = false
    @FocusState private var nameFocused: Bool

    var body: some View {
        Form {
            if store.hasSession {
                Section("계정") {
                    LabeledContent("로그인") {
                        Text("\(store.me?.identity ?? "") · \(Settings.serverURL.host ?? "")").textSelection(.enabled)
                    }
                    LabeledContent {
                        Button("바꾸기…") { changingPassword = true }
                            .accessibilityIdentifier("settings-password")
                    } label: {
                        Text("비밀번호")
                        Text("바꾸면 다른 기기는 모두 로그아웃돼요")
                    }
                    if store.me?.admin == true {
                        LabeledContent {
                            Button("열기") {
                                store.showMainWindow()
                                store.go(.admin)
                            }
                        } label: {
                            Text("계정 관리")
                            Text("친구에게 아이디·비밀번호 발급, 재발급, 삭제")
                        }
                    }
                    LabeledContent {
                        Button("로그아웃…") { confirmLogout = true }
                            .accessibilityIdentifier("settings-logout")
                    } label: {
                        Text("로그아웃")
                        Text("다시 들어오려면 아이디와 비밀번호가 필요해요")
                    }
                }
            }

            Section("프로필") {
                TextField("이름", text: $name)
                    .focused($nameFocused)
                    .onSubmit(save)
                    .onChange(of: nameFocused) { _, focused in if !focused { save() } } // 맥 설정처럼 칸을 떠나면 저장
                    .accessibilityIdentifier("settings-name")
            }

            Section("오프라인 듣기") {
                let off = OfflineStore.shared
                let anything = !off.index.tracks.isEmpty || off.likesPinned || !off.index.playlists.isEmpty || !off.index.singles.isEmpty
                LabeledContent {
                    Button("모두 지우기…") { confirmClear = true }
                        .disabled(!anything)
                        .accessibilityIdentifier("settings-offline-clear")
                } label: {
                    Text("이 기기에 저장한 곡")
                    Text("\(off.index.tracks.count)곡 · \(fmtBytes(off.bytes))" + (off.syncing ? " · 받는 중" : "")
                         + (off.outbox.records.isEmpty ? "" : " · 올릴 재생 기록 \(off.outbox.records.count)개"))
                }
                Text("좋아요한 곡·플레이리스트 머리의 '오프라인 저장'이나 곡 메뉴로 저장해요. 인터넷이 끊기면 저장한 곡만으로 이어서 듣고, 들은 기록은 다시 연결될 때 올라가요.")
                    .font(.callout).foregroundStyle(.secondary)
            }

            Section("재생") {
                Toggle(isOn: Binding(get: { store.me?.settings.autoplay ?? true }, set: { v in Task { await store.updateMe(autoplay: v) } })) {
                    Text("자동 재생")
                    Text("큐가 끝나갈 때 어울리는 곡을 이어서 틀어요")
                }
                Picker(selection: Binding(get: { store.me?.settings.chartCountry ?? "kr" }, set: { v in Task { await store.updateMe(chartCountry: v) } })) {
                    ForEach(COUNTRIES, id: \.code) { c in Text("\(c.flag) \(c.name)").tag(c.code) }
                } label: {
                    Text("홈 차트 국가")
                    Text("홈과 추천에 쓰는 인기 차트")
                }
            }

            SoundSettingsSection()

            Section("검색") {
                Toggle(isOn: Binding(get: { store.youtubeSource }, set: { v in Task { await store.setYoutubeSource(v) } })) {
                    Text("YouTube 소스 사용")
                    Text("검색에 YouTube 영상도 곡으로 섞어 보여줘요. iTunes에 없는 곡도 듣고 담을 수 있어요. 목록엔 YouTube 뱃지가 붙고, 이름은 영상 제목에서 와요")
                }
                .accessibilityIdentifier("settings-youtube")
            }

            Section("메뉴 막대") {
                Toggle(isOn: Binding(get: { store.liveMenuBar }, set: { store.liveMenuBar = $0 })) {
                    Text("메뉴 막대에 곡 정보")
                    Text("아트 · 제목 · 남은 시간 · 진행 막대를 실시간으로")
                }
                Toggle(isOn: Binding(get: { store.notchIsland }, set: { store.notchIsland = $0 })) {
                    Text("노치 플레이어")
                    Text("화면 위 가운데에 다이내믹 아일랜드처럼. 마우스를 올리면 커져요")
                }
            }

            Section("업데이트") {
                LabeledContent {
                    updateControl
                } label: {
                    Text("v\(Updater.currentVersion)")
                    Text(updateStatus).foregroundStyle(updateFailed ? AnyShapeStyle(Theme.danger) : AnyShapeStyle(.secondary))
                }
            }

            Section {
                TextField("서버 주소", text: $server)
                    .onSubmit {
                        UserDefaults.standard.set(server.trimmingCharacters(in: .whitespaces), forKey: Settings.serverKey)
                        Task { await store.restart() } // 그 서버에 로그인 기록이 없으면 로그인 화면으로
                    }
            } header: {
                Text("서버")
            } footer: {
                Text("midify 서버 주소 (집 컴퓨터). 바꾸고 Return을 누르면 다시 접속해요")
            }

            if store.me?.dev == true {
                Section {
                    Picker("사용자", selection: Binding(get: { store.me?.identity ?? "" }, set: { v in Task { await store.switchUser(v) } })) {
                        ForEach(devUsers) { u in Text(u.name).tag(u.identity) }
                        if let me = store.me, !devUsers.contains(where: { $0.identity == me.identity }) { Text(me.name).tag(me.identity) }
                    }
                    TextField("새 사용자", text: $newUser)
                        .onSubmit {
                            let v = newUser
                            newUser = ""
                            Task { await store.switchUser(v) }
                        }
                } header: {
                    Text("개발: 사용자 바꾸기")
                } footer: {
                    Text("운영 서버에선 관리자가 발급한 아이디로 로그인해요. 개발 서버에선 쿠키로 친구 흉내.")
                }
            }
        }
        .formStyle(.grouped)
        .toggleStyle(.switch)
        .navigationTitle("설정")
        .frame(width: 540)
        .frame(minHeight: 480, idealHeight: 640)
        .preferredColorScheme(.dark) // 앱 전체와 같은 어두운 모양
        .tint(Theme.accentStrong)
        .onAppear { name = store.me?.name ?? "" }
        .onDisappear(perform: save) // Return 없이 창을 닫아도
        .onChange(of: store.me?.name) { name = store.me?.name ?? "" }
        .task(id: store.me?.identity) {
            if store.me?.dev == true { devUsers = (try? await APIClient.current.devUsers()) ?? [] }
        }
        // 바꿨다는 알림: 토스트는 메인 창에만 뜨니 알림창으로. 시트가 다 닫힌 뒤에 띄운다
        .sheet(isPresented: $changingPassword, onDismiss: {
            if passwordChanged { passwordChanged = false; showPasswordChanged = true }
        }) { PasswordSheet { passwordChanged = true } }
        .alert("비밀번호를 바꿨어요", isPresented: $showPasswordChanged) {
            Button("확인") {}
        } message: {
            Text("다른 기기는 모두 로그아웃됐어요.")
        }
        .alert("로그아웃할까요?", isPresented: $confirmLogout) {
            Button("취소", role: .cancel) {}
            Button("로그아웃", role: .destructive) { Task { await store.logout() } }
        } message: {
            Text("다시 들어오려면 아이디와 비밀번호가 필요해요." + (OfflineStore.shared.index.tracks.isEmpty ? "" : " 이 기기에 저장한 곡도 지워져요."))
        }
        .alert("이 기기에 저장한 곡을 모두 지울까요?", isPresented: $confirmClear) {
            Button("취소", role: .cancel) {}
            Button("모두 지우기", role: .destructive) {
                OfflineStore.shared.clearAll()
                store.toast("이 기기에 저장한 곡을 모두 지웠어요")
            }
        } message: {
            Text("\(OfflineStore.shared.index.tracks.count)곡 · \(fmtBytes(OfflineStore.shared.bytes)). 좋아요·플레이리스트 저장도 꺼져요.")
        }
    }

    private var updateStatus: String {
        let u = store.updater
        switch u.phase {
        case .idle: return u.enabled ? "새 버전은 저절로 받아 뒀다가 앱을 끌 때 설치해요" : "개발 빌드라 자동 업데이트를 하지 않아요"
        case .checking: return "새 버전 확인 중…"
        case .upToDate: return "최신 버전이에요"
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
            Button("지금 다시 시작") { u.installNow() }.accessibilityIdentifier("update-install")
        case .manual:
            Button("dmg 받기") { u.openDownload() }
        default:
            Button("확인") { Task { await u.check(userInitiated: true) } }.accessibilityIdentifier("update-check")
        }
    }

    private func save() {
        let n = name.trimmingCharacters(in: .whitespaces)
        guard !n.isEmpty, n != store.me?.name else { return }
        Task { await store.updateMe(name: n) }
    }
}

/// 내 비밀번호 바꾸기 (웹 설정 → 비밀번호와 같은 규칙·문구). 실패가 잦으면 서버가 로그인처럼 잠깐 막는다
private struct PasswordSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let onChanged: () -> Void
    @State private var current = ""
    @State private var next = ""
    @State private var again = ""
    @State private var error: String?
    @State private var busy = false
    @FocusState private var focus: Int?

    var body: some View {
        VStack(spacing: 0) {
            Form {
                Section {
                    SecureField("지금 비밀번호", text: $current).focused($focus, equals: 0).onSubmit { focus = 1 }
                    SecureField("새 비밀번호", text: $next, prompt: Text("8자 이상")).focused($focus, equals: 1).onSubmit { focus = 2 }
                    SecureField("한 번 더", text: $again).focused($focus, equals: 2).onSubmit(submit)
                } header: {
                    Text("비밀번호 바꾸기")
                } footer: {
                    if let error {
                        Text(error).foregroundStyle(Theme.danger).accessibilityIdentifier("password-error")
                    } else {
                        Text("바꾸면 다른 기기는 모두 로그아웃돼요")
                    }
                }
            }
            .formStyle(.grouped)
            HStack {
                Spacer()
                Button("취소", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button(busy ? "바꾸는 중…" : "바꾸기") { submit() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(busy || current.isEmpty || next.isEmpty || again.isEmpty)
                    .accessibilityIdentifier("password-submit")
            }
            .padding([.horizontal, .bottom], 20)
        }
        .frame(width: 420)
        .onAppear { focus = 0 }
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
            dismiss()
            onChanged()
        }
    }
}

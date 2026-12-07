import AppKit
import SwiftUI

/// 방금 발급한 계정 (지금 한 번만 보여준다). loginToken이 있으면 누르기만 하면 로그인되는 링크도 같이 보낸다
private struct IssuedAccount {
    let username: String
    let password: String
    let isNew: Bool
    let loginToken: String?

    /// 웹 주소/#login=토큰 (웹 lib/loginLink.ts와 같은 모양. # 뒤라 채팅 앱 미리보기가 먼저 써 버리지 않는다)
    var link: String? {
        guard let loginToken else { return nil }
        var origin = Settings.serverURL.absoluteString
        while origin.hasSuffix("/") { origin.removeLast() }
        return "\(origin)/#login=\(loginToken)"
    }

    /// 친구에게 보낼 글 (웹 계정 관리의 '복사해서 보내기'와 같은 내용)
    var message: String {
        var lines = ["midify 계정"]
        if let link {
            lines += ["바로 로그인: \(link)", "(7일 안에 한 번만 쓸 수 있어요. 아이폰은 홈 화면에 추가한 앱에서 아래 아이디·비밀번호로 로그인해요)", ""]
        }
        lines += ["주소: \(Settings.serverURL.absoluteString)", "아이디: \(username)", "비밀번호: \(password)"]
        return lines.joined(separator: "\n")
    }
}

/// 계정 관리 (관리자만): 친구에게 아이디·비밀번호 발급, 아이디 변경, 비밀번호 재발급, 삭제. 웹의 /admin과 같은 화면
struct AdminView: View {
    @Environment(AppStore.self) private var store
    @State private var users: [AdminUser] = []
    @State private var loaded = false
    @State private var username = ""
    @State private var name = ""
    @State private var busy = false
    @State private var formError: String?
    /// 방금 발급한 아이디·비밀번호·로그인 링크 (지금 한 번만 보여준다)
    @State private var issued: IssuedAccount?
    /// 아이디를 고치는 중인 계정 (한 번에 하나). 그 줄 아래에 입력칸이 열리고 안 되는 이유도 거기 보인다
    @State private var editingId: Int?
    @State private var draft = ""
    @State private var editError: String?
    @State private var saving = false
    @FocusState private var draftFocused: Bool

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 0) {
                PageTitle("계정 관리")
                VStack(alignment: .leading, spacing: 20) {
                    Text("친구에게 아이디와 비밀번호를 만들어 주세요. 비밀번호는 만들 때 한 번만 보여요. 잊어버리면 재발급하면 돼요.")
                        .font(.pd(14)).foregroundStyle(Theme.dim)

                    if let issued { issuedCard(issued) }
                    createForm
                    list
                }
                .padding(.horizontal, 32)
            }
            // 넓은 창에선 가운데 한 줄로 (웹 계정 관리와 같음)
            .frame(maxWidth: 824, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.bottom, 40)
        }
        .task { await load() }
        // 자동 점검(rename:아이디;새아이디): 그 줄의 입력칸을 열고 새 아이디로 저장 — 사람이 누르는 것과 같은 길
        .onAppear {
            guard E2E.enabled else { return }
            E2E.renameUser = { old, new in
                guard let u = users.first(where: { $0.identity == old }) else { return }
                startEdit(u)
                draft = new
                await saveIdentity(u)
            }
        }
        .onDisappear { E2E.renameUser = nil }
    }

    // MARK: - 발급

    private var createForm: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("새 계정").font(.pd(15, .semibold))
            HStack(spacing: 8) {
                input("아이디 (영문 소문자·숫자)", text: $username, width: 220)
                input("이름 (선택)", text: $name, width: 160)
                Button(action: create) {
                    HStack(spacing: 6) {
                        if busy { ProgressView().controlSize(.small).tint(Theme.bg) }
                        Text("발급")
                    }
                }
                .buttonStyle(SolidButton())
                .disabled(busy || username.trimmingCharacters(in: .whitespaces).isEmpty)
                .accessibilityIdentifier("admin-create")
            }
            if let formError { Text(formError).font(.pd(13)).foregroundStyle(Color(hex: 0xFCA5A5)) }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12).fill(Theme.panel))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.line))
    }

    private func issuedCard(_ i: IssuedAccount) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Image(systemName: "key.fill").foregroundStyle(Color(hex: 0xC6FF3D))
                Text(i.isNew ? "계정을 만들었어요" : "비밀번호를 새로 만들었어요").font(.pd(15, .semibold))
                Spacer()
                IconButton(systemName: "xmark", size: 26, icon: 11, help: "닫기") { issued = nil }
            }
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                GridRow {
                    Text("아이디").foregroundStyle(Theme.dim)
                    Text(i.username).font(.system(size: 15, weight: .semibold, design: .monospaced)).textSelection(.enabled)
                }
                GridRow {
                    Text("비밀번호").foregroundStyle(Theme.dim)
                    Text(i.password).font(.system(size: 15, weight: .semibold, design: .monospaced)).textSelection(.enabled)
                        .accessibilityIdentifier("admin-issued-password")
                }
                if let link = i.link {
                    GridRow(alignment: .firstTextBaseline) {
                        Text("로그인 링크").foregroundStyle(Theme.dim)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(link).font(.system(size: 13, design: .monospaced)).foregroundStyle(Theme.dim)
                                .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                                .accessibilityIdentifier("admin-issued-link")
                            Text("누르면 바로 로그인돼요 · 7일 안에 한 번").font(.pd(12)).foregroundStyle(Theme.faint)
                        }
                    }
                }
            }
            .font(.pd(14))
            HStack(spacing: 8) {
                Button("복사해서 보내기") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(i.message, forType: .string)
                    store.toast("복사했어요")
                }
                .buttonStyle(SolidButton())
                Text("이 창을 닫으면 다시 볼 수 없어요").font(.pd(12)).foregroundStyle(Theme.faint)
            }
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 12).fill(Color(hex: 0x1A2010)))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color(hex: 0xC6FF3D).opacity(0.35)))
    }

    // MARK: - 목록

    private var list: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("계정 \(users.count)개").font(.pd(15, .semibold)).padding(.bottom, 8)
            if !loaded {
                ProgressView().controlSize(.small).padding(.vertical, 16)
            }
            ForEach(users) { u in row(u) }
        }
    }

    private func row(_ u: AdminUser) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Text(String(u.name.prefix(1)).uppercased())
                    .font(.pd(14, .semibold))
                    .frame(width: 36, height: 36)
                    .background(Circle().fill(u.admin ? Theme.accentStrong.opacity(0.35) : Theme.raise))
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(u.name).font(.pd(15, .medium)).lineLimit(1)
                        if u.admin { badge("관리자", Theme.accent) }
                        if !u.hasPassword { badge("비밀번호 없음", Color(hex: 0xFBBF24)) }
                        if u.id == store.me?.id { badge("나", Theme.dim) }
                    }
                    Text("\(u.identity) · \(seen(u))").font(.pd(12)).foregroundStyle(Theme.faint).lineLimit(1)
                }
                Spacer(minLength: 8)
                Button("아이디 변경") { editingId == u.id ? cancelEdit() : startEdit(u) }
                    .buttonStyle(ChipStyle())
                    .accessibilityIdentifier("admin-rename")
                Button(u.hasPassword ? "비밀번호 재발급" : "비밀번호 발급") { Task { await reset(u) } }
                    .buttonStyle(ChipStyle())
                if u.id != store.me?.id {
                    Button("삭제") { Task { await remove(u) } }
                        .buttonStyle(ChipStyle(danger: true))
                }
            }
            if editingId == u.id { identityEditor(u) }
        }
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
    }

    /// 줄 아래에 여는 아이디 입력칸 (웹 계정 관리와 같음). 엔터로 저장, esc로 닫기
    private func identityEditor(_ u: AdminUser) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                TextField("", text: $draft, prompt: Text("새 아이디 (영문 소문자·숫자)").foregroundStyle(Theme.faint))
                    .textFieldStyle(.plain)
                    .font(.system(size: 14, design: .monospaced))
                    .padding(.horizontal, 12).frame(height: 34)
                    .frame(width: 240)
                    .background(RoundedRectangle(cornerRadius: 8).fill(Theme.raise))
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(editError == nil ? Theme.line : Color(hex: 0xFCA5A5).opacity(0.6)))
                    .focused($draftFocused)
                    .onSubmit { Task { await saveIdentity(u) } }
                    .onExitCommand(perform: cancelEdit)
                    .onChange(of: draft) { editError = nil }
                    .accessibilityLabel("\(u.name)의 새 아이디")
                    .accessibilityIdentifier("admin-rename-field")
                Button { Task { await saveIdentity(u) } } label: {
                    HStack(spacing: 6) {
                        if saving { ProgressView().controlSize(.small).tint(Theme.bg) }
                        Text("저장")
                    }
                }
                .buttonStyle(SolidButton())
                .disabled(saving || draft.trimmingCharacters(in: .whitespaces).isEmpty)
                .accessibilityIdentifier("admin-rename-save")
                Button("취소", action: cancelEdit)
                    .buttonStyle(.plain)
                    .font(.pd(14))
                    .foregroundStyle(Theme.dim)
                    .padding(.horizontal, 6)
            }
            if let editError {
                Text(editError).font(.pd(13)).foregroundStyle(Color(hex: 0xFCA5A5))
                    .accessibilityIdentifier("admin-rename-error")
            }
            Text("로그인돼 있는 기기는 그대로 쓸 수 있어요. 다음에 로그인할 때는 새 아이디로 해야 해요.")
                .font(.pd(12)).foregroundStyle(Theme.faint)
        }
        .padding(.leading, 48) // 동그라미(36) + 간격(12) 만큼 들여서 이름과 줄을 맞춘다
        .onAppear { draftFocused = true }
    }

    private func badge(_ text: String, _ color: Color) -> some View {
        Text(text).font(.pd(11, .semibold)).foregroundStyle(color)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Capsule().fill(color.opacity(0.14)))
    }

    private func seen(_ u: AdminUser) -> String {
        guard let s = u.lastSeenAt, let d = ISO8601DateFormatter.withFraction.date(from: s) ?? ISO8601DateFormatter().date(from: s) else {
            return "로그인된 기기 없음"
        }
        let f = RelativeDateTimeFormatter()
        f.locale = Locale(identifier: "ko_KR")
        return "마지막 접속 \(f.localizedString(for: d, relativeTo: Date())) · 기기 \(u.devices)대"
    }

    private func input(_ placeholder: String, text: Binding<String>, width: CGFloat) -> some View {
        TextField("", text: text, prompt: Text(placeholder).foregroundStyle(Theme.faint))
            .textFieldStyle(.plain)
            .font(.pd(14))
            .padding(.horizontal, 12).frame(height: 34)
            .frame(width: width)
            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.raise))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
            .onSubmit(create)
    }

    // MARK: - 동작

    private func load() async {
        do { users = try await APIClient.current.adminUsers() } catch { store.toastError(error) }
        loaded = true
    }

    private func create() {
        let id = username.trimmingCharacters(in: .whitespaces).lowercased()
        guard !id.isEmpty, !busy else { return }
        busy = true
        formError = nil
        Task {
            defer { busy = false }
            do {
                let r = try await APIClient.current.createUser(username: id, name: name.trimmingCharacters(in: .whitespaces).isEmpty ? nil : name)
                issued = IssuedAccount(username: r.user.identity, password: r.password, isNew: true, loginToken: r.loginToken)
                username = ""
                name = ""
                await load()
            } catch {
                formError = error.localizedDescription
            }
        }
    }

    private func startEdit(_ u: AdminUser) {
        editingId = u.id
        draft = u.identity
        editError = nil
    }

    private func cancelEdit() {
        editingId = nil
        editError = nil
    }

    /// 아이디 변경: 규칙·중복은 서버가 이유와 함께 거절한다 (입력칸 아래에 보여 준다)
    private func saveIdentity(_ u: AdminUser) async {
        guard !saving else { return }
        guard draft.trimmingCharacters(in: .whitespaces).lowercased() != u.identity else { return cancelEdit() }
        saving = true
        editError = nil
        defer { saving = false }
        do {
            let renamed = try await APIClient.current.renameUser(u.id, username: draft)
            editingId = nil
            store.toast("\(u.name)의 아이디를 바꿨어요: \(renamed.identity)")
            // 방금 발급한 카드가 이 사람이면 새 아이디로 (복사해서 보낼 때 예전 아이디가 가지 않게)
            if let i = issued, i.username == u.identity {
                issued = IssuedAccount(username: renamed.identity, password: i.password, isNew: i.isNew, loginToken: i.loginToken)
            }
            if u.id == store.me?.id { await store.loadMe() }
            await load()
        } catch {
            editError = error.localizedDescription
        }
    }

    private func reset(_ u: AdminUser) async {
        let ok = await store.askConfirm(
            "\(u.name)의 비밀번호를 새로 만들까요?",
            message: "지금 로그인돼 있는 기기는 모두 로그아웃돼요. 새 비밀번호를 알려줘야 다시 들어올 수 있어요.",
            confirm: "새로 만들기"
        )
        guard ok else { return }
        do {
            let r = try await APIClient.current.resetPassword(userId: u.id)
            issued = IssuedAccount(username: u.identity, password: r.password, isNew: false, loginToken: r.loginToken)
            await load()
        } catch { store.toastError(error) }
    }

    private func remove(_ u: AdminUser) async {
        let ok = await store.askConfirm(
            "\(u.name) 계정을 지울까요?",
            message: "큐·플레이리스트·좋아요·재생 기록이 모두 지워지고 되돌릴 수 없어요.",
            confirm: "삭제",
            danger: true
        )
        guard ok else { return }
        do {
            try await APIClient.current.deleteUser(u.id)
            store.toast("\(u.name) 계정을 지웠어요")
            if issued?.username == u.identity { issued = nil }
            await load()
        } catch { store.toastError(error) }
    }
}

extension ISO8601DateFormatter {
    /// 서버가 주는 2026-12-02T10:00:00.123Z 형식
    nonisolated(unsafe) static let withFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
}

/// 목록 줄의 작은 버튼
struct ChipStyle: ButtonStyle {
    var danger = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.pd(13, .medium))
            .foregroundStyle(danger ? Theme.danger : Theme.fg)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(Capsule().fill(configuration.isPressed ? Theme.chipHover : Theme.chip))
            .contentShape(Capsule())
    }
}

/// 채운 버튼 (관리 화면의 발급·저장)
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

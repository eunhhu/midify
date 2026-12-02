import AppKit
import AppleArchive
import CryptoKit
import Foundation
import Observation
import Security
import System

/// 자동 업데이트. 켜고 15초 뒤, 그다음 6시간마다 서버(GET /api/app/mac)의 빌드 번호를 제 것과 비교한다.
/// 새 빌드가 있으면 앱 묶음(Apple Archive)을 받아 확인한다:
///   1) 서명: 빌드 번호 + sha256을 배포하는 맥의 비밀 키로 서명한 것 (공개 키는 이 앱에 박혀 있다 — deploy/update-sign.swift)
///   2) 받은 파일의 크기·sha256
///   3) 푼 앱의 번들 ID·빌드 번호·코드 서명
/// 다 맞으면 준비해 두고, 앱을 끌 때 바꿔 끼운다 (음악을 끊지 않게). 설정·메뉴바의 '지금 다시 시작'으로 바로 할 수도 있다.
/// 스스로 바꿔 끼울 수 없는 자리(dmg 안에서 실행, 쓰기 권한 없음)면 dmg를 받으라고만 한다.
/// 받은 파일엔 격리 표시가 붙지 않으므로 업데이트 뒤엔 '그래도 열기'를 다시 묻지 않는다.
@MainActor
@Observable
final class Updater {
    enum Phase: Equatable {
        case idle
        case checking
        case upToDate
        case downloading(Double)
        /// 받아서 확인까지 끝남: 끌 때 설치 (또는 지금 다시 시작)
        case ready(version: String)
        case installing
        /// 새 버전이 있지만 여기선 스스로 못 바꾼다 → dmg 받기
        case manual(version: String, reason: String)
        case failed(String)
    }

    private(set) var phase: Phase = .idle
    private(set) var lastChecked: Date?
    /// 새 버전을 준비했을 때 (창에 알림)
    @ObservationIgnored var onReady: ((String) -> Void)?

    static let currentVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    static let currentBuild = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0
    /// 배포 빌드에만 있는 서명 확인용 공개 키. 없으면(개발 빌드) 자동으로 받지 않는다
    static let publicKey: Curve25519.Signing.PublicKey? = {
        guard let s = Bundle.main.object(forInfoDictionaryKey: "MidifyUpdateKey") as? String, !s.isEmpty,
              let raw = Data(base64Encoded: s) else { return nil }
        return try? Curve25519.Signing.PublicKey(rawRepresentation: raw)
    }()

    var enabled: Bool { Self.publicKey != nil }

    @ObservationIgnored private var staged: URL?
    @ObservationIgnored private var stagedBuild = 0
    @ObservationIgnored private var stagedVersion = ""
    /// 끌 때 바꿔 끼우기를 macOS가 막은 빌드 (저절로 한 확인에선 다시 받지 않고 안내만)
    private static let blockedKey = "midify.updateBlockedBuild"
    @ObservationIgnored private var dmgURL: URL?
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var progress: NSKeyValueObservation?

    /// ~/Library/Caches/<번들 ID>/Update
    nonisolated static var workDir: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appending(path: Bundle.main.bundleIdentifier ?? "dev.midify.app")
            .appending(path: "Update")
    }

    func start() {
        guard enabled, loop == nil else { return }
        try? FileManager.default.removeItem(at: Self.workDir) // 지난번에 받다 만 것
        loop = Task { [weak self] in
            try? await Task.sleep(for: .seconds(15))
            while !Task.isCancelled {
                await self?.check(userInitiated: false)
                try? await Task.sleep(for: .seconds(6 * 3600))
            }
        }
    }

    // MARK: - 확인 · 받기

    private struct Info: Decodable {
        struct Update: Decodable {
            let url: String
            let size: Int
            let sha256: String
            let signature: String
        }
        let url: String
        let version: String?
        let build: Int?
        let update: Update?
    }

    enum UpdateError: LocalizedError {
        case server, badSignature, badDownload, badApp
        var errorDescription: String? {
            switch self {
            case .server: "업데이트 정보를 받지 못했어요"
            case .badSignature: "서명이 맞지 않는 업데이트라 설치하지 않았어요"
            case .badDownload: "받은 파일이 손상됐어요. 잠시 후 다시 해 주세요"
            case .badApp: "받은 앱을 확인하지 못했어요"
            }
        }
    }

    func check(userInitiated: Bool) async {
        switch phase {
        case .checking, .downloading, .ready, .installing: return
        default: break
        }
        let before = phase
        phase = .checking
        do {
            let server = Settings.serverURL
            let (data, res) = try await URLSession.shared.data(from: server.appending(path: "api/app/mac"))
            guard (res as? HTTPURLResponse)?.statusCode == 200 else { throw UpdateError.server }
            let info = try JSONDecoder().decode(Info.self, from: data)
            lastChecked = Date()
            dmgURL = URL(string: info.url, relativeTo: server)?.absoluteURL
            guard let build = info.build, build > Self.currentBuild else {
                phase = .upToDate
                return
            }
            let version = info.version ?? "새 버전"
            guard let update = info.update, let key = Self.publicKey else {
                phase = .manual(version: version, reason: "dmg를 받아 응용 프로그램 폴더에 덮어 주세요")
                return
            }
            if let why = Self.cannotReplaceSelf {
                phase = .manual(version: version, reason: why)
                return
            }
            if userInitiated {
                UserDefaults.standard.removeObject(forKey: Self.blockedKey) // 직접 누르면 다시 해 본다 (권한을 켰을 수 있으니)
            } else if UserDefaults.standard.integer(forKey: Self.blockedKey) == build {
                phase = .manual(version: version, reason: Self.blockedReason)
                return
            }
            // 받기 전에 서명부터 (가짜 정보면 받지도 않는다)
            guard let sig = Data(base64Encoded: update.signature),
                  key.isValidSignature(sig, for: Self.message(build: build, sha256: update.sha256))
            else { throw UpdateError.badSignature }
            guard let url = URL(string: update.url, relativeTo: server)?.absoluteURL else { throw UpdateError.server }

            phase = .downloading(0)
            let archive: URL
            do {
                archive = try await download(url, build: build)
                progress = nil
            } catch {
                progress = nil
                throw error
            }
            let app = try await Task.detached {
                try Self.verify(archive, size: update.size, sha256: update.sha256)
                return try Self.extract(archive, build: build)
            }.value
            staged = app
            stagedBuild = build
            stagedVersion = version
            phase = .ready(version: version)
            onReady?(version)
        } catch {
            try? FileManager.default.removeItem(at: Self.workDir) // 받다 만 것·확인에 실패한 것
            // 저절로 한 확인이 실패하면 조용히 (다음에 다시). 직접 누른 확인만 알린다
            phase = userInitiated ? .failed(Self.describe(error)) : before
        }
    }

    /// 서명하는 내용 (deploy/update-sign.swift의 message와 같아야 한다)
    nonisolated static func message(build: Int, sha256: String) -> Data {
        Data("midify-update\n\(build)\n\(sha256)".utf8)
    }

    private func download(_ url: URL, build: Int) async throws -> URL {
        let dir = Self.workDir
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dest = dir.appending(path: "\(build).aar")
        return try await withCheckedThrowingContinuation { cont in
            let task = URLSession.shared.downloadTask(with: url) { tmp, res, error in
                // tmp는 이 블록이 끝나면 지워진다 → 여기서 옮긴다
                do {
                    if let error { throw error }
                    guard let tmp, (res as? HTTPURLResponse)?.statusCode == 200 else { throw UpdateError.server }
                    try? FileManager.default.removeItem(at: dest)
                    try FileManager.default.moveItem(at: tmp, to: dest)
                    cont.resume(returning: dest)
                } catch {
                    cont.resume(throwing: error)
                }
            }
            progress = task.progress.observe(\.fractionCompleted) { [weak self] p, _ in
                let f = p.fractionCompleted
                Task { @MainActor [weak self] in
                    if case .downloading = self?.phase { self?.phase = .downloading(f) }
                }
            }
            task.resume()
        }
    }

    private nonisolated static func verify(_ file: URL, size: Int, sha256: String) throws {
        let data = try Data(contentsOf: file, options: .mappedIfSafe)
        guard data.count == size else { throw UpdateError.badDownload }
        let hex = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard hex == sha256.lowercased() else { throw UpdateError.badDownload }
    }

    /// 묶음을 풀고 (Apple Archive 프레임워크) 안의 midify.app을 확인한다
    private nonisolated static func extract(_ archive: URL, build: Int) throws -> URL {
        let out = workDir.appending(path: "\(build)")
        try? FileManager.default.removeItem(at: out)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        try unarchive(archive, into: out)
        try? FileManager.default.removeItem(at: archive)

        let app = out.appending(path: "midify.app")
        guard let bundle = Bundle(url: app),
              bundle.bundleIdentifier == Bundle.main.bundleIdentifier,
              bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String == String(build)
        else { throw UpdateError.badApp }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode), nil) == errSecSuccess
        else { throw UpdateError.badApp }
        return app
    }

    private nonisolated static func unarchive(_ archive: URL, into dir: URL) throws {
        guard let file = ArchiveByteStream.fileStream(path: FilePath(archive.path), mode: .readOnly, options: [],
                                                      permissions: FilePermissions(rawValue: 0o644))
        else { throw UpdateError.badDownload }
        defer { try? file.close() }
        guard let decompress = ArchiveByteStream.decompressionStream(readingFrom: file) else { throw UpdateError.badDownload }
        defer { try? decompress.close() }
        guard let decode = ArchiveStream.decodeStream(readingFrom: decompress) else { throw UpdateError.badDownload }
        defer { try? decode.close() }
        guard let extract = ArchiveStream.extractStream(extractingTo: FilePath(dir.path), flags: [.ignoreOperationNotPermitted])
        else { throw UpdateError.badDownload }
        defer { try? extract.close() }
        _ = try ArchiveStream.process(readingFrom: decode, writingTo: extract)
    }

    // MARK: - 설치

    /// 스스로 바꿔 끼울 수 없는 이유 (없으면 nil)
    static var cannotReplaceSelf: String? {
        let app = Bundle.main.bundleURL
        if app.path.contains("/AppTranslocation/") || app.path.hasPrefix("/Volumes/") {
            return "midify를 응용 프로그램 폴더로 옮겨 열면 다음부터 저절로 업데이트돼요"
        }
        let parent = app.deletingLastPathComponent()
        if (try? parent.resourceValues(forKeys: [.volumeIsReadOnlyKey]))?.volumeIsReadOnly == true
            || !FileManager.default.isWritableFile(atPath: parent.path) {
            return "앱이 있는 폴더에 쓸 수 없어요. dmg를 받아 덮어 주세요"
        }
        return nil
    }

    /// 지금 바꿔 끼우고 새 앱으로 다시 시작
    func installNow() {
        guard case .ready = phase, let staged else { return }
        phase = .installing
        do {
            try Self.replaceSelf(with: staged)
            self.staged = nil
        } catch {
            phase = Self.isPermission(error)
                ? .manual(version: stagedVersion, reason: Self.blockedReason)
                : .failed("설치하지 못했어요: \(error.localizedDescription)")
            return
        }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.createsNewApplicationInstance = true // 아직 이 앱이 떠 있으므로
        // 개발·점검용 MIDIFY_* 환경(서버 주소 등)은 새 앱에도 그대로 (평소엔 없다)
        cfg.environment = ProcessInfo.processInfo.environment.filter { $0.key.hasPrefix("MIDIFY_") }
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: cfg) { _, error in
            Task { @MainActor in
                if error == nil {
                    NSApp.terminate(nil)
                } else {
                    // 바꿔 끼우기는 됐으니 다음에 열 때 새 버전이 뜬다
                    self.phase = .failed("설치했지만 다시 열지 못했어요. midify를 껐다 켜 주세요")
                }
            }
        }
    }

    /// 앱을 끌 때: 준비된 새 버전이 있으면 바꿔 끼운다 (다음에 켜면 새 버전)
    func installOnQuit() {
        guard case .ready = phase, let staged else { return }
        do {
            try Self.replaceSelf(with: staged)
            self.staged = nil
        } catch {
            // 다음에 켜면 같은 빌드를 또 받지 않고 안내만 (설정에서 '확인'을 누르면 다시 해 본다)
            UserDefaults.standard.set(stagedBuild, forKey: Self.blockedKey)
        }
    }

    /// macOS '앱 관리' 보호가 막았을 때 (개발자 서명이 없는 앱이 스스로를 바꾸면 처음에 막힐 수 있다)
    static let blockedReason = "macOS가 앱 바꾸기를 막았어요. 시스템 설정 › 개인정보 보호 및 보안 › 앱 관리에서 midify를 켜거나, dmg를 받아 덮어 주세요"

    private static func isPermission(_ error: Error) -> Bool {
        let e = error as NSError
        if e.domain == NSCocoaErrorDomain, e.code == NSFileWriteNoPermissionError { return true }
        let posix = (e.userInfo[NSUnderlyingErrorKey] as? NSError).flatMap { $0.domain == NSPOSIXErrorDomain ? Int32($0.code) : nil }
            ?? (e.domain == NSPOSIXErrorDomain ? Int32(e.code) : nil)
        return posix == EPERM || posix == EACCES
    }

    private static func replaceSelf(with new: URL) throws {
        _ = try FileManager.default.replaceItemAt(Bundle.main.bundleURL, withItemAt: new, backupItemName: nil, options: [])
    }

    /// 스스로 못 바꿀 때: 브라우저로 dmg 받기
    func openDownload() {
        if let dmgURL { NSWorkspace.shared.open(dmgURL) }
    }

    private static func describe(_ error: Error) -> String {
        if let e = error as? UpdateError { return e.errorDescription ?? "업데이트하지 못했어요" }
        if error is URLError { return "서버에 닿지 못했어요" }
        return "업데이트하지 못했어요"
    }
}

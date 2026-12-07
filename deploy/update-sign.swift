// 맥 앱 자동 업데이트 서명 (Ed25519, CryptoKit). deploy/mac.sh가 부른다.
// 비밀 키는 배포하는 이 맥에만 둔다 (기본 ~/.config/midify/update-signing.key, 권한 600). 공개 키는 앱 빌드에 박혀서,
// 서버(공유 Pi)에 올린 파일이 바뀌어도 이 키로 서명하지 않았으면 앱이 설치하지 않는다.
// 키를 잃어버리면 새 키로 서명한 업데이트를 예전 앱이 거부한다 → 친구들은 dmg로 한 번 다시 받아야 한다.
//
//   xcrun swift deploy/update-sign.swift pubkey <keyfile>              공개 키(base64). 키 파일이 없으면 새로 만든다
//   xcrun swift deploy/update-sign.swift sign <keyfile> <build> <sha256>  서명(base64)
//   xcrun swift deploy/update-sign.swift sign-windows <keyfile> <build> <sha256>  Windows 설치 파일 서명(base64)
import CryptoKit
import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let args = CommandLine.arguments
guard args.count >= 3 else { fail("usage: update-sign.swift pubkey <keyfile> | sign <keyfile> <build> <sha256>") }
let keyURL = URL(fileURLWithPath: (args[2] as NSString).expandingTildeInPath)

func load() -> Curve25519.Signing.PrivateKey? {
    guard let text = try? String(contentsOf: keyURL, encoding: .utf8) else { return nil }
    guard let raw = Data(base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines)),
          let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw)
    else { fail("서명 키 파일을 읽지 못했어요: \(keyURL.path)") }
    return key
}

func create() -> Curve25519.Signing.PrivateKey {
    let key = Curve25519.Signing.PrivateKey()
    let dir = keyURL.deletingLastPathComponent()
    do {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    } catch { fail("키 폴더를 만들지 못했어요: \(error.localizedDescription)") }
    guard FileManager.default.createFile(atPath: keyURL.path, contents: Data(key.rawRepresentation.base64EncodedString().utf8),
                                         attributes: [.posixPermissions: 0o600])
    else { fail("키 파일을 만들지 못했어요: \(keyURL.path)") }
    FileHandle.standardError.write(Data("새 업데이트 서명 키를 만들었어요: \(keyURL.path) — 잃어버리지 않게 백업해 두세요\n".utf8))
    return key
}

/// 서명하는 내용: 빌드 번호와 묶음 해시를 같이 (예전 빌드를 새 번호로 속여 올리지 못하게). 앱의 Updater.message와 같아야 한다.
/// Windows 앱은 앞머리가 다르다 (windows/src-tauri/src/updater.rs의 message): 맥 묶음 서명을 Windows 설치 파일 서명으로 돌려쓰지 못하게
func message(build: String, sha256: String, windows: Bool = false) -> Data {
    Data("\(windows ? "midify-update-windows" : "midify-update")\n\(build)\n\(sha256)".utf8)
}

switch args[1] {
case "pubkey":
    let key = load() ?? create()
    print(key.publicKey.rawRepresentation.base64EncodedString())
case "sign", "sign-windows":
    guard args.count == 5 else { fail("usage: update-sign.swift \(args[1]) <keyfile> <build> <sha256>") }
    guard let key = load() else { fail("서명 키가 없어요: \(keyURL.path)") }
    guard Int(args[3]) != nil, args[4].count == 64 else { fail("빌드 번호나 sha256 모양이 이상해요") }
    do {
        print(try key.signature(for: message(build: args[3], sha256: args[4], windows: args[1] == "sign-windows")).base64EncodedString())
    } catch { fail("서명하지 못했어요: \(error.localizedDescription)") }
default:
    fail("알 수 없는 명령: \(args[1])")
}

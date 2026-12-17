//! 자동 업데이트 (맥 macos/Midify/Core/Updater.swift와 같은 방식).
//!
//! 켜고 15초 뒤, 그다음 6시간마다 서버(GET /api/app/{windows,linux})의 빌드 번호를 제 것과 비교한다.
//! 새 빌드가 있으면 설치 파일(NSIS setup.exe)을 받아 확인한다:
//!   1) 서명: 'midify-update-windows\n{빌드}\n{sha256}'을 배포하는 맥의 비밀 키로 서명한 것 (공개 키는 이 앱에 박혀 있다 — deploy/update-sign.swift)
//!   2) 받은 파일의 크기·sha256
//! 다 맞으면 준비해 두고, 앱을 끌 때(트레이 '종료') 조용히 설치한다 (음악을 끊지 않게). '다시 시작해 업데이트'로 바로 할 수도 있다.
//! 트레이 앱은 잘 안 끄고, Windows를 끌 때 띄운 설치는 끝나지 못할 수 있다 → 다음에 켤 때 준비된 게 남아 있으면 그때 설치한다.
//! 받은 파일엔 '인터넷에서 받음' 표시가 붙지 않으므로 SmartScreen을 다시 묻지 않는다. 사용자 단위 설치라 관리자 권한도 필요 없다.
//!
//! 서버(공유 Pi)는 믿지 않는다: 주소·크기·해시는 서버가 알려 주지만, 서명이 맞지 않으면 받지도 설치하지도 않는다.
//! 웹 페이지는 '확인'·'설치'·'받기'만 부를 수 있고 주소나 경로를 넘길 수 없다.
//!
//! Linux(.deb)는 설치에 관리자 권한이 필요해 스스로 바꾸지 않는다: 새 빌드가 있으면 알리고(Manual), 누르면 브라우저로 받는다.

use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use crate::i18n::{self, Lang, Text};
use crate::{config, flyout, log, shell, tray};

#[derive(Clone, PartialEq, Debug)]
pub enum Phase {
    /// 개발 빌드 (공개 키 없음)
    Disabled,
    Idle,
    Checking,
    UpToDate,
    Downloading(f64),
    /// 받아서 확인까지 끝남: 끌 때 설치 (또는 지금 다시 시작)
    Ready { version: String },
    /// 새 버전이 있지만 여기선 스스로 못 바꾼다 → 설치 파일 받기
    Manual { version: String },
    Installing,
    Failed(Fail),
}

/// 안 된 까닭. 글자로 만들어 두지 않고 보여 줄 때(status) 지금 언어로 만든다
#[derive(Clone, PartialEq, Debug)]
pub struct Fail {
    text: Text,
    /// {error} 자리에 들어갈, 시스템이 준 글자 (없으면 빈 글자)
    error: String,
}

impl Fail {
    fn with(text: Text, e: std::io::Error) -> Fail {
        Fail { text, error: e.to_string() }
    }
    fn message(&self, lang: Lang) -> String {
        self.text.fill(lang, "error", &self.error)
    }
}

impl From<Text> for Fail {
    fn from(text: Text) -> Fail {
        Fail { text, error: String::new() }
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct Staged {
    build: u64,
    version: String,
    sha256: String,
    signature: String,
    file: String,
    /// 설치를 띄운 횟수 (한 번 띄웠는데도 그대로면 지우고 다시 받는다: 설치가 계속 실패해 앱이 안 열리는 일이 없게)
    attempts: u32,
}

pub struct Updater {
    phase: Mutex<Phase>,
    staged: Mutex<Option<Staged>>,
    download: Mutex<Option<String>>,
    busy: AtomicBool,
    last_checked: Mutex<Option<Instant>>,
}

#[derive(Deserialize)]
struct Info {
    url: String,
    version: Option<String>,
    build: Option<u64>,
    update: Option<UpdateInfo>,
}

#[derive(Deserialize)]
struct UpdateInfo {
    url: String,
    size: u64,
    sha256: String,
    signature: String,
}

pub fn enabled() -> bool {
    // 서명 키는 스스로 설치할 때만 필요하다
    config::build() > 0 && (cfg!(target_os = "linux") || config::update_key().is_some())
}

fn dir(app: &AppHandle) -> PathBuf {
    config::local_dir(app).join("Update")
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).build())
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_global(Some(Duration::from_secs(30 * 60)))
        .user_agent(format!("midify-{}/{}", config::OS, config::build()))
        .build()
        .into()
}

/// 서명하는 내용 (deploy/update-sign.swift의 sign-windows와 같아야 한다). 맥 묶음 서명과 섞이지 않게 앞머리가 다르다
fn message(build: u64, sha256: &str) -> Vec<u8> {
    format!("midify-update-windows\n{build}\n{sha256}").into_bytes()
}

fn verify_signature(key_b64: &str, build: u64, sha256: &str, signature_b64: &str) -> bool {
    let Ok(key) = B64.decode(key_b64.trim()) else { return false };
    let Ok(key) = <[u8; 32]>::try_from(key.as_slice()) else { return false };
    let Ok(key) = VerifyingKey::from_bytes(&key) else { return false };
    let Ok(sig) = B64.decode(signature_b64.trim()) else { return false };
    let Ok(sig) = <[u8; 64]>::try_from(sig.as_slice()) else { return false };
    key.verify_strict(&message(build, sha256), &Signature::from_bytes(&sig)).is_ok()
}

fn signed(build: u64, sha256: &str, signature: &str) -> bool {
    config::update_key().is_some_and(|k| verify_signature(k, build, sha256, signature))
}

fn sha256_file(path: &Path) -> std::io::Result<(u64, String)> {
    let mut f = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut size = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        h.update(&buf[..n]);
    }
    Ok((size, hex(&h.finalize())))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn set_phase(app: &AppHandle, phase: Phase) {
    let u = app.state::<Updater>();
    let changed = {
        let mut p = u.phase.lock().unwrap();
        let changed = *p != phase;
        *p = phase;
        changed
    };
    if changed {
        notify(app);
    }
}

pub fn phase_name(app: &AppHandle) -> String {
    status(app)["phase"].as_str().unwrap_or("idle").to_string()
}

/// 미니 플레이어·웹 설정 화면이 보는 모양
pub fn status(app: &AppHandle) -> Value {
    let phase = app.state::<Updater>().phase.lock().unwrap().clone();
    let current = json!({ "version": config::version(app), "build": config::build() });
    let lang = i18n::current();
    let mut s = match phase {
        Phase::Disabled => json!({ "phase": "disabled", "current": current }),
        Phase::Idle => json!({ "phase": "idle", "current": current }),
        Phase::Checking => json!({ "phase": "checking", "current": current }),
        Phase::UpToDate => json!({ "phase": "upToDate", "current": current }),
        Phase::Downloading(p) => json!({ "phase": "downloading", "progress": p, "current": current }),
        Phase::Ready { version } => json!({ "phase": "ready", "version": version, "current": current }),
        Phase::Manual { version } => json!({ "phase": "manual", "version": version, "message": i18n::REINSTALL.of(lang), "current": current }),
        Phase::Installing => json!({ "phase": "installing", "current": current }),
        Phase::Failed(f) => json!({ "phase": "failed", "message": f.message(lang), "current": current }),
    };
    // 웹 설정 화면의 '화면 위 오버레이' 스위치도 같이 (있으면 그 줄을 보여 준다. Linux엔 오버레이가 없다)
    if cfg!(not(target_os = "linux")) {
        s["island"] = json!(crate::island::enabled(app));
    }
    s
}

pub fn notify(app: &AppHandle) {
    let s = status(app);
    let _ = app.emit_to(flyout::MINI, "update", &s);
    if let Some(main) = app.get_webview_window(shell::MAIN) {
        let _ = main.eval(format!("window.__midifyDesktop&&window.__midifyDesktop.onUpdate&&window.__midifyDesktop.onUpdate({s})"));
    }
    let (label, enabled) = tray_label(&s, i18n::current());
    tray::update_changed(app, &label, enabled);
}

/// 트레이 메뉴의 업데이트 줄 (글자, 누를 수 있는지)
fn tray_label(s: &Value, lang: Lang) -> (String, bool) {
    let version = s["version"].as_str().unwrap_or("");
    match s["phase"].as_str().unwrap_or("") {
        "disabled" => (i18n::UPDATE_DISABLED.of(lang).into(), false),
        "checking" => (i18n::UPDATE_CHECKING.of(lang).into(), false),
        "downloading" => {
            let percent = format!("{:.0}", s["progress"].as_f64().unwrap_or(0.0) * 100.0);
            (i18n::UPDATE_DOWNLOADING.fill(lang, "percent", &percent), false)
        }
        "ready" => (i18n::UPDATE_READY.fill(lang, "version", version), true),
        "manual" => (i18n::UPDATE_MANUAL.fill(lang, "version", version), true),
        "installing" => (i18n::UPDATE_INSTALLING.of(lang).into(), false),
        "upToDate" => (i18n::UPDATE_LATEST.of(lang).into(), true),
        _ => (i18n::UPDATE_CHECK.of(lang).into(), true),
    }
}

// MARK: - 시작

pub fn manage(app: &AppHandle) {
    app.manage(Updater {
        phase: Mutex::new(if enabled() { Phase::Idle } else { Phase::Disabled }),
        staged: Mutex::new(None),
        download: Mutex::new(None),
        busy: AtomicBool::new(false),
        last_checked: Mutex::new(None),
    });
}

/// 창을 만들기 전에: 지난번에 받아 둔 새 버전이 아직 안 깔렸으면 지금 설치하고 끝낸다 (설치가 끝나면 새 앱이 다시 열린다).
/// true면 이 앱은 바로 끝내야 한다
pub fn apply_staged_at_launch(app: &AppHandle) -> bool {
    if !enabled() {
        return false;
    }
    let dir = dir(app);
    let Some(mut staged) = read_staged(&dir) else {
        let _ = std::fs::remove_dir_all(&dir); // 받다 만 것
        return false;
    };
    if staged.build <= config::build() || staged.attempts >= 1 {
        if staged.build > config::build() {
            log!("update: 지난 설치가 끝나지 않았어요 (build {}) — 지우고 다시 받아요", staged.build);
        }
        let _ = std::fs::remove_dir_all(&dir);
        return false;
    }
    let path = dir.join(&staged.file);
    let ok = signed(staged.build, &staged.sha256, &staged.signature)
        && sha256_file(&path).map(|(_, h)| h == staged.sha256).unwrap_or(false);
    if !ok {
        log!("update: 받아 둔 설치 파일 확인 실패 — 지워요");
        let _ = std::fs::remove_dir_all(&dir);
        return false;
    }
    staged.attempts += 1;
    write_staged(&dir, &staged);
    log!("update: 켜면서 v{} (build {}) 설치", staged.version, staged.build);
    launch_installer(&path, true).is_ok()
}

/// 15초 뒤 첫 확인, 그다음 6시간마다
pub fn start(app: &AppHandle) {
    if !enabled() {
        log!("update: 꺼짐 (개발 빌드)");
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(15));
        loop {
            check(&app, false);
            std::thread::sleep(Duration::from_secs(6 * 3600));
        }
    });
}

/// 직접 누른 확인 (트레이·미니 플레이어·웹 설정)
pub fn check_soon(app: &AppHandle, user: bool) {
    if !enabled() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || check(&app, user));
}

fn check(app: &AppHandle, user: bool) {
    let u = app.state::<Updater>();
    if u.busy.swap(true, Ordering::SeqCst) {
        return;
    }
    let before = u.phase.lock().unwrap().clone();
    if matches!(before, Phase::Ready { .. } | Phase::Installing) {
        u.busy.store(false, Ordering::SeqCst);
        return;
    }
    set_phase(app, Phase::Checking);
    let result = run_check(app);
    *u.last_checked.lock().unwrap() = Some(Instant::now());
    match result {
        Ok(phase) => {
            log!("update: {phase:?}");
            set_phase(app, phase);
        }
        Err(e) => {
            log!("update: 실패 — {}", e.message(Lang::Ko));
            let _ = std::fs::remove_dir_all(dir(app));
            // 저절로 한 확인이 실패하면 조용히 (다음에 다시). 직접 누른 확인만 알린다
            set_phase(app, if user { Phase::Failed(e) } else { before });
        }
    }
    u.busy.store(false, Ordering::SeqCst);
}

fn run_check(app: &AppHandle) -> Result<Phase, Fail> {
    let server = config::server_url();
    let agent = agent();
    let info_url = server.join(&format!("api/app/{}", config::OS)).map_err(|_| i18n::BAD_ADDRESS)?;
    let mut res = agent.get(info_url.as_str()).call().map_err(|e| match e {
        ureq::Error::StatusCode(404) => i18n::NO_APP_YET,
        _ => i18n::NO_SERVER,
    })?;
    let info: Info = serde_json::from_str(&res.body_mut().read_to_string().map_err(|_| i18n::NO_INFO)?)
        .map_err(|_| i18n::BAD_INFO)?;
    let same_server = |u: &str| server.join(u).ok().filter(|u| config::same_origin(u, &server));
    *app.state::<Updater>().download.lock().unwrap() = same_server(&info.url).map(|u| u.to_string());

    let Some(build) = info.build.filter(|b| *b > config::build()) else {
        return Ok(Phase::UpToDate);
    };
    let version = info.version.unwrap_or_else(|| build.to_string()); // 버전 글자를 안 주면 빌드 번호로 (언어와 상관없게)
    let Some(update) = info.update.filter(|_| cfg!(not(target_os = "linux"))) else {
        return Ok(Phase::Manual { version });
    };
    // 받기 전에 서명부터 (가짜 정보면 받지도 않는다)
    if !signed(build, &update.sha256, &update.signature) {
        return Err(i18n::BAD_SIGNATURE.into());
    }
    let url = same_server(&update.url).ok_or(i18n::BAD_ADDRESS)?;

    let dir = dir(app);
    // 같은 빌드를 이미 받아 뒀으면 다시 받지 않는다
    if let Some(s) = read_staged(&dir).filter(|s| s.build == build && s.sha256 == update.sha256 && s.attempts == 0) {
        if sha256_file(&dir.join(&s.file)).map(|(_, h)| h == s.sha256).unwrap_or(false) {
            *app.state::<Updater>().staged.lock().unwrap() = Some(s);
            return Ok(Phase::Ready { version });
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| Fail::with(i18n::NO_FOLDER, e))?;

    set_phase(app, Phase::Downloading(0.0));
    let file = format!("midify-{build}-setup.exe");
    let part = dir.join(format!("{file}.part"));
    let mut res = agent.get(url.as_str()).call().map_err(|_| i18n::NO_DOWNLOAD)?;
    let mut reader = res.body_mut().with_config().limit(update.size + 1).reader();
    let mut out = File::create(&part).map_err(|e| Fail::with(i18n::NO_WRITE, e))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut got = 0u64;
    let mut shown = 0.0;
    loop {
        let n = reader.read(&mut buf).map_err(|_| i18n::CUT_OFF)?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| Fail::with(i18n::NO_WRITE, e))?;
        hasher.update(&buf[..n]);
        got += n as u64;
        let p = got as f64 / update.size.max(1) as f64;
        if p - shown >= 0.02 {
            shown = p;
            set_phase(app, Phase::Downloading(p.min(1.0)));
        }
    }
    out.flush().ok();
    drop(out);
    if got != update.size || hex(&hasher.finalize()) != update.sha256.to_lowercase() {
        return Err(i18n::DAMAGED.into());
    }
    std::fs::rename(&part, dir.join(&file)).map_err(|e| Fail::with(i18n::NO_MOVE, e))?;
    let staged = Staged { build, version: version.clone(), sha256: update.sha256.to_lowercase(), signature: update.signature, file, attempts: 0 };
    write_staged(&dir, &staged);
    *app.state::<Updater>().staged.lock().unwrap() = Some(staged);
    Ok(Phase::Ready { version })
}

fn read_staged(dir: &Path) -> Option<Staged> {
    serde_json::from_slice(&std::fs::read(dir.join("staged.json")).ok()?).ok()
}

fn write_staged(dir: &Path, s: &Staged) {
    if let Ok(b) = serde_json::to_vec(s) {
        let _ = std::fs::write(dir.join("staged.json"), b);
    }
}

// MARK: - 설치

/// 받은 설치 파일을 조용히 실행: /S 조용히, /UPDATE 바로 가기를 다시 만들지 않음, /R 끝나면 앱을 다시 연다
fn launch_installer(path: &Path, relaunch: bool) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        let mut cmd = std::process::Command::new(path);
        cmd.args(["/S", "/UPDATE"]);
        if relaunch {
            cmd.arg("/R");
        }
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
        cmd.spawn().map(|_| ())
    }
    #[cfg(not(windows))]
    {
        log!("update: (Windows가 아니라 설치는 건너뜀) {} relaunch={relaunch}", path.display());
        Ok(())
    }
}

fn take_staged(app: &AppHandle) -> Option<(PathBuf, Staged)> {
    let u = app.state::<Updater>();
    if !matches!(*u.phase.lock().unwrap(), Phase::Ready { .. }) {
        return None;
    }
    let mut staged = u.staged.lock().unwrap().take()?;
    let dir = dir(app);
    staged.attempts += 1;
    write_staged(&dir, &staged);
    Some((dir.join(&staged.file), staged))
}

/// 지금 설치하고 새 버전으로 다시 연다
pub fn install_now(app: &AppHandle) {
    let Some((path, staged)) = take_staged(app) else { return };
    set_phase(app, Phase::Installing);
    log!("update: 지금 v{} 설치", staged.version);
    match launch_installer(&path, true) {
        Ok(()) => crate::quit(app),
        Err(e) => {
            log!("update: 설치 실행 실패 — {e}");
            set_phase(app, Phase::Failed(Fail::with(i18n::NO_INSTALL, e)));
        }
    }
}

/// 앱을 끌 때: 준비된 새 버전이 있으면 설치 (다음에 켜면 새 버전)
pub fn install_on_quit(app: &AppHandle) {
    let Some((path, staged)) = take_staged(app) else { return };
    log!("update: 끄면서 v{} 설치", staged.version);
    if let Err(e) = launch_installer(&path, false) {
        log!("update: 설치 실행 실패 — {e}");
    }
}

/// 스스로 못 바꿀 때: 브라우저로 설치 파일 받기
pub fn open_download(app: &AppHandle) {
    let url = app.state::<Updater>().download.lock().unwrap().clone();
    let url = url.unwrap_or_else(|| format!("{}/api/download/{}", config::server(), config::OS));
    let _ = tauri_plugin_opener::open_url(url, None::<&str>);
}

#[cfg(test)]
mod tests {
    use super::*;

    // deploy/update-sign.swift로 만든 값 (임시 키): 맥(CryptoKit) 서명을 여기(ed25519-dalek)서 확인할 수 있는지
    const KEY: &str = include_str!("../tests/sign-key.txt");
    const SIG: &str = include_str!("../tests/sign-windows.txt");
    const SHA: &str = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

    #[test]
    fn failure_follows_the_language() {
        let e = || std::io::Error::other("os error 5");
        let f = Fail::with(i18n::NO_WRITE, e());
        assert_eq!(f.message(Lang::Ko), "파일을 쓰지 못했어요: os error 5");
        assert_eq!(f.message(Lang::En), "Couldn't write the file: os error 5");
        assert_eq!(f.message(Lang::Ja), "ファイルを書き込めませんでした: os error 5");
        assert_eq!(Fail::from(i18n::NO_SERVER).message(Lang::Ko), "서버에 닿지 못했어요");
    }

    #[test]
    fn tray_line_fills_version_and_percent() {
        let s = json!({ "phase": "downloading", "progress": 0.424 });
        assert_eq!(tray_label(&s, Lang::Ko), ("새 버전 받는 중… 42%".into(), false));
        assert_eq!(tray_label(&s, Lang::En), ("Downloading the new version… 42%".into(), false));
        let s = json!({ "phase": "ready", "version": "0.2.2" });
        assert_eq!(tray_label(&s, Lang::Ko), ("v0.2.2 설치하고 다시 시작".into(), true));
        assert_eq!(tray_label(&s, Lang::Ja), ("v0.2.2 をインストールして再起動".into(), true));
    }

    #[test]
    fn verifies_mac_signature() {
        assert!(verify_signature(KEY, 202612051200, SHA, SIG));
        assert!(!verify_signature(KEY, 202612051201, SHA, SIG), "빌드 번호가 다르면 실패");
        assert!(!verify_signature(KEY, 202612051200, &SHA.replace('9', "8"), SIG), "해시가 다르면 실패");
    }
}

//! 빌드할 때 박는 값 (deploy/windows.sh · linux-app.sh가 환경 변수로 넘긴다) + 이 컴퓨터에 남기는 작은 설정.

use std::path::PathBuf;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// 앱에 박히는 기본 서버 (배포 빌드는 배포 스크립트가 MIDIFY_SERVER로 넘긴다. 없으면 로컬 개발 서버). 개발·점검 땐 실행 환경의 MIDIFY_SERVER가 이긴다
const DEFAULT_SERVER: &str = match option_env!("MIDIFY_SERVER") {
    Some(s) => s,
    None => "http://127.0.0.1:3000",
};

/// 웹에 알리는 플랫폼이자 서버에 새 버전을 묻는 이름 (GET /api/app/{OS}). 맥에서 개발할 때도 windows
pub const OS: &str = if cfg!(target_os = "linux") { "linux" } else { "windows" };

/// 늘 커지는 빌드 번호 (UTC yyyymmddHHMM, 맥과 같은 방식). 개발 빌드는 0
pub fn build() -> u64 {
    option_env!("MIDIFY_BUILD").and_then(|s| s.parse().ok()).unwrap_or(0)
}

/// 업데이트 서명 확인용 공개 키 (base64, 맥 앱과 같은 키). 없으면(개발 빌드) 자동 업데이트를 하지 않는다
pub fn update_key() -> Option<&'static str> {
    option_env!("MIDIFY_UPDATE_KEY").filter(|s| !s.is_empty())
}

/// 보여 줄 버전 '0.2.2' (Linux 패키지는 '0.2.2+빌드 번호'로 짓는다 → 뒤는 뗀다)
pub fn version(app: &AppHandle) -> String {
    let v = &app.package_info().version;
    format!("{}.{}.{}", v.major, v.minor, v.patch)
}

/// 서버 주소 (끝 / 없이). 'https://music.example.com'
pub fn server() -> &'static str {
    static SERVER: OnceLock<String> = OnceLock::new();
    SERVER.get_or_init(|| {
        let s = std::env::var("MIDIFY_SERVER").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| DEFAULT_SERVER.into());
        s.trim().trim_end_matches('/').to_string()
    })
}

pub fn server_url() -> tauri::Url {
    tauri::Url::parse(server()).expect("MIDIFY_SERVER가 주소 모양이 아니에요")
}

/// 같은 출처(스킴·호스트·포트)인지
pub fn same_origin(a: &tauri::Url, b: &tauri::Url) -> bool {
    a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

/// %LOCALAPPDATA%\dev.midify.windows · ~/.local/share/dev.midify.linux (로그·업데이트)
pub fn local_dir(app: &AppHandle) -> PathBuf {
    app.path().app_local_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("midify"))
}

/// 사용자가 고른 것 (작은 JSON 하나)
#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct Prefs {
    /// 미디어 키·Windows 미디어 컨트롤(SMTC)을 앱이 직접 처리 (끄면 WebView2가 웹의 mediaSession으로 처리)
    pub native_media: bool,
    /// 창을 처음 닫았을 때 '트레이에서 계속 재생돼요'를 보여 줬는지
    pub close_hint_shown: bool,
    /// 화면 위 오버레이를 껐는지 (기본은 켜짐 — 없는 값은 false라 '끔'으로 적는다)
    pub island_off: bool,
    /// 웹이 마지막으로 알려 준 화면 언어 'ko' · 'en' · 'ja' (i18n.rs). 아직 없으면 시스템 언어를 따른다.
    /// 글자로 둔다: 모르는 값이 들어 있어도 이 파일의 다른 설정까지 잃지 않게
    pub lang: Option<String>,
}

fn prefs_path(app: &AppHandle) -> PathBuf {
    local_dir(app).join("prefs.json")
}

pub fn load_prefs(app: &AppHandle) -> Prefs {
    std::fs::read(prefs_path(app)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save_prefs(app: &AppHandle, prefs: &Prefs) {
    let path = prefs_path(app);
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(b) = serde_json::to_vec_pretty(prefs) {
        let _ = std::fs::write(path, b);
    }
}

//! 메인 창: 배포된 웹(midify 서버)을 그대로 띄운다.
//! 먼저 앱 안의 index.html(연결 중 화면)을 열고, 서버가 닿으면 그 주소로 넘어간다 (오프라인이면 다시 시도 버튼).
//! 창을 닫으면 숨기기만 한다 → 음악은 계속, 트레이에서 조작·다시 열기 (맥 앱이 메뉴바로 가는 것과 같다).

use serde_json::Value;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
use tauri::{AppHandle, Manager, Theme, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

use crate::{config, i18n, log};

pub const MAIN: &str = "main";

/// 웹 배경색 (--color-bg #0a0a0c): 뜨는 순간 흰 화면이 번쩍이지 않게
const BG: Color = Color(10, 10, 12, 255);

/// 모든 페이지가 뜨기 전에 도는 스크립트: 앱 정보 + 브라우저 티 나는 것 끄기
fn init_script(app: &AppHandle) -> String {
    let info = serde_json::json!({
        "platform": config::OS,
        "version": config::version(app),
        "build": config::build(),
        "server": config::server(),
        "lang": i18n::current().code(), // 켤 때의 언어 (연결 중 화면이 쓴다)
    });
    format!(
        r#"(function () {{
  Object.defineProperty(window, '__MIDIFY_DESKTOP__', {{ value: Object.freeze({info}), configurable: false }});
  // 기본 우클릭 메뉴(뒤로·새로 고침·다른 이름으로 저장·인쇄)는 입력칸·고른 글자에서만. 웹이 자기 메뉴를 띄우면(defaultPrevented) 그대로
  addEventListener('contextmenu', function (e) {{
    if (e.defaultPrevented) return;
    var t = e.target;
    if (t && t.closest && t.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return;
    if (String(window.getSelection() || '').trim()) return;
    e.preventDefault();
  }});
  // 파일을 창에 떨어뜨리면 브라우저처럼 그 파일로 넘어가 버린다 → 막는다 (웹의 끌어서 순서 바꾸기는 그대로)
  function noFiles(e) {{ if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) e.preventDefault(); }}
  addEventListener('dragover', noFiles);
  addEventListener('drop', noFiles);
}})();"#,
        info = Value::from(info)
    )
}

/// 앱 안에서 열어도 되는 주소: 우리 서버 + 앱에 든 화면 (Windows는 http://tauri.localhost)
fn allowed(url: &Url) -> bool {
    if config::same_origin(url, &config::server_url()) {
        return true;
    }
    matches!(url.scheme(), "tauri" | "about" | "data" | "blob") || url.host_str() == Some("tauri.localhost")
}

/// 바깥 주소는 기본 브라우저로 (파일 주소는 열지 않는다)
fn open_outside(url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        log!("open outside: {}", url.origin().ascii_serialization());
        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
    }
}

/// WebView2 브라우저 인자. 같은 데이터 폴더를 쓰는 창(메인·미니 플레이어)은 인자가 똑같아야 한다:
/// 다르면 두 번째 창의 WebView2 환경 만들기가 실패한다 (그래서 flyout.rs도 이걸 쓴다).
/// Tauri 기본값(--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection)에 더해:
/// - 자동 재생 허용: 미디어 키·트레이로 재생을 누를 땐 페이지에 '사용자 동작'이 없다
/// - 네이티브 SMTC를 켰으면 WebView2 자체 미디어 세션을 꺼서 둘이 겹치지 않게
pub fn browser_args(native_media: bool) -> String {
    let mut disable = String::from("msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    if native_media {
        disable.push_str(",HardwareMediaKeyHandling,MediaSessionService");
    }
    format!("--disable-features={disable} --autoplay-policy=no-user-gesture-required")
}

pub fn create(app: &AppHandle, native_media: bool) -> tauri::Result<WebviewWindow> {
    let args = browser_args(native_media);
    let w = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("midify")
        .inner_size(1280.0, 820.0)
        .min_inner_size(820.0, 560.0)
        .center()
        .visible(false)
        .theme(Some(Theme::Dark))
        .background_color(BG)
        .browser_accelerator_keys(false) // F5·Ctrl+R·Ctrl+P·Ctrl+F 같은 브라우저 단축키 끔 (웹의 단축키는 그대로)
        .zoom_hotkeys_enabled(false)
        .disable_drag_drop_handler() // 켜 두면 Windows에서 HTML 끌어 놓기(큐 순서 바꾸기)가 막힌다
        .additional_browser_args(&args)
        .initialization_script(init_script(app))
        .on_navigation(|url| {
            if allowed(url) {
                return true;
            }
            open_outside(url);
            false
        })
        .on_new_window(|url, _| {
            open_outside(&url);
            NewWindowResponse::Deny
        })
        .on_page_load(|_, p| {
            if p.event() == PageLoadEvent::Finished {
                let u = p.url();
                log!("page: {}{}", u.origin().ascii_serialization(), u.path());
            }
        })
        .build()?;

    let handle = app.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            // 닫기 = 숨기기. 음악은 계속, 끄는 건 트레이의 '종료' (트레이가 없는 Linux에선 닫기 = 종료)
            api.prevent_close();
            #[cfg(target_os = "linux")]
            if !crate::linux::has_tray() {
                log!("window: close (트레이가 없어 종료)");
                return crate::quit(&handle);
            }
            hide_main(&handle);
        }
    });
    Ok(w)
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        log!("window: show");
    }
}

pub fn hide_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.hide();
        log!("window: hide (재생은 계속)");
    }
    // 처음 한 번만: 트레이 미니 플레이어를 잠깐 띄워 '여기서 계속 재생돼요'를 알려 준다 (Linux는 알림으로)
    let mut prefs = config::load_prefs(app);
    if !prefs.close_hint_shown {
        prefs.close_hint_shown = true;
        config::save_prefs(app, &prefs);
        #[cfg(target_os = "linux")]
        crate::linux::notify(i18n::STILL_PLAYING.t());
        #[cfg(not(target_os = "linux"))]
        crate::flyout::show_hint(app);
    }
}

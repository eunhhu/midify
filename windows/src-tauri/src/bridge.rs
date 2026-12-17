//! 웹 페이지(창) ↔ 앱 ↔ 트레이 미니 플레이어.
//!
//! - 웹(apps/web/src/lib/desktop.ts)이 지금 곡·재생 상태를 desktop_state로 보낸다 (곡·재생 상태가 바뀔 때 + 재생 중 1초마다)
//! - 앱은 그걸 미니 플레이어에 넘기고, 트레이 글자·(켜 두면) 네이티브 SMTC에 쓴다
//! - 미니 플레이어·트레이·미디어 키의 조작은 run_in_page로 웹의 window.__midifyDesktop.run(…)에 넘긴다
//!
//! 원격 페이지가 부를 수 있는 건 desktop_state·desktop_app 둘뿐이다 (main.rs의 런타임 권한). 주소·경로·코드는 받지 않는다.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::{config, flyout, i18n, island, log, shell, tray, updater};

#[derive(Deserialize, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Item {
    pub key: i64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub artwork_url: Option<String>,
}

/// 웹이 보내는 상태 중 앱이 직접 읽는 부분 (나머지는 미니 플레이어로 그대로)
#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Peek {
    pub item: Option<Item>,
    pub paused: bool,
    pub position: f64,
    pub duration: f64,
    pub hidden: bool,
    /// 곡을 준비하는 중 (오버레이가 펼쳐져 단계를 보여 준다)
    pub waiting: bool,
    pub ua: Option<String>,
}

#[derive(Default)]
pub struct Now {
    raw: Option<Value>,
    peek: Peek,
    /// 로그: 재생 중이면 1분마다 한 줄 (숨긴 창에서도 계속 도는지)
    last_beat: Option<Instant>,
    ua_logged: bool,
}

pub struct NowState(pub Mutex<Now>);

fn is_main(w: &WebviewWindow) -> bool {
    w.label() == shell::MAIN
}

/// 웹 → 앱: 지금 곡·재생 상태
#[tauri::command]
pub fn desktop_state(app: AppHandle, window: WebviewWindow, state: Value) -> Result<(), String> {
    if !is_main(&window) {
        return Err("forbidden".into());
    }
    let peek: Peek = serde_json::from_value(state.clone()).unwrap_or_default();
    // 아래에서 쓰는 글자가 모두 새 언어로 나오게 맨 먼저. 작은 화면들은 'now'에 든 lang을 보고 스스로 바꾼다
    let relabel = i18n::from_web(&app, state.get("lang").and_then(Value::as_str));
    let (changed, beat) = {
        let now = app.state::<NowState>();
        let mut now = now.0.lock().unwrap();
        let changed = now.peek.item != peek.item || now.peek.paused != peek.paused || now.raw.is_none();
        let beat = !peek.paused && now.last_beat.map_or(true, |t| t.elapsed() >= Duration::from_secs(60));
        if beat {
            now.last_beat = Some(Instant::now());
        }
        if !now.ua_logged {
            if let Some(ua) = &peek.ua {
                log!("webview: {ua}");
                now.ua_logged = true;
            }
        }
        now.raw = Some(state.clone());
        now.peek = peek.clone();
        (changed, beat)
    };
    if changed || beat {
        let title = peek.item.as_ref().map(|i| format!("{} — {}", i.title, i.artist)).unwrap_or_else(|| "(없음)".into());
        let what = if peek.paused { "멈춤" } else { "재생" };
        log!("state: {what} {title} {:.0}/{:.0}s hidden={}{}", peek.position, peek.duration, peek.hidden, if beat && !changed { " (1분마다)" } else { "" });
    }
    let _ = app.emit_to(flyout::MINI, "now", &state);
    let _ = app.emit_to(island::ISLAND, "now", &state);
    island::on_now(&app, &peek);
    if relabel {
        tray::lang_changed(&app);
        updater::notify(&app); // 트레이의 업데이트 줄 + 미니 플레이어·웹 설정에 떠 있는 오류 문구
    }
    if changed || relabel {
        tray::now_changed(&app, &peek);
    }
    if changed {
        #[cfg(windows)]
        crate::smtc::on_state(&app, &peek, true);
    } else {
        #[cfg(windows)]
        crate::smtc::on_state(&app, &peek, false);
    }
    Ok(())
}

/// 웹(설정 화면) → 앱: 업데이트 상태 보기·확인·설치·받기, 화면 위 오버레이 켜고 끄기
#[tauri::command]
pub fn desktop_app(app: AppHandle, window: WebviewWindow, action: String) -> Result<Value, String> {
    if !is_main(&window) {
        return Err("forbidden".into());
    }
    match action.as_str() {
        "check" => updater::check_soon(&app, true),
        "install" => updater::install_now(&app),
        "download" => updater::open_download(&app),
        "island:on" => island::set_enabled(&app, true),
        "island:off" => island::set_enabled(&app, false),
        _ => {}
    }
    Ok(updater::status(&app))
}

/// 앱에 든 작은 화면들: 트레이 미니 플레이어 · 화면 위 오버레이
fn is_panel(w: &WebviewWindow) -> bool {
    w.label() == flyout::MINI || w.label() == island::ISLAND
}

/// 미니 플레이어·오버레이가 뜰 때: 지금 상태 한 번에
#[tauri::command]
pub fn mini_ready(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    if !is_panel(&window) {
        return Err("forbidden".into());
    }
    let now = app.state::<NowState>().0.lock().unwrap().raw.clone();
    Ok(json!({
        "now": now,
        "lang": i18n::current().code(),
        "update": updater::status(&app),
        "app": { "version": config::version(&app), "build": config::build() },
        "island": island::status(&app),
    }))
}

/// 미니 플레이어·오버레이의 버튼
#[tauri::command]
pub fn mini_command(app: AppHandle, window: WebviewWindow, cmd: String, arg: Option<Value>) -> Result<(), String> {
    if !is_panel(&window) {
        return Err("forbidden".into());
    }
    match cmd.as_str() {
        "open" => {
            flyout::hide(&app);
            shell::show_main(&app);
        }
        "hide" => flyout::hide(&app),
        "quit" => crate::quit(&app),
        "install" => updater::install_now(&app),
        "check" => updater::check_soon(&app, true),
        "download" => updater::open_download(&app),
        _ => run_in_page(&app, &cmd, arg),
    }
    Ok(())
}

/// 재생 조작을 웹에 넘긴다. 웹에 다리가 아직 없으면(예전 웹) 재생/멈춤만 <audio>로 직접
pub fn run_in_page(app: &AppHandle, cmd: &str, arg: Option<Value>) {
    const ALLOWED: [&str; 12] = ["toggle", "play", "pause", "next", "prev", "seek", "jump", "like", "volume", "retry", "shuffle", "repeat"];
    if !ALLOWED.contains(&cmd) {
        return;
    }
    let Some(main) = app.get_webview_window(shell::MAIN) else { return };
    // 인자는 JSON으로만 (문자열을 그대로 이어 붙이지 않는다)
    let js = format!(
        "(function(c,a){{var d=window.__midifyDesktop;if(d&&d.run){{d.run(c,a);return}}\
         if(c==='toggle'||c==='play'||c==='pause'){{var e=document.querySelector('audio');\
         if(e){{if(c==='pause'||(c==='toggle'&&!e.paused))e.pause();else e.play()}}}}}})({},{})",
        Value::from(cmd),
        arg.unwrap_or(Value::Null)
    );
    let _ = main.eval(js);
}

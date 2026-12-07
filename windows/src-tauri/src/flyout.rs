//! 트레이 미니 플레이어 (맥 메뉴바 팝오버의 짝): 트레이 아이콘을 누르면 그 위에 뜨고, 다른 곳을 누르면 사라진다.
//! 화면은 앱에 든 ui/mini.html. 상태는 bridge가 'now' 이벤트로 넘기고, 버튼은 mini_command로 돌아온다.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Rect, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

pub const MINI: &str = "mini";
const WIDTH: f64 = 340.0;
const HEIGHT: f64 = 492.0;
/// 화면 가장자리·작업 표시줄과 띄울 거리 (논리 px)
const GAP: f64 = 12.0;

/// 트레이 아이콘을 누르는 순간 미니 플레이어가 포커스를 잃어 먼저 닫힌다 → 같은 클릭으로 다시 열리지 않게
static HIDDEN_AT: Mutex<Option<Instant>> = Mutex::new(None);

pub fn create(app: &AppHandle, native_media: bool) -> tauri::Result<WebviewWindow> {
    let w = WebviewWindowBuilder::new(app, MINI, WebviewUrl::App("mini.html".into()))
        .title("midify")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(true) // Windows 11: 둥근 모서리 + 그림자
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .theme(Some(Theme::Dark))
        .background_color(Color(18, 18, 22, 255))
        .browser_accelerator_keys(false)
        .additional_browser_args(&crate::shell::browser_args(native_media)) // 메인 창과 같아야 한다
        .build()?;
    let handle = app.clone();
    w.on_window_event(move |e| match e {
        WindowEvent::Focused(false) => hide(&handle),
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide(&handle);
        }
        _ => {}
    });
    Ok(w)
}

pub fn hide(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MINI) {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            *HIDDEN_AT.lock().unwrap() = Some(Instant::now());
        }
    }
}

/// 트레이 아이콘 클릭: 열려 있으면 닫고, 닫혀 있으면 아이콘 옆에 연다
pub fn toggle(app: &AppHandle, anchor: Option<Rect>) {
    // 미니 플레이어 창을 못 만들었으면(로그에 남는다) 창이라도 연다
    let Some(w) = app.get_webview_window(MINI) else { return crate::shell::show_main(app) };
    if w.is_visible().unwrap_or(false) {
        hide(app);
        return;
    }
    if HIDDEN_AT.lock().unwrap().is_some_and(|t| t.elapsed() < Duration::from_millis(300)) {
        return;
    }
    show(app, &w, anchor, false);
}

/// 창을 처음 닫았을 때 한 번: '창을 닫아도 계속 재생돼요'
pub fn show_hint(app: &AppHandle) {
    let Some(w) = app.get_webview_window(MINI) else { return };
    let anchor = app.tray_by_id(crate::tray::ID).and_then(|t| t.rect().ok().flatten());
    show(app, &w, anchor, true);
}

fn show(app: &AppHandle, w: &WebviewWindow, anchor: Option<Rect>, hint: bool) {
    place(app, w, anchor);
    let _ = w.show();
    let _ = w.set_focus();
    let _ = app.emit_to(MINI, "shown", hint);
}

/// 작업 표시줄이 어느 쪽에 있든 트레이 아이콘 쪽 모서리에, 작업 영역 안으로
fn place(app: &AppHandle, w: &WebviewWindow, anchor: Option<Rect>) {
    let monitor = anchor
        .as_ref()
        .and_then(|r| {
            let scale = app.primary_monitor().ok().flatten().map_or(1.0, |m| m.scale_factor());
            let p = r.position.to_physical::<f64>(scale);
            app.monitor_from_point(p.x, p.y).ok().flatten()
        })
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (ax, ay) = (area.position.x as f64, area.position.y as f64);
    let (aw, ah) = (area.size.width as f64, area.size.height as f64);
    let (w_px, h_px, gap) = (WIDTH * scale, HEIGHT * scale, GAP * scale);

    // 아이콘 가운데 (없으면 작업 영역 오른쪽 아래)
    let (cx, cy) = match &anchor {
        Some(r) => {
            let p = r.position.to_physical::<f64>(scale);
            let s = r.size.to_physical::<f64>(scale);
            (p.x + s.width / 2.0, p.y + s.height / 2.0)
        }
        None => (ax + aw, ay + ah),
    };
    let mut x = cx - w_px / 2.0;
    let mut y = ay + ah - h_px - gap; // 작업 표시줄이 아래 (기본)
    if cy < ay {
        y = ay + gap; // 위
    } else if cx < ax {
        x = ax + gap; // 왼쪽
        y = cy - h_px / 2.0;
    } else if cx > ax + aw {
        x = ax + aw - w_px - gap; // 오른쪽
        y = cy - h_px / 2.0;
    }
    x = x.clamp(ax + gap, (ax + aw - w_px - gap).max(ax));
    y = y.clamp(ay + gap, (ay + ah - h_px - gap).max(ay));
    let _ = w.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    let _ = w.set_size(tauri::LogicalSize::new(WIDTH, HEIGHT));
}

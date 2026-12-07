//! 트레이 아이콘. 왼쪽 클릭 = 미니 플레이어, 두 번 클릭 = 창 열기, 오른쪽 클릭 = 메뉴.

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::bridge::{run_in_page, Peek};
use crate::{config, flyout, log, shell, updater};

pub const ID: &str = "main";

pub struct Items {
    now: MenuItem<tauri::Wry>,
    toggle: MenuItem<tauri::Wry>,
    update: MenuItem<tauri::Wry>,
    native_media: CheckMenuItem<tauri::Wry>,
    island: CheckMenuItem<tauri::Wry>,
}

pub fn create(app: &AppHandle, native_media: bool, island_on: bool) -> tauri::Result<()> {
    let none = None::<&str>;
    let now = MenuItem::with_id(app, "now", "재생 중인 곡 없음", false, none)?;
    let toggle = MenuItem::with_id(app, "toggle", "재생", true, none)?;
    let next = MenuItem::with_id(app, "next", "다음 곡", true, none)?;
    let prev = MenuItem::with_id(app, "prev", "이전 곡", true, none)?;
    let open = MenuItem::with_id(app, "open", "midify 열기", true, none)?;
    let island = CheckMenuItem::with_id(app, "island", "화면 위 오버레이", true, island_on, none)?;
    let update = MenuItem::with_id(app, "update", "업데이트 확인", updater::enabled(), none)?;
    let native = CheckMenuItem::with_id(app, "native-media", "미디어 키를 앱이 직접 처리 (다시 켜면 적용)", true, native_media, none)?;
    let logs = MenuItem::with_id(app, "logs", "로그 폴더 열기", true, none)?;
    let help = Submenu::with_items(app, "문제 해결", true, &[&native, &logs])?;
    let quit = MenuItem::with_id(app, "quit", "종료", true, none)?;
    let menu = Menu::with_items(
        app,
        &[
            &now,
            &PredefinedMenuItem::separator(app)?,
            &toggle,
            &next,
            &prev,
            &PredefinedMenuItem::separator(app)?,
            &open,
            &island,
            &update,
            &help,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let mut tray = TrayIconBuilder::with_id(ID)
        .tooltip("midify")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "toggle" => run_in_page(app, "toggle", None),
            "next" => run_in_page(app, "next", None),
            "prev" => run_in_page(app, "prev", None),
            "open" => shell::show_main(app),
            "island" => crate::island::set_enabled(app, !crate::island::enabled(app)),
            "update" => {
                if matches!(updater::phase_name(app).as_str(), "ready") {
                    updater::install_now(app)
                } else {
                    updater::check_soon(app, true)
                }
            }
            "native-media" => {
                let mut prefs = config::load_prefs(app);
                prefs.native_media = !prefs.native_media;
                config::save_prefs(app, &prefs);
                log!("prefs: native_media={} (다음 실행부터)", prefs.native_media);
                if let Some(items) = app.try_state::<Items>() {
                    let _ = items.native_media.set_checked(prefs.native_media);
                }
            }
            "logs" => {
                if let Some(dir) = log::dir() {
                    let _ = tauri_plugin_opener::reveal_item_in_dir(dir.join("midify.log"));
                }
            }
            "quit" => crate::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| match e {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } => {
                flyout::toggle(tray.app_handle(), Some(rect))
            }
            TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                flyout::hide(tray.app_handle());
                shell::show_main(tray.app_handle())
            }
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(Items { now, toggle, update, native_media: native, island });
    Ok(())
}

/// 곡·재생 상태가 바뀌었을 때: 툴팁 · 메뉴 첫 줄 · 재생/일시정지 글자
pub fn now_changed(app: &AppHandle, peek: &Peek) {
    let line = peek.item.as_ref().map(|i| if i.artist.is_empty() { i.title.clone() } else { format!("{} — {}", i.title, i.artist) });
    if let Some(t) = app.tray_by_id(ID) {
        // 툴팁은 127자까지
        let tip = line.as_ref().map(|l| format!("midify · {l}")).unwrap_or_else(|| "midify".into());
        let _ = t.set_tooltip(Some(tip.chars().take(120).collect::<String>()));
    }
    if let Some(items) = app.try_state::<Items>() {
        let _ = items.now.set_text(line.unwrap_or_else(|| "재생 중인 곡 없음".into()).chars().take(60).collect::<String>());
        let _ = items.toggle.set_text(if peek.paused { "재생" } else { "일시정지" });
    }
}

/// 업데이트 단계가 바뀌었을 때
pub fn update_changed(app: &AppHandle, label: &str, enabled: bool) {
    if let Some(items) = app.try_state::<Items>() {
        let _ = items.update.set_text(label);
        let _ = items.update.set_enabled(enabled);
    }
}

/// 화면 위 오버레이를 켜고 껐을 때 (웹 설정에서 바꿔도 메뉴 체크가 따라오게)
pub fn island_changed(app: &AppHandle, on: bool) {
    if let Some(items) = app.try_state::<Items>() {
        let _ = items.island.set_checked(on);
    }
}

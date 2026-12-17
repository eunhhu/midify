//! 트레이 아이콘. 왼쪽 클릭 = 미니 플레이어, 두 번 클릭 = 창 열기, 오른쪽 클릭 = 메뉴. (Linux는 어떻게 눌러도 메뉴)

use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::bridge::{run_in_page, Peek};
use crate::{config, flyout, i18n, log, shell, updater};

pub const ID: &str = "main";

pub struct Items {
    now: MenuItem<tauri::Wry>,
    toggle: MenuItem<tauri::Wry>,
    next: MenuItem<tauri::Wry>,
    prev: MenuItem<tauri::Wry>,
    open: MenuItem<tauri::Wry>,
    island: CheckMenuItem<tauri::Wry>,
    update: MenuItem<tauri::Wry>,
    help: Submenu<tauri::Wry>,
    native_media: CheckMenuItem<tauri::Wry>,
    logs: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

pub fn create(app: &AppHandle, native_media: bool, island_on: bool) -> tauri::Result<()> {
    let none = None::<&str>;
    let now = MenuItem::with_id(app, "now", i18n::NOTHING_PLAYING.t(), false, none)?;
    let toggle = MenuItem::with_id(app, "toggle", i18n::PLAY.t(), true, none)?;
    let next = MenuItem::with_id(app, "next", i18n::NEXT.t(), true, none)?;
    let prev = MenuItem::with_id(app, "prev", i18n::PREV.t(), true, none)?;
    let open = MenuItem::with_id(app, "open", i18n::OPEN.t(), true, none)?;
    let island = CheckMenuItem::with_id(app, "island", i18n::OVERLAY.t(), true, island_on, none)?;
    let update = MenuItem::with_id(app, "update", i18n::UPDATE_CHECK.t(), updater::enabled(), none)?;
    let native = CheckMenuItem::with_id(app, "native-media", i18n::NATIVE_MEDIA.t(), true, native_media, none)?;
    let logs = MenuItem::with_id(app, "logs", i18n::OPEN_LOGS.t(), true, none)?;
    let quit = MenuItem::with_id(app, "quit", i18n::QUIT.t(), true, none)?;
    // Linux엔 오버레이도, 앱이 직접 다루는 미디어 키도 없다 (미디어 키는 WebKitGTK가 MPRIS로 받는다).
    // 문제 해결에 남는 건 로그뿐이라 하위 메뉴 없이 바로 넣는다 (Linux에선 하위 메뉴의 제목이 언어를 따라 바뀌지도 않는다)
    let linux = cfg!(target_os = "linux");
    let help = Submenu::with_id(app, "help", i18n::TROUBLESHOOTING.t(), true)?;
    if !linux {
        help.append_items(&[&native, &logs])?;
    }
    let (line1, line2, line3) = (PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?);
    let mut items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![&now, &line1, &toggle, &next, &prev, &line2, &open];
    if linux {
        items.extend([&update as &dyn IsMenuItem<_>, &logs]);
    } else {
        items.extend([&island as &dyn IsMenuItem<_>, &update, &help]);
    }
    items.extend([&line3 as &dyn IsMenuItem<_>, &quit]);
    let menu = Menu::with_items(app, &items)?;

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
            "update" => match updater::phase_name(app).as_str() {
                "ready" => updater::install_now(app),
                "manual" => updater::open_download(app),
                _ => updater::check_soon(app, true),
            },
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
    app.manage(Items { now, toggle, next, prev, open, island, update, help, native_media: native, logs, quit });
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
        let _ = items.now.set_text(line.unwrap_or_else(|| i18n::NOTHING_PLAYING.t().into()).chars().take(60).collect::<String>());
        let _ = items.toggle.set_text(if peek.paused { i18n::PLAY.t() } else { i18n::PAUSE.t() });
    }
}

/// 화면 언어가 바뀌었을 때: 늘 같은 글자들 (곡 줄·재생/일시정지는 now_changed, 업데이트 줄은 update_changed가 쓴다)
pub fn lang_changed(app: &AppHandle) {
    if let Some(items) = app.try_state::<Items>() {
        let _ = items.next.set_text(i18n::NEXT.t());
        let _ = items.prev.set_text(i18n::PREV.t());
        let _ = items.open.set_text(i18n::OPEN.t());
        let _ = items.island.set_text(i18n::OVERLAY.t());
        let _ = items.help.set_text(i18n::TROUBLESHOOTING.t());
        let _ = items.native_media.set_text(i18n::NATIVE_MEDIA.t());
        let _ = items.logs.set_text(i18n::OPEN_LOGS.t());
        let _ = items.quit.set_text(i18n::QUIT.t());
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

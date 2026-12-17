//! midify Windows·Linux 앱. 배포된 웹(midify 서버)을 창에 띄우고, 맥 앱처럼:
//! - 창을 닫아도 음악은 계속 (트레이에 산다). 끄는 건 트레이·미니 플레이어의 '종료'
//! - 트레이 미니 플레이어: 지금 곡 · 조작 · 큐 (맥 메뉴바 팝오버)
//! - 화면 위 오버레이: 지금 곡이 위 가운데에 작게, 마우스를 올리면 커진다 (맥 노치 섬, island.rs)
//! - 미디어 키 · Windows 미디어 컨트롤(SMTC)
//! - 서명된 자동 업데이트 (updater.rs)
//! Linux엔 미니 플레이어·오버레이가 없고(트레이는 메뉴만), 새 버전은 알리기만 한다 (linux.rs, updater.rs)
//! 화면·기능은 웹이 그대로라 웹을 배포하면 이 앱도 바로 같은 화면이다. 이 껍데기는 창·트레이·업데이트만 맡는다.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod config;
#[cfg_attr(target_os = "linux", allow(dead_code))]
mod flyout;
mod i18n;
#[cfg_attr(not(windows), allow(dead_code))]
mod island;
#[cfg(target_os = "linux")]
mod linux;
mod log;
mod shell;
#[cfg(windows)]
mod smtc;
mod tray;
mod updater;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, RunEvent};

static QUITTING: AtomicBool = AtomicBool::new(false);

/// 끄기: 웹이 지금 곡 기록을 서버에 보낼 틈을 준 뒤 (pagehide → engine.ts가 들은 만큼 보고) 끝낸다
pub fn quit(app: &AppHandle) {
    if QUITTING.swap(true, Ordering::SeqCst) {
        return;
    }
    log!("quit");
    if let Some(main) = app.get_webview_window(shell::MAIN) {
        let _ = main.eval("try{window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:false}))}catch(e){}");
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        app.exit(0);
    });
}

fn main() {
    // 배포 빌드엔 콘솔이 없다 → 죽는 이유를 로그에 (log::init 전이면 남지 않는다)
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log!("panic: {info}");
        default_hook(info);
    }));
    #[cfg(windows)]
    smtc::set_app_id();

    tauri::Builder::default()
        // 두 번째로 켜면 새로 뜨지 않고 이미 떠 있는 창을 보여 준다
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| shell::show_main(app)))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // 크기·위치·최대화만 (보이기/숨기기는 앱이 정한다)
                .with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::VISIBLE)
                .with_denylist(&[flyout::MINI, island::ISLAND])
                .build(),
        )
        .manage(bridge::NowState(Mutex::new(Default::default())))
        .invoke_handler(tauri::generate_handler![bridge::desktop_state, bridge::desktop_app, bridge::mini_ready, bridge::mini_command])
        .setup(|app| {
            let handle = app.handle().clone();
            log::init(config::local_dir(&handle).join("logs"));
            let prefs = config::load_prefs(&handle);
            i18n::init(prefs.lang.as_deref()); // 창·트레이를 만들기 전에
            log!(
                "start: midify {} build {} server {} native_media={} island={} lang={}{}",
                config::version(&handle),
                config::build(),
                config::server(),
                prefs.native_media,
                !prefs.island_off,
                i18n::current().code(),
                if prefs.lang.is_some() { "" } else { " (시스템)" }
            );
            updater::manage(&handle);
            island::manage(&handle, !prefs.island_off);
            if updater::apply_staged_at_launch(&handle) {
                std::process::exit(0); // 설치가 끝나면 새 버전이 다시 연다
            }

            // 서버 페이지가 부를 수 있는 앱 명령: 메인 창에서, 그 서버 주소일 때만, 이 둘만
            app.add_capability(
                CapabilityBuilder::new("server-page")
                    .remote(format!("{}/*", config::server()))
                    .local(false)
                    .window(shell::MAIN)
                    .permission("allow-desktop-state")
                    .permission("allow-desktop-app"),
            )?;

            // 메인 창이 없으면 할 수 있는 게 없다. 나머지는 하나가 안 돼도 로그만 남기고 계속 (실제 PC에서 원인을 보려고)
            let main = shell::create(&handle, prefs.native_media).inspect_err(|e| log!("setup: 메인 창 실패 {e}"))?;
            #[cfg(not(target_os = "linux"))]
            if let Err(e) = flyout::create(&handle, prefs.native_media) {
                log!("setup: 미니 플레이어 창 실패 {e}");
            }
            if let Err(e) = tray::create(&handle, prefs.native_media, !prefs.island_off) {
                log!("setup: 트레이 실패 {e}");
            }
            // 화면 위 오버레이 (미니 플레이어 창에 딸린 창이라 그 뒤에)
            #[cfg(windows)]
            if let Err(e) = island::create(&handle, prefs.native_media) {
                log!("setup: 오버레이 창 실패 {e}");
            }
            #[cfg(windows)]
            smtc::setup(&handle, prefs.native_media);
            updater::start(&handle);

            // 업데이트가 끝나 /R로 다시 열렸을 때도 창이 뜬다 (자동 시작 같은 건 없다)
            let _ = main.show();
            let _ = main.set_focus();
            Ok(())
        })
        .build(tauri::generate_context!())
        .inspect_err(|e| log!("start: 실패 {e}"))
        .expect("midify를 시작하지 못했어요")
        .run(|app, event| match event {
            // 창을 다 숨겨도(닫아도) 끝내지 않는다. 끝내는 건 quit()의 app.exit()
            RunEvent::ExitRequested { api, code, .. } if code.is_none() => api.prevent_exit(),
            RunEvent::Exit => updater::install_on_quit(app),
            _ => {}
        });
}

//! Windows 미디어 컨트롤(SMTC): 키보드 미디어 키, 볼륨을 바꿀 때 뜨는 미디어 창, 잠금 화면.
//!
//! 기본은 WebView2가 웹의 navigator.mediaSession(apps/web/src/player/engine.ts)을 SMTC로 넘기는 것.
//! 그게 안 되거나 이름이 'msedgewebview2'로 뜨면, 트레이 › 문제 해결 › '미디어 키를 앱이 직접 처리'를 켜고 다시 열면
//! 이 모듈이 메인 창에 SMTC를 직접 붙인다 (WebView2 쪽 미디어 세션은 shell.rs가 끈다).
//!
//! 어느 쪽이든 재생을 시작할 때마다 지금 SMTC 세션 목록을 로그에 남긴다 (처음 몇 번만): 실제로 잡혔는지 친구 PC 로그로 확인하려고.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use windows::core::{factory, Ref, HSTRING};
use windows::Foundation::{TimeSpan, TypedEventHandler, Uri};
use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs, SystemMediaTransportControls,
    SystemMediaTransportControlsButton, SystemMediaTransportControlsButtonPressedEventArgs, SystemMediaTransportControlsTimelineProperties,
};
use windows::Storage::Streams::RandomAccessStreamReference;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

use crate::bridge::{run_in_page, Peek};
use crate::{log, shell};

/// NSIS가 시작 메뉴 바로 가기에 붙이는 AppUserModelID와 같아야 SMTC·알림에 'midify'와 아이콘이 뜬다 (tauri.conf.json의 identifier)
pub const AUMID: &str = "dev.midify.windows";

static NATIVE: Mutex<Option<SystemMediaTransportControls>> = Mutex::new(None);
static LAST_TIMELINE: Mutex<Option<Instant>> = Mutex::new(None);
static SESSION_LOGS: AtomicU32 = AtomicU32::new(0);

/// 이 프로세스의 AppUserModelID (창·작업 표시줄·SMTC가 바로 가기와 같은 앱으로 묶이게)
pub fn set_app_id() {
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    if let Err(e) = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(AUMID)) } {
        log!("smtc: AppUserModelID 실패 {e}");
    }
}

pub fn setup(app: &AppHandle, native: bool) {
    if !native {
        return;
    }
    match attach(app) {
        Ok(s) => {
            *NATIVE.lock().unwrap() = Some(s);
            log!("smtc: 앱이 직접 처리 (native)");
        }
        Err(e) => log!("smtc: native 붙이기 실패 {e}"),
    }
}

fn attach(app: &AppHandle) -> windows::core::Result<SystemMediaTransportControls> {
    let main = app.get_webview_window(shell::MAIN).ok_or_else(|| windows::core::Error::from_hresult(windows::core::HRESULT(-1)))?;
    // tauri가 쓰는 windows 크레이트 판과 섞이지 않게 원시 포인터로 넘긴다
    let raw = main.hwnd().map_err(|_| windows::core::Error::from_hresult(windows::core::HRESULT(-1)))?.0 as *mut core::ffi::c_void;
    let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
    let smtc: SystemMediaTransportControls = unsafe { interop.GetForWindow(HWND(raw))? };
    smtc.SetIsEnabled(true)?;
    smtc.SetIsPlayEnabled(true)?;
    smtc.SetIsPauseEnabled(true)?;
    smtc.SetIsNextEnabled(true)?;
    smtc.SetIsPreviousEnabled(true)?;
    smtc.SetIsStopEnabled(true)?;
    smtc.DisplayUpdater()?.SetType(MediaPlaybackType::Music)?;

    let h = app.clone();
    smtc.ButtonPressed(&TypedEventHandler::new(
        move |_: Ref<SystemMediaTransportControls>, args: Ref<SystemMediaTransportControlsButtonPressedEventArgs>| {
            if let Some(args) = args.as_ref() {
                let b = args.Button()?;
                let cmd = if b == SystemMediaTransportControlsButton::Play {
                    "play"
                } else if b == SystemMediaTransportControlsButton::Pause || b == SystemMediaTransportControlsButton::Stop {
                    "pause"
                } else if b == SystemMediaTransportControlsButton::Next {
                    "next"
                } else if b == SystemMediaTransportControlsButton::Previous {
                    "prev"
                } else {
                    return Ok(());
                };
                log!("smtc: 버튼 {cmd}");
                run_in_page(&h, cmd, None);
            }
            Ok(())
        },
    ))?;
    let h = app.clone();
    smtc.PlaybackPositionChangeRequested(&TypedEventHandler::new(
        move |_: Ref<SystemMediaTransportControls>, args: Ref<PlaybackPositionChangeRequestedEventArgs>| {
            if let Some(args) = args.as_ref() {
                let secs = args.RequestedPlaybackPosition()?.Duration as f64 / 1e7;
                run_in_page(&h, "seek", Some(serde_json::json!(secs)));
            }
            Ok(())
        },
    ))?;
    Ok(smtc)
}

/// 웹이 상태를 보낼 때마다 (changed = 곡이나 재생/멈춤이 바뀜)
pub fn on_state(_app: &AppHandle, peek: &Peek, changed: bool) {
    if changed && !peek.paused && SESSION_LOGS.fetch_add(1, Ordering::SeqCst) < 4 {
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_secs(3));
            if let Err(e) = log_sessions() {
                log!("smtc: 세션 목록 실패 {e}");
            }
        });
    }
    let guard = NATIVE.lock().unwrap();
    let Some(smtc) = guard.as_ref() else { return };
    if changed {
        if let Err(e) = update_display(smtc, peek) {
            log!("smtc: 표시 갱신 실패 {e}");
        }
    }
    // 진행 막대는 몇 초에 한 번이면 된다 (SMTC가 알아서 흘린다)
    let mut last = LAST_TIMELINE.lock().unwrap();
    if changed || last.map_or(true, |t| t.elapsed() >= Duration::from_secs(5)) {
        *last = Some(Instant::now());
        let _ = update_timeline(smtc, peek);
    }
}

fn update_display(smtc: &SystemMediaTransportControls, peek: &Peek) -> windows::core::Result<()> {
    let du = smtc.DisplayUpdater()?;
    du.SetType(MediaPlaybackType::Music)?;
    let music = du.MusicProperties()?;
    match &peek.item {
        Some(item) => {
            music.SetTitle(&HSTRING::from(item.title.as_str()))?;
            music.SetArtist(&HSTRING::from(item.artist.as_str()))?;
            music.SetAlbumTitle(&HSTRING::from(item.album.as_str()))?;
            let art = item.artwork_url.as_deref().filter(|u| u.starts_with("https://") || u.starts_with("http://"));
            match art {
                Some(u) => du.SetThumbnail(&RandomAccessStreamReference::CreateFromUri(&Uri::CreateUri(&HSTRING::from(u))?)?)?,
                None => du.SetThumbnail(None)?,
            }
        }
        None => du.ClearAll()?,
    }
    du.Update()?;
    smtc.SetPlaybackStatus(match (&peek.item, peek.paused) {
        (None, _) => MediaPlaybackStatus::Stopped,
        (_, true) => MediaPlaybackStatus::Paused,
        _ => MediaPlaybackStatus::Playing,
    })
}

fn update_timeline(smtc: &SystemMediaTransportControls, peek: &Peek) -> windows::core::Result<()> {
    if !(peek.duration > 0.0) {
        return Ok(());
    }
    let ticks = |s: f64| TimeSpan { Duration: (s.max(0.0) * 1e7) as i64 };
    let t = SystemMediaTransportControlsTimelineProperties::new()?;
    t.SetStartTime(ticks(0.0))?;
    t.SetMinSeekTime(ticks(0.0))?;
    t.SetEndTime(ticks(peek.duration))?;
    t.SetMaxSeekTime(ticks(peek.duration))?;
    t.SetPosition(ticks(peek.position.min(peek.duration)))?;
    smtc.UpdateTimelineProperties(&t)
}

/// 지금 Windows가 아는 미디어 세션들 (어느 앱 이름으로 잡혔는지)
fn log_sessions() -> windows::core::Result<()> {
    let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()?.join()?;
    let current = mgr.GetCurrentSession().ok().and_then(|s| s.SourceAppUserModelId().ok()).map(|s| s.to_string()).unwrap_or_default();
    let sessions = mgr.GetSessions()?;
    let mut lines = Vec::new();
    for s in sessions {
        let id = s.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default();
        let status = s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).map(|p| p.0).unwrap_or(-1);
        let title = s.TryGetMediaPropertiesAsync().and_then(|a| a.join()).and_then(|p| p.Title()).map(|t| t.to_string()).unwrap_or_default();
        lines.push(format!("{id} [{status}] '{title}'"));
    }
    log!("smtc: 세션 {}개, 지금={current} :: {}", lines.len(), lines.join(" | "));
    Ok(())
}

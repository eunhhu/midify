//! 화면 위 오버레이 (맥 노치 섬 macos/Midify/MenuBar/Island.swift의 짝).
//! Windows엔 노치가 없으니 주 모니터 작업 영역 맨 위 가운데에, 위가 평평하고 아래만 둥근 검은 섬으로 붙인다.
//! - 평소(Pill): 작게 — 아트 · 재생 막대
//! - 마우스를 올리면 / 곡이 바뀐 직후 4초 / 곡을 준비하는 동안(Open): 아래로 커지며 곡 정보 · 진행(끌어서 이동) · 조작
//! - 지금 쓰는 창이 그 자리를 덮고 있으면(최대화한 창의 제목줄·탭) 6px짜리 손잡이(Handle)로만 — 가리지 않게.
//!   손잡이에 마우스를 올리면 펼쳐진다 (화면 맨 위라 마우스를 위로 던지면 닿는다)
//! - 전체 화면 앱(게임·동영상·발표)이 앞에 있으면, 곡이 없으면, 꺼 두면 숨김
//!
//! 창 다루기 (Windows에선 맥에서 확인할 수 없어서 실패해도 해가 없는 쪽으로):
//! - 창 크기 = 그린 크기. 투명이 안 되면 검은 네모로 보일 뿐이고, 클릭 통과(ignore cursor events)는 쓰지 않는다
//!   (안 되면 보이지 않는 막힌 자리가 생긴다)
//! - 포커스를 뺏지 않게: 처음부터 보이는 채(focused false · focusable false)로 만들어 활성화 없이 뜨게 하고,
//!   그 뒤로는 show/hide를 부르지 않는다 (tao의 show는 SW_SHOW라 활성화한다). 숨길 땐 화면 밖으로 옮긴다 (SWP_NOACTIVATE)
//! - Alt+Tab에 끼지 않게 미니 플레이어 창에 딸린 창(owner)으로 만든다
//!
//! 펼치고 접는 판단(Logic)은 플랫폼과 상관없는 순수 계산이라 맥에서 cargo test로 확인한다.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::bridge::Peek;
use crate::{config, log};

pub const ISLAND: &str = "island";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Hidden,
    Handle,
    Pill,
    Open,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Hidden => "hidden",
            Mode::Handle => "handle",
            Mode::Pill => "pill",
            Mode::Open => "open",
        }
    }

    /// 창 크기 (논리 px). ui/island.css의 크기와 같아야 한다
    pub fn size(self) -> (f64, f64) {
        match self {
            Mode::Hidden => (0.0, 0.0),
            Mode::Handle => (88.0, 6.0),
            Mode::Pill => (128.0, 30.0),
            Mode::Open => (440.0, 176.0),
        }
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    fn area(self) -> f64 {
        let (w, h) = self.size();
        w * h
    }
}

/// 물리 px 사각형
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn contains(&self, px: f64, py: f64) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
    pub fn inflate(&self, d: f64) -> Rect {
        Rect { x: self.x - d, y: self.y - d, w: self.w + 2.0 * d, h: self.h + 2.0 * d }
    }
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn intersects(&self, o: &Rect) -> bool {
        self.x < o.x + o.w && o.x < self.x + self.w && self.y < o.y + o.h && o.y < self.y + self.h
    }
}

/// 섬이 붙는 자리: 주 모니터 작업 영역의 위 가운데 (물리 px). 작업 표시줄이 위에 있으면 그 아래
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Anchor {
    pub cx: f64,
    pub top: f64,
    pub scale: f64,
}

impl Anchor {
    pub fn rect(&self, mode: Mode) -> Rect {
        let (w, h) = mode.size();
        let (w, h) = ((w * self.scale).round(), (h * self.scale).round());
        Rect { x: (self.cx - w / 2.0).round(), y: self.top, w, h }
    }
}

/// 한 번 판단할 때 보는 것들
pub struct Inputs {
    pub enabled: bool,
    pub has_item: bool,
    pub waiting: bool,
    /// 전체 화면 앱이 앞에 있다
    pub fullscreen: bool,
    /// 지금 쓰는 창이 섬 자리를 덮고 있다 (최대화한 창의 제목줄·탭)
    pub blocked: bool,
    /// 마우스 자리 (물리 px)
    pub cursor: Option<(f64, f64)>,
    /// 마우스 단추를 누르고 있다 (창·탭을 끄는 중엔 펼치지 않는다)
    pub button_down: bool,
    pub now: Instant,
}

const PEEK: Duration = Duration::from_secs(4);
/// 펼쳐질 자리(+여유) 밖에 이만큼 있으면 접는다 (맥과 같다)
const LEAVE: Duration = Duration::from_millis(350);
/// 탭을 누르러 가다 스치기만 해도 펼쳐지지 않게
const DWELL_PILL: Duration = Duration::from_millis(150);
const DWELL_HANDLE: Duration = Duration::from_millis(220);

/// 펼치고 접는 판단. 마우스가 섬 위에 있는지는 추적 영역이 아니라 실제 마우스 자리로 본다 (맥 hoverWatch와 같다)
#[derive(Default)]
pub struct Logic {
    hover: bool,
    enter_since: Option<Instant>,
    leave_since: Option<Instant>,
    peek_until: Option<Instant>,
    last_key: Option<i64>,
}

impl Logic {
    /// 곡이 바뀌면 잠깐 크게 (처음 곡·준비 중일 땐 말고 — 맥 trackChangeAlert와 같다)
    pub fn track(&mut self, key: Option<i64>, waiting: bool, now: Instant) {
        if key == self.last_key {
            return;
        }
        if self.last_key.is_some() && key.is_some() && !waiting {
            self.peek_until = Some(now + PEEK);
        }
        self.last_key = key;
    }

    fn peeking(&self, now: Instant) -> bool {
        self.peek_until.is_some_and(|t| now < t)
    }

    /// 곡이 바뀐 직후 4초 (마우스를 올린 게 아니라) → 펼쳤으면 '지금 재생', 손잡이면 깜빡임
    pub fn alert(&self, now: Instant) -> bool {
        self.peeking(now) && !self.hover
    }

    fn mode(&self, i: &Inputs) -> Mode {
        if !i.enabled || !i.has_item || i.fullscreen {
            Mode::Hidden
        } else if self.hover || (!i.blocked && (self.peeking(i.now) || i.waiting)) {
            // 곡이 바뀐 직후·준비 중 펼침은 자리가 비었을 때만: 쓰는 창의 탭·제목줄을 덮어 누르려던 게 섬 버튼에 맞지 않게.
            // 덮여 있으면 손잡이가 깜빡여 알린다 (alert)
            Mode::Open
        } else if i.blocked {
            Mode::Handle
        } else {
            Mode::Pill
        }
    }

    pub fn step(&mut self, i: &Inputs, a: &Anchor) -> Mode {
        let now = i.now;
        let cur = self.mode(i);
        if cur == Mode::Hidden {
            self.hover = false;
            self.enter_since = None;
            self.leave_since = None;
            return cur;
        }
        let inside = |r: Rect| i.cursor.is_some_and(|(x, y)| r.contains(x, y));
        if self.hover {
            let zone = a.rect(Mode::Open).inflate(14.0 * a.scale);
            // 진행 막대를 끄는 중엔 밖으로 나가도 접지 않는다
            if inside(zone) || i.button_down {
                self.leave_since = None;
            } else {
                let since = *self.leave_since.get_or_insert(now);
                if now.duration_since(since) >= LEAVE {
                    self.hover = false;
                    self.leave_since = None;
                }
            }
        } else {
            // 손잡이는 몇 px뿐이라 조금 넉넉히
            let r = match cur {
                Mode::Handle => a.rect(cur).inflate(4.0 * a.scale),
                _ => a.rect(cur),
            };
            if inside(r) && !i.button_down {
                if cur == Mode::Open {
                    self.hover = true; // 이미 펼쳐져 있으면 바로 붙잡는다
                } else {
                    let since = *self.enter_since.get_or_insert(now);
                    let dwell = if cur == Mode::Handle { DWELL_HANDLE } else { DWELL_PILL };
                    if now.duration_since(since) >= dwell {
                        self.hover = true;
                        self.enter_since = None;
                    }
                }
            } else {
                self.enter_since = None;
                // 잠깐 크게 보여 주는 중에 다른 곳을 누르면 바로 접는다 (일하는 데 방해되지 않게)
                if i.button_down && !inside(r) && self.peeking(now) {
                    self.peek_until = None;
                }
            }
        }
        self.mode(i)
    }
}

/// 앱 전체가 같이 보는 섬 상태 (bridge가 곡을 넣고, 지켜보는 스레드가 판단한다)
pub struct IslandState(Mutex<Shared>);

struct Shared {
    enabled: bool,
    has_item: bool,
    waiting: bool,
    logic: Logic,
    mode: Mode,
    alert: bool,
}

pub fn manage(app: &AppHandle, enabled: bool) {
    app.manage(IslandState(Mutex::new(Shared {
        enabled,
        has_item: false,
        waiting: false,
        logic: Logic::default(),
        mode: Mode::Hidden,
        alert: false,
    })));
}

pub fn enabled(app: &AppHandle) -> bool {
    app.try_state::<IslandState>().is_some_and(|s| s.0.lock().unwrap().enabled)
}

/// 트레이·웹 설정의 켜고 끄기 (prefs.json에 남는다)
pub fn set_enabled(app: &AppHandle, on: bool) {
    let mut prefs = config::load_prefs(app);
    prefs.island_off = !on;
    config::save_prefs(app, &prefs);
    if let Some(s) = app.try_state::<IslandState>() {
        s.0.lock().unwrap().enabled = on;
    }
    log!("prefs: island={on}");
    crate::tray::island_changed(app, on);
    crate::updater::notify(app); // 웹 설정 화면이 열려 있으면 거기 스위치도
}

/// 웹이 보낸 지금 곡 (bridge::desktop_state)
pub fn on_now(app: &AppHandle, peek: &Peek) {
    let Some(s) = app.try_state::<IslandState>() else { return };
    let mut s = s.0.lock().unwrap();
    s.has_item = peek.item.is_some();
    s.waiting = peek.waiting;
    let key = peek.item.as_ref().map(|i| i.key);
    s.logic.track(key, peek.waiting, Instant::now());
}

/// 섬 화면이 뜰 때 지금 모양 (mini_ready)
pub fn status(app: &AppHandle) -> Value {
    let (mode, alert) = app.try_state::<IslandState>().map_or((Mode::Hidden, false), |s| {
        let s = s.0.lock().unwrap();
        (s.mode, s.alert)
    });
    json!({ "mode": mode.name(), "alert": alert })
}

#[cfg(windows)]
pub use win::create;

#[cfg(windows)]
mod win {
    use super::*;
    use tauri::window::Color;
    use tauri::{Emitter, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON};
    use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindowRect, IsIconic, IsZoomed, SetWindowPos, HWND_TOPMOST, SWP_ASYNCWINDOWPOS,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };

    const TICK: Duration = Duration::from_millis(60);
    /// 모니터 · 전체 화면 · 앞 창은 이 간격으로 (마우스는 TICK마다)
    const SLOW: Duration = Duration::from_millis(400);
    /// 접힐 때: CSS가 줄어드는 동안 기다렸다가 창을 줄인다 (island.css의 transition과 맞춘다)
    const SHRINK_DELAY: Duration = Duration::from_millis(240);

    fn raw(w: &WebviewWindow) -> Option<isize> {
        w.hwnd().ok().map(|h| h.0 as isize)
    }

    fn hwnd(raw: isize) -> HWND {
        HWND(raw as *mut core::ffi::c_void)
    }

    pub fn create(app: &AppHandle, native_media: bool) -> tauri::Result<()> {
        let mut b = WebviewWindowBuilder::new(app, ISLAND, WebviewUrl::App("island.html".into()))
            .title("midify")
            .inner_size(1.0, 1.0)
            // tao는 테두리 없는 창도 WS_CAPTION 창이라, 최소 크기를 안 주면 Windows 기본 최소(약 136×39)로 늘린다 → 손잡이·작게가 큰 상자가 된다
            .min_inner_size(1.0, 1.0)
            .position(-32000.0, -32000.0)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .shadow(false)
            .transparent(true)
            .background_color(Color(0, 0, 0, 0))
            .always_on_top(true)
            .skip_taskbar(true)
            // 포커스를 뺏지 않게: 처음부터 보이는 채로 만든다 (만들 때만 활성화 없이 보여 준다)
            .focused(false)
            .focusable(false)
            .visible(true)
            .theme(Some(Theme::Dark))
            .browser_accelerator_keys(false)
            .zoom_hotkeys_enabled(false)
            .additional_browser_args(&crate::shell::browser_args(native_media)); // 다른 창과 같아야 한다
        // Alt+Tab에 끼지 않게: 숨어 있는 미니 플레이어 창에 딸린 창으로 (그 창은 최소화되지 않는다)
        if let Some(mini) = app.get_webview_window(crate::flyout::MINI) {
            b = b.owner(&mini)?;
        }
        let w = b.build()?;
        w.on_window_event(|e| match e {
            // 포커스를 받으면 안 된다 — 받았다면 친구 로그로 알 수 있게
            WindowEvent::Focused(true) => log!("island: 포커스를 받음 (뺏으면 안 된다)"),
            WindowEvent::CloseRequested { api, .. } => api.prevent_close(),
            _ => {}
        });
        let handle = app.clone();
        std::thread::spawn(move || watch(handle));
        Ok(())
    }

    /// 주 모니터 작업 영역의 위 가운데
    fn primary_anchor(app: &AppHandle) -> Option<Anchor> {
        let m = app.primary_monitor().ok().flatten()?;
        let wa = m.work_area();
        Some(Anchor { cx: wa.position.x as f64 + wa.size.width as f64 / 2.0, top: wa.position.y as f64, scale: m.scale_factor() })
    }

    fn cursor() -> Option<(f64, f64)> {
        let mut p = POINT::default();
        unsafe { GetCursorPos(&mut p) }.ok().map(|_| (p.x as f64, p.y as f64))
    }

    fn button_down() -> bool {
        [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON].iter().any(|k| unsafe { GetAsyncKeyState(k.0 as i32) } as u16 & 0x8000 != 0)
    }

    fn class(h: HWND) -> String {
        let mut buf = [0u16; 64];
        let n = unsafe { GetClassNameW(h, &mut buf) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    fn rect_of(h: HWND) -> Option<Rect> {
        let mut r = RECT::default();
        unsafe { GetWindowRect(h, &mut r) }.ok()?;
        Some(Rect { x: r.left as f64, y: r.top as f64, w: (r.right - r.left) as f64, h: (r.bottom - r.top) as f64 })
    }

    /// 바탕 화면 · 작업 표시줄 · 우리 창은 '앞 창'으로 치지 않는다
    fn foreground(own: &[isize]) -> Option<HWND> {
        let fg = unsafe { GetForegroundWindow() };
        if fg.0.is_null() || own.contains(&(fg.0 as isize)) || unsafe { IsIconic(fg) }.as_bool() {
            return None;
        }
        let c = class(fg);
        if matches!(c.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd") {
            return None;
        }
        Some(fg)
    }

    /// 전체 화면 앱(게임 · 동영상 · 발표)이 앞에 있으면 그 까닭 (로그용)
    fn fullscreen(own: &[isize]) -> Option<String> {
        if let Ok(s) = unsafe { SHQueryUserNotificationState() } {
            if s == QUNS_BUSY || s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_PRESENTATION_MODE {
                return Some(format!("QUNS {}", s.0));
            }
        }
        // 테두리 없는 전체 화면(브라우저 동영상 등): 앞 창이 자기 모니터를 통째로 덮는다 (최대화는 빼고 — 작업 표시줄 자동 숨김이면 최대화도 덮는다)
        let fg = foreground(own)?;
        if unsafe { IsZoomed(fg) }.as_bool() {
            return None;
        }
        let r = rect_of(fg)?;
        let mon = unsafe { MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST) };
        let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !unsafe { GetMonitorInfoW(mon, &mut mi) }.as_bool() {
            return None;
        }
        let m = mi.rcMonitor;
        let covers = r.x <= m.left as f64 && r.y <= m.top as f64 && r.x + r.w >= m.right as f64 && r.y + r.h >= m.bottom as f64;
        covers.then(|| format!("앞 창 {} 이 모니터 전체", class(fg)))
    }

    /// 지금 쓰는 창이 섬 자리를 덮고 있으면 그 창의 클래스 이름 (로그용)
    fn blocked(spot: &Rect, own: &[isize]) -> Option<String> {
        let fg = foreground(own)?;
        rect_of(fg).filter(|r| r.intersects(spot)).map(|_| class(fg))
    }

    /// 숨길 자리: 주 모니터 바로 위 (어느 모니터에도 안 걸리면 — 모니터가 바뀌면 DPI가 바뀌어 창 크기가 흔들린다), 아니면 멀리
    fn parked(a: &Anchor, w: f64, h: f64) -> (i32, i32) {
        let x = (a.cx - w / 2.0) as i32;
        let y = (a.top - h - 64.0 * a.scale) as i32;
        let on_monitor = |px: i32, py: i32| !unsafe { MonitorFromPoint(POINT { x: px, y: py }, MONITOR_DEFAULTTONULL) }.0.is_null();
        if on_monitor(x, y) || on_monitor(x + w as i32, y + h as i32) {
            (-32000, -32000)
        } else {
            (x, y)
        }
    }

    /// 창을 그 모양 자리로 한 번에 옮기고 크기를 맞춘다 (활성화 없이). 위치·크기를 따로 바꾸면 사이에 한 번 어긋나 보인다
    fn place(h: isize, a: &Anchor, mode: Mode, last_open: Rect) {
        let (x, y, w, hh) = if mode == Mode::Hidden {
            // 숨길 땐 크기는 그대로 두고 자리만 (다시 나올 때 크기가 먼저 맞아 있게)
            let (px, py) = parked(a, last_open.w, last_open.h);
            (px, py, last_open.w as i32, last_open.h as i32)
        } else {
            let r = a.rect(mode);
            (r.x as i32, r.y as i32, r.w as i32, r.h as i32)
        };
        unsafe {
            let _ = SetWindowPos(hwnd(h), Some(HWND_TOPMOST), x, y, w, hh, SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
        }
    }

    /// 다른 '맨 위' 창 밑으로 깔리지 않게 가끔 다시 맨 위로 (활성화 없이, 자리 그대로)
    fn raise(h: isize) {
        unsafe {
            let _ = SetWindowPos(hwnd(h), Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_ASYNCWINDOWPOS);
        }
    }

    fn same_rect(h: isize, want: &Rect) -> bool {
        rect_of(hwnd(h)).is_some_and(|r| (r.x - want.x).abs() < 2.0 && (r.y - want.y).abs() < 2.0 && (r.w - want.w).abs() < 2.0 && (r.h - want.h).abs() < 2.0)
    }

    fn watch(app: AppHandle) {
        let Some(w) = app.get_webview_window(ISLAND) else { return };
        let Some(me) = raw(&w) else { return };
        let mut own = vec![me];
        if let Some(m) = app.get_webview_window(crate::flyout::MINI).as_ref().and_then(raw) {
            own.push(m);
        }
        let mut applied = Mode::Hidden;
        let mut applied_alert = false;
        let mut anchor: Option<Anchor> = None;
        let mut pending: Option<(Mode, Instant)> = None;
        let mut last_slow: Option<Instant> = None;
        let mut last_raise = Instant::now();
        let (mut full, mut block) = (false, false);
        let mut misplaced_logged = false;
        loop {
            std::thread::sleep(TICK);
            let now = Instant::now();
            let mut moved = false;
            if last_slow.is_none_or(|t| now.duration_since(t) >= SLOW) {
                last_slow = Some(now);
                let a = primary_anchor(&app);
                if let Some(n) = a.filter(|n| Some(*n) != anchor) {
                    log!("island: 자리 가운데 {:.0} · 위 {:.0} · 배율 {}{}", n.cx, n.top, n.scale, if anchor.is_some() { " (화면 구성이 바뀜)" } else { "" });
                    anchor = a;
                    moved = true;
                }
                let f = fullscreen(&own);
                if f.is_some() != full {
                    match &f {
                        Some(why) => log!("island: 전체 화면 앱 → 숨김 ({why})"),
                        None => log!("island: 전체 화면 앱 없음"),
                    }
                    full = f.is_some();
                }
                let b = anchor.and_then(|a| blocked(&a.rect(Mode::Pill).inflate(2.0 * a.scale), &own));
                if b.is_some() != block {
                    match &b {
                        Some(c) => log!("island: 앞 창({c})이 자리를 덮음 → 손잡이"),
                        None => log!("island: 자리가 비었음"),
                    }
                    block = b.is_some();
                }
            }
            let Some(a) = anchor else { continue };
            let (mode, alert) = {
                let s = app.state::<IslandState>();
                let mut s = s.0.lock().unwrap();
                let i = Inputs {
                    enabled: s.enabled,
                    has_item: s.has_item,
                    waiting: s.waiting,
                    fullscreen: full,
                    blocked: block,
                    cursor: cursor(),
                    button_down: button_down(),
                    now,
                };
                let m = s.logic.step(&i, &a);
                let alert = s.logic.alert(now);
                s.mode = m;
                s.alert = alert;
                (m, alert)
            };
            let open = a.rect(Mode::Open);
            if mode != applied {
                let grow = mode.area() >= applied.area();
                log!("island: {} → {}", applied.name(), mode.name());
                if grow {
                    // 커질 땐 창부터 키우고 그 안에서 CSS가 펼친다
                    place(me, &a, mode, open);
                    pending = None;
                } else {
                    // 작아질 땐 CSS가 다 줄인 뒤에 창을 줄인다
                    pending = Some((mode, now + SHRINK_DELAY));
                }
                let _ = app.emit_to(ISLAND, "island", json!({ "mode": mode.name(), "alert": alert }));
                applied = mode;
                applied_alert = alert;
            } else if alert != applied_alert {
                let _ = app.emit_to(ISLAND, "island", json!({ "mode": mode.name(), "alert": alert }));
                applied_alert = alert;
            }
            if let Some((m, at)) = pending {
                if now >= at {
                    place(me, &a, m, open);
                    pending = None;
                }
            } else if moved || last_slow == Some(now) {
                // 모니터·DPI가 바뀌어 창이 어긋났으면 바로잡는다 (DPI가 바뀌면 Windows가 창 크기를 바꾼다)
                if applied != Mode::Hidden && (moved || !same_rect(me, &a.rect(applied))) {
                    if !moved && !misplaced_logged {
                        // 한 번만: Windows가 크기를 고집하거나(최소 크기) DPI가 싸우면 여기서 보인다
                        misplaced_logged = true;
                        log!("island: 창이 어긋나 있음 — 원하는 {:?} · 실제 {:?}", a.rect(applied), rect_of(hwnd(me)));
                    }
                    place(me, &a, applied, open);
                }
            }
            if applied != Mode::Hidden && now.duration_since(last_raise) >= Duration::from_secs(5) {
                last_raise = now;
                raise(me);
            }
        }
    }

}

#[cfg(test)]
mod tests {
    use super::*;

    const A: Anchor = Anchor { cx: 1000.0, top: 0.0, scale: 1.0 };

    fn inputs(now: Instant) -> Inputs {
        Inputs { enabled: true, has_item: true, waiting: false, fullscreen: false, blocked: false, cursor: Some((10.0, 900.0)), button_down: false, now }
    }

    #[test]
    fn hidden_without_song_or_when_off_or_fullscreen() {
        let t = Instant::now();
        let mut l = Logic::default();
        assert_eq!(l.step(&Inputs { has_item: false, ..inputs(t) }, &A), Mode::Hidden);
        assert_eq!(l.step(&Inputs { enabled: false, ..inputs(t) }, &A), Mode::Hidden);
        assert_eq!(l.step(&Inputs { fullscreen: true, ..inputs(t) }, &A), Mode::Hidden);
        assert_eq!(l.step(&inputs(t), &A), Mode::Pill);
    }

    #[test]
    fn hover_opens_after_dwell_and_closes_after_leaving() {
        let t = Instant::now();
        let mut l = Logic::default();
        let on_pill = Some((1000.0, 10.0));
        assert_eq!(l.step(&Inputs { cursor: on_pill, ..inputs(t) }, &A), Mode::Pill);
        // 스치기만 하면 그대로
        assert_eq!(l.step(&Inputs { cursor: on_pill, ..inputs(t + Duration::from_millis(100)) }, &A), Mode::Pill);
        assert_eq!(l.step(&Inputs { cursor: on_pill, ..inputs(t + Duration::from_millis(160)) }, &A), Mode::Open);
        // 펼쳐진 자리 안(버튼 쪽)으로 내려가도 그대로
        assert_eq!(l.step(&Inputs { cursor: Some((1150.0, 160.0)), ..inputs(t + Duration::from_millis(400)) }, &A), Mode::Open);
        // 나가서 0.35초 지나야 접는다
        let out = Some((1000.0, 600.0));
        assert_eq!(l.step(&Inputs { cursor: out, ..inputs(t + Duration::from_millis(500)) }, &A), Mode::Open);
        assert_eq!(l.step(&Inputs { cursor: out, ..inputs(t + Duration::from_millis(800)) }, &A), Mode::Open);
        assert_eq!(l.step(&Inputs { cursor: out, ..inputs(t + Duration::from_millis(860)) }, &A), Mode::Pill);
    }

    #[test]
    fn no_hover_while_dragging_a_window() {
        let t = Instant::now();
        let mut l = Logic::default();
        let on_pill = Some((1000.0, 10.0));
        for ms in [0, 200, 400] {
            assert_eq!(l.step(&Inputs { cursor: on_pill, button_down: true, ..inputs(t + Duration::from_millis(ms)) }, &A), Mode::Pill);
        }
    }

    #[test]
    fn track_change_peeks_four_seconds_but_not_first_song() {
        let t = Instant::now();
        let mut l = Logic::default();
        l.track(Some(1), false, t);
        assert_eq!(l.step(&inputs(t), &A), Mode::Pill);
        l.track(Some(2), false, t);
        assert_eq!(l.step(&inputs(t + Duration::from_secs(1)), &A), Mode::Open);
        assert!(l.alert(t + Duration::from_secs(1)));
        assert_eq!(l.step(&inputs(t + Duration::from_millis(4100)), &A), Mode::Pill);
    }

    #[test]
    fn peek_stays_a_handle_over_a_maximized_window() {
        let t = Instant::now();
        let mut l = Logic::default();
        l.track(Some(1), false, t);
        l.track(Some(2), false, t);
        assert_eq!(l.step(&Inputs { blocked: true, ..inputs(t) }, &A), Mode::Handle);
        assert!(l.alert(t)); // 손잡이가 깜빡여 알린다
        // 덮던 창이 비켜나면 남은 시간만큼 펼친다
        assert_eq!(l.step(&inputs(t + Duration::from_secs(1)), &A), Mode::Open);
    }

    #[test]
    fn click_elsewhere_dismisses_peek() {
        let t = Instant::now();
        let mut l = Logic::default();
        l.track(Some(1), false, t);
        l.track(Some(2), false, t);
        assert_eq!(l.step(&inputs(t), &A), Mode::Open);
        assert_eq!(l.step(&Inputs { button_down: true, ..inputs(t + Duration::from_millis(500)) }, &A), Mode::Pill);
    }

    #[test]
    fn blocked_shows_handle_and_waiting_opens_only_when_free() {
        let t = Instant::now();
        let mut l = Logic::default();
        assert_eq!(l.step(&Inputs { blocked: true, ..inputs(t) }, &A), Mode::Handle);
        assert_eq!(l.step(&Inputs { blocked: true, waiting: true, ..inputs(t) }, &A), Mode::Handle);
        assert_eq!(l.step(&Inputs { waiting: true, ..inputs(t) }, &A), Mode::Open);
        // 손잡이에 마우스를 올리면 펼친다
        let on_handle = Some((1000.0, 1.0));
        assert_eq!(l.step(&Inputs { blocked: true, cursor: on_handle, ..inputs(t) }, &A), Mode::Handle);
        assert_eq!(l.step(&Inputs { blocked: true, cursor: on_handle, ..inputs(t + Duration::from_millis(230)) }, &A), Mode::Open);
    }

    #[test]
    fn rects_follow_scale_and_center() {
        let a = Anchor { cx: 1920.0, top: 48.0, scale: 1.5 };
        let r = a.rect(Mode::Open);
        assert_eq!((r.w, r.h, r.y), (660.0, 264.0, 48.0));
        assert_eq!(r.x + r.w / 2.0, 1920.0);
    }
}

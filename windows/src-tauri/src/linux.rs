//! Linux에서만 필요한 것 (세션 D-Bus): 트레이를 보여 줄 곳이 있는지 · 처음 닫았을 때 한 번 띄우는 알림.
//! 트레이 아이콘은 누름을 알려 주지 않아(AppIndicator) 미니 플레이어를 열 수 없다 → Linux의 트레이는 메뉴뿐이다.

use std::collections::HashMap;

use zbus::blocking::Connection;
use zbus::zvariant::Value;

use crate::log;

/// 트레이 아이콘을 보여 줄 곳이 있는지. GNOME은 확장(AppIndicator)을 켜야 생긴다.
/// 없는데 창을 숨기면 조작할 길도 끌 길도 없이 소리만 난다 → 그때는 닫기가 종료다 (shell.rs)
pub fn has_tray() -> bool {
    let ask = || -> zbus::Result<bool> {
        let bus = Connection::session()?;
        let dbus = "org.freedesktop.DBus";
        bus.call_method(Some(dbus), "/org/freedesktop/DBus", Some(dbus), "NameHasOwner", &("org.kde.StatusNotifierWatcher",))?.body().deserialize()
    };
    ask().unwrap_or_else(|e| {
        log!("tray: 확인 실패 {e}");
        false
    })
}

/// 데스크톱 알림 하나 (알림을 받는 프로그램이 없으면 로그만)
pub fn notify(body: &str) {
    let name = "org.freedesktop.Notifications";
    let send = || -> zbus::Result<()> {
        let hints: HashMap<&str, Value> = HashMap::from([("desktop-entry", Value::from("midify-desktop"))]);
        let args = ("midify", 0u32, "midify-desktop", "midify", body, Vec::<&str>::new(), hints, -1i32);
        Connection::session()?.call_method(Some(name), "/org/freedesktop/Notifications", Some(name), "Notify", &args)?;
        Ok(())
    };
    if let Err(e) = send() {
        log!("notify: 실패 {e}");
    }
}

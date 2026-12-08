//! 진단 로그: %LOCALAPPDATA%\dev.midify.windows\logs\midify.log (1MB를 넘으면 midify.old.log로 한 번 밀어 둔다).
//! 실제 Windows PC에서 확인할 때 이 파일을 본다 (트레이 › 문제 해결 › 로그 폴더 열기).

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static FILE: Mutex<Option<File>> = Mutex::new(None);
static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("midify.log");
    if std::fs::metadata(&path).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        let _ = std::fs::rename(&path, dir.join("midify.old.log"));
    }
    if let Ok(f) = OpenOptions::new().create(true).append(true).open(&path) {
        *FILE.lock().unwrap() = Some(f);
    }
    *DIR.lock().unwrap() = Some(dir);
}

pub fn dir() -> Option<PathBuf> {
    DIR.lock().unwrap().clone()
}

/// UTC 시각 '2026-12-05 09:41:07'
fn stamp() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rem) = (secs / 86_400, secs % 86_400);
    // 1970-01-01부터 지난 날 수 → 날짜 (Howard Hinnant의 civil_from_days)
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}", rem / 3600, rem / 60 % 60, rem % 60)
}

pub fn write(line: &str) {
    let text = format!("{} {}\n", stamp(), line);
    if cfg!(debug_assertions) {
        eprint!("{text}");
    }
    if let Some(f) = FILE.lock().unwrap().as_mut() {
        let _ = f.write_all(text.as_bytes());
    }
}

#[macro_export]
macro_rules! log {
    ($($arg:tt)*) => { $crate::log::write(&format!($($arg)*)) };
}

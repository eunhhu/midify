//! 껍데기가 직접 그리는 글자의 언어 (한국어 · 영어 · 일본어)와 문구. 앱에 든 화면(ui/)의 문구는 ui/i18n.js에 있다.
//!
//! - 웹이 desktop_state로 알려 주는 화면 언어(lang)를 따르고, prefs.json에 적어 두었다가 다음엔 웹이 뜨기 전부터 쓴다
//! - 받은 적이 없으면 (처음 켰거나 예전 웹) 시스템 언어, 셋 중에 없으면 영어
//! - 번역된 글자를 들고 있지 않는다: 문구(Text)를 들고 있다가 보여 줄 때 지금 언어로 꺼낸다 → 언어를 바꾸면 이미 뜬 오류도 바뀐다
//! - 로그는 언어와 상관없이 한국어 (받아 보는 사람이 같다)

use std::sync::Mutex;

use tauri::AppHandle;

use crate::{config, log};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Lang {
    Ko,
    En,
    Ja,
}

impl Lang {
    pub fn code(self) -> &'static str {
        match self {
            Lang::Ko => "ko",
            Lang::En => "en",
            Lang::Ja => "ja",
        }
    }

    /// 'ko' · 'ko-KR' · 'ja_JP.UTF-8' → 셋 중 하나 (아니면 None)
    pub fn parse(s: &str) -> Option<Lang> {
        match s.split(['-', '_', '.']).next()?.to_ascii_lowercase().as_str() {
            "ko" => Some(Lang::Ko),
            "en" => Some(Lang::En),
            "ja" => Some(Lang::Ja),
            _ => None,
        }
    }

    /// Windows 언어 번호(LANGID): 아래 10비트가 언어, 위가 지역
    #[cfg_attr(not(windows), allow(dead_code))]
    fn from_langid(id: u16) -> Lang {
        match id & 0x3ff {
            0x12 => Lang::Ko,
            0x11 => Lang::Ja,
            _ => Lang::En,
        }
    }
}

/// Windows 표시 언어 (날짜·숫자의 지역 형식이 아니라)
#[cfg(windows)]
fn system() -> Lang {
    Lang::from_langid(unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() })
}

/// Linux (맥에서 개발할 때도)
#[cfg(not(windows))]
fn system() -> Lang {
    ["LC_ALL", "LC_MESSAGES", "LANG"].iter().filter_map(|k| std::env::var(k).ok()).find(|v| !v.is_empty()).and_then(|v| Lang::parse(&v)).unwrap_or(Lang::En)
}

struct State {
    current: Lang,
    /// prefs.json에 적어 둔 것 (웹이 마지막으로 알려 준 언어)
    saved: Option<Lang>,
}

static STATE: Mutex<State> = Mutex::new(State { current: Lang::En, saved: None });

impl State {
    fn new(saved: Option<&str>, system: Lang) -> State {
        let saved = saved.and_then(Lang::parse);
        State { current: saved.unwrap_or(system), saved }
    }

    /// 웹이 보낸 언어 → (적어 둬야 하는지, 화면 글자를 다시 써야 하는지). 시스템 언어와 같아도 처음 받은 값은 적어 둔다
    fn receive(&mut self, lang: Lang) -> (bool, bool) {
        let r = (self.saved != Some(lang), self.current != lang);
        self.saved = Some(lang);
        self.current = lang;
        r
    }
}

/// 켤 때, 창·트레이를 만들기 전에
pub fn init(saved: Option<&str>) {
    *STATE.lock().unwrap() = State::new(saved, system());
}

pub fn current() -> Lang {
    STATE.lock().unwrap().current
}

/// 웹이 보낸 화면 언어 (1초마다 올 수 있다). 예전 웹은 보내지 않고, 모르는 언어면 쓰던 대로 둔다. 글자를 다시 써야 하면 true
pub fn from_web(app: &AppHandle, lang: Option<&str>) -> bool {
    let Some(lang) = lang.and_then(Lang::parse) else { return false };
    let (save, changed) = STATE.lock().unwrap().receive(lang);
    if save {
        let mut prefs = config::load_prefs(app);
        prefs.lang = Some(lang.code().into());
        config::save_prefs(app, &prefs);
        log!("prefs: lang={}", lang.code());
    }
    changed
}

/// 세 언어로 된 문구 하나. 값이 들어갈 자리는 {version}처럼 이름으로 (언어마다 어순이 다르다)
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Text {
    ko: &'static str,
    en: &'static str,
    ja: &'static str,
}

impl Text {
    pub fn of(&self, lang: Lang) -> &'static str {
        match lang {
            Lang::Ko => self.ko,
            Lang::En => self.en,
            Lang::Ja => self.ja,
        }
    }

    /// 지금 언어로
    pub fn t(&self) -> &'static str {
        self.of(current())
    }

    pub fn fill(&self, lang: Lang, name: &str, value: &str) -> String {
        self.of(lang).replace(&format!("{{{name}}}"), value)
    }
}

/// 한 언어라도 빠지면 컴파일되지 않는다. 자리 표시자가 서로 같은지는 아래 테스트가 본다
macro_rules! texts {
    ($($(#[$attr:meta])* $name:ident { ko: $ko:literal, en: $en:literal, ja: $ja:literal })*) => {
        $($(#[$attr])* pub const $name: Text = Text { ko: $ko, en: $en, ja: $ja };)*
        #[cfg(test)]
        const ALL: &[(&str, Text)] = &[$((stringify!($name), $name)),*];
    };
}

texts! {
    // ---- 트레이 메뉴
    NOTHING_PLAYING { ko: "재생 중인 곡 없음", en: "Nothing is playing", ja: "再生中の曲はありません" }
    PLAY { ko: "재생", en: "Play", ja: "再生" }
    PAUSE { ko: "일시정지", en: "Pause", ja: "一時停止" }
    NEXT { ko: "다음 곡", en: "Next", ja: "次の曲" }
    PREV { ko: "이전 곡", en: "Previous", ja: "前の曲" }
    OPEN { ko: "midify 열기", en: "Open midify", ja: "midifyを開く" }
    OVERLAY { ko: "화면 위 오버레이", en: "On-screen overlay", ja: "画面上のオーバーレイ" }
    TROUBLESHOOTING { ko: "문제 해결", en: "Troubleshooting", ja: "トラブルシューティング" }
    NATIVE_MEDIA {
        ko: "미디어 키를 앱이 직접 처리 (다시 켜면 적용)",
        en: "Let midify handle media keys (applies after restart)",
        ja: "メディアキーをアプリで直接処理 (再起動後に適用)"
    }
    OPEN_LOGS { ko: "로그 폴더 열기", en: "Open log folder", ja: "ログフォルダーを開く" }
    QUIT { ko: "종료", en: "Quit", ja: "終了" }

    // ---- 창을 처음 닫았을 때의 알림 (Linux. Windows는 미니 플레이어가 알려 준다)
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    STILL_PLAYING {
        ko: "창을 닫아도 음악은 계속 나와요. 다시 열거나 끄려면 트레이 아이콘을 누르세요.",
        en: "Music keeps playing after you close the window. Use the tray icon to open midify again or quit.",
        ja: "ウィンドウを閉じても音楽は続きます。もう一度開くときや終了するときは、トレイアイコンを押してください。"
    }

    // ---- 트레이 메뉴의 업데이트 줄
    UPDATE_CHECK { ko: "업데이트 확인", en: "Check for updates", ja: "アップデートを確認" }
    UPDATE_DISABLED { ko: "자동 업데이트 꺼짐 (개발 빌드)", en: "Automatic updates off (dev build)", ja: "自動アップデートはオフ (開発ビルド)" }
    UPDATE_CHECKING { ko: "업데이트 확인 중…", en: "Checking for updates…", ja: "アップデートを確認中…" }
    UPDATE_DOWNLOADING { ko: "새 버전 받는 중… {percent}%", en: "Downloading the new version… {percent}%", ja: "新しいバージョンをダウンロード中… {percent}%" }
    UPDATE_READY { ko: "v{version} 설치하고 다시 시작", en: "Restart to install v{version}", ja: "v{version} をインストールして再起動" }
    UPDATE_MANUAL {
        ko: "새 버전 v{version} — 설치 파일 받기",
        en: "New version v{version} — download the installer",
        ja: "新しいバージョン v{version} — インストーラーをダウンロード"
    }
    UPDATE_INSTALLING { ko: "설치하는 중…", en: "Installing…", ja: "インストール中…" }
    UPDATE_LATEST { ko: "최신 버전이에요 · 다시 확인", en: "Up to date · Check again", ja: "最新バージョンです · もう一度確認" }

    // ---- 업데이트가 안 된 까닭 (미니 플레이어와 웹 설정 화면에 나온다). {error}는 시스템이 준 글자 그대로
    REINSTALL {
        ko: "설치 파일을 받아 다시 설치해 주세요",
        en: "Download the installer and install it again",
        ja: "インストーラーをダウンロードして、もう一度インストールしてください"
    }
    NO_APP_YET { ko: "아직 올린 앱이 없어요", en: "No app has been uploaded yet", ja: "アプリはまだアップロードされていません" }
    NO_SERVER { ko: "서버에 닿지 못했어요", en: "Couldn't reach the server", ja: "サーバーに接続できませんでした" }
    NO_INFO { ko: "업데이트 정보를 받지 못했어요", en: "Couldn't get the update info", ja: "アップデート情報を取得できませんでした" }
    BAD_INFO { ko: "업데이트 정보를 읽지 못했어요", en: "Couldn't read the update info", ja: "アップデート情報を読み取れませんでした" }
    BAD_SIGNATURE {
        ko: "서명이 맞지 않는 업데이트라 설치하지 않았어요",
        en: "The update wasn't installed because its signature doesn't match",
        ja: "署名が一致しないため、アップデートをインストールしませんでした"
    }
    BAD_ADDRESS { ko: "업데이트 주소가 이상해요", en: "The update address doesn't look right", ja: "アップデートのアドレスが正しくありません" }
    NO_FOLDER { ko: "업데이트 폴더를 만들지 못했어요: {error}", en: "Couldn't create the update folder: {error}", ja: "アップデート用のフォルダーを作成できませんでした: {error}" }
    NO_DOWNLOAD { ko: "새 버전을 받지 못했어요", en: "Couldn't download the new version", ja: "新しいバージョンをダウンロードできませんでした" }
    NO_WRITE { ko: "파일을 쓰지 못했어요: {error}", en: "Couldn't write the file: {error}", ja: "ファイルを書き込めませんでした: {error}" }
    CUT_OFF {
        ko: "받는 중에 끊겼어요. 잠시 후 다시 해 주세요",
        en: "The download was interrupted. Try again in a moment",
        ja: "ダウンロードが途中で切れました。しばらくしてからもう一度お試しください"
    }
    DAMAGED {
        ko: "받은 파일이 손상됐어요. 잠시 후 다시 해 주세요",
        en: "The downloaded file is damaged. Try again in a moment",
        ja: "ダウンロードしたファイルが壊れています。しばらくしてからもう一度お試しください"
    }
    NO_MOVE { ko: "파일을 옮기지 못했어요: {error}", en: "Couldn't move the file: {error}", ja: "ファイルを移動できませんでした: {error}" }
    NO_INSTALL { ko: "설치하지 못했어요: {error}", en: "Couldn't install: {error}", ja: "インストールできませんでした: {error}" }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 문구 속 자리 표시자 이름들 (순서는 언어마다 달라도 된다)
    fn slots(s: &str) -> Vec<&str> {
        let mut v: Vec<&str> = s.split('{').skip(1).filter_map(|p| p.split_once('}').map(|(name, _)| name)).collect();
        v.sort();
        v
    }

    #[test]
    fn every_text_is_complete() {
        for (name, t) in ALL {
            for l in [Lang::Ko, Lang::En, Lang::Ja] {
                assert!(!t.of(l).trim().is_empty(), "{name} {l:?}: 비었음");
                assert_eq!(slots(t.of(l)), slots(t.ko), "{name} {l:?}: 자리 표시자가 다름");
            }
            for l in [Lang::En, Lang::Ja] {
                assert!(!t.of(l).chars().any(|c| ('가'..='힣').contains(&c)), "{name} {l:?}: 한국어가 남음");
            }
        }
    }

    #[test]
    fn parses_language_tags() {
        assert_eq!(Lang::parse("ko"), Some(Lang::Ko));
        assert_eq!(Lang::parse("ja_JP.UTF-8"), Some(Lang::Ja));
        assert_eq!(Lang::parse("EN-us"), Some(Lang::En));
        for s in ["", "C.UTF-8", "fr-FR", "kok-IN", "jav"] {
            assert_eq!(Lang::parse(s), None, "{s}");
        }
    }

    #[test]
    fn reads_windows_langid() {
        assert_eq!(Lang::from_langid(0x0412), Lang::Ko); // ko-KR
        assert_eq!(Lang::from_langid(0x0411), Lang::Ja); // ja-JP
        assert_eq!(Lang::from_langid(0x0809), Lang::En); // en-GB
        assert_eq!(Lang::from_langid(0x040c), Lang::En); // fr-FR → 영어
    }

    #[test]
    fn web_language_wins_and_is_saved_once() {
        // 받은 적이 없으면 시스템 언어, 적어 둔 게 이상해도 시스템 언어
        assert_eq!(State::new(None, Lang::Ja).current, Lang::Ja);
        assert_eq!(State::new(Some("fr"), Lang::En).current, Lang::En);
        assert_eq!(State::new(Some("ko"), Lang::En).current, Lang::Ko);

        let mut s = State::new(None, Lang::Ko);
        assert_eq!(s.receive(Lang::Ko), (true, false)); // 같은 언어라도 처음 받으면 적어 둔다
        assert_eq!(s.receive(Lang::Ko), (false, false)); // 1초마다 와도 다시 쓰지 않는다
        assert_eq!(s.receive(Lang::Ja), (true, true));
        assert_eq!(s.current, Lang::Ja);
    }
}

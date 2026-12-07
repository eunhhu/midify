// 앱 명령은 권한 목록에 올려야 원격 페이지(midify 서버)에서 부를 수 있다 → capabilities/·main.rs의 런타임 권한이 이 이름을 쓴다
fn main() {
    for key in ["MIDIFY_SERVER", "MIDIFY_BUILD", "MIDIFY_UPDATE_KEY"] {
        println!("cargo:rerun-if-env-changed={key}");
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["desktop_state", "desktop_app", "mini_ready", "mini_command"]),
    ))
    .expect("tauri build");
}

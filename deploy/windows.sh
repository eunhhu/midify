#!/bin/sh
# Windows 앱을 이 맥에서 교차 빌드해(cargo-xwin + NSIS) 설치 파일을 서버에 올린다 → Windows에서 첫 화면을 열면 'Windows 앱 받기' (GET /api/download/windows).
# 코드 서명 인증서가 없어 서명 안 된 설치 파일이다: 받은 사람은 처음 한 번 SmartScreen 'Windows의 PC 보호' › '추가 정보' › '실행'.
# 사용자 단위 설치(%LOCALAPPDATA%\midify)라 관리자 권한은 필요 없다. WebView2가 없는 PC면 설치 중에 받아 깐다.
# 자동 업데이트: 빌드 번호(UTC 시각 yyyymmddHHMM)를 박고, 설치 파일의 sha256을 맥 앱과 같은 키로 서명해(sign-windows) 같이 올린다.
#   깔린 앱이 빌드 번호를 비교해 받아서 확인(sha256 + Ed25519 서명) 뒤 끌 때 조용히 설치한다 (windows/src-tauri/src/updater.rs).
#   서명 키: MIDIFY_UPDATE_KEY_FILE (기본 ~/.config/midify/update-signing.key, 맥 앱과 같은 키. 이 맥 밖으로 내보내지 않는다)
#   ./deploy/windows.sh            빌드 → data/downloads → 서버(DEPLOY_HOST)의 ~/work/midify/data/downloads
#   ./deploy/windows.sh --local    서버에 올리지 않고 이 컴퓨터의 data/downloads에만
# 앱에 박히는 서버 주소: MIDIFY_SERVER (https://…). 올릴 곳: DEPLOY_HOST (ssh 호스트, --local이면 필요 없음).
#   둘 다 deploy/local.env에 적어 두면 매번 안 줘도 된다 (deploy/local.env.example)
# 버전 글자는 windows/src-tauri/tauri.conf.json의 version (업데이트 판단은 빌드 번호로 한다).
#   친구들이 보는 '새 버전 v…' 글자가 달라 보이게, 올릴 때마다 version도 올려 둔다 (같은 버전 위에 설치하는 것도 된다)
#
# 처음 한 번 (이 맥에):
#   brew install nsis llvm
#   rustup target add x86_64-pc-windows-msvc
#   cargo install --locked cargo-xwin        (처음 빌드할 때 MSVC CRT·Windows SDK를 받아 ~/Library/Caches/cargo-xwin에 둔다)
set -eu
cd "$(dirname "$0")/.."
if [ -f deploy/local.env ]; then . ./deploy/local.env; fi
SERVER=${MIDIFY_SERVER:?'앱에 박을 서버 주소를 MIDIFY_SERVER로 (deploy/local.env.example 참고)'}
HOST=${DEPLOY_HOST:-}
[ "${1:-}" = "--local" ] || : "${HOST:?'올릴 서버(ssh 호스트)를 DEPLOY_HOST로 (--local이면 필요 없음)'}"
KEY=${MIDIFY_UPDATE_KEY_FILE:-$HOME/.config/midify/update-signing.key}
TARGET=x86_64-pc-windows-msvc
ROOT=$(pwd)
OUT="$ROOT/data/downloads"
EXE="$OUT/midify-windows-setup.exe"
META="$OUT/midify-windows.json"
BUILD=$(date -u +%Y%m%d%H%M) # 늘 커지는 빌드 번호 = 업데이트 판단 기준
PUBKEY=$(xcrun swift "$ROOT/deploy/update-sign.swift" pubkey "$KEY")

# clang-cl·llvm-rc·lld-link (Homebrew LLVM)
export PATH="/opt/homebrew/opt/llvm/bin:/opt/homebrew/opt/lld/bin:$HOME/.cargo/bin:$PATH"
# makensis(3.13)는 로케일이 비어 있으면(LANG 없음: 자동화·ssh 셸) 문자 변환에서 bad_alloc으로 죽는다
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
for tool in makensis cargo-xwin clang-cl node; do
  command -v "$tool" >/dev/null || { echo "$tool 이 없어요 (이 파일 위쪽 '처음 한 번' 참고)" >&2; exit 1; }
done

cd windows
[ -d node_modules/@tauri-apps/cli ] || bun install
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' src-tauri/tauri.conf.json)
[ -n "$VERSION" ] || { echo "tauri.conf.json에서 version을 못 읽었어요" >&2; exit 1; }

MIDIFY_SERVER="$SERVER" MIDIFY_BUILD="$BUILD" MIDIFY_UPDATE_KEY="$PUBKEY" \
  node node_modules/@tauri-apps/cli/tauri.js build --runner cargo-xwin --target "$TARGET" --bundles nsis
SETUP="src-tauri/target/$TARGET/release/bundle/nsis/midify_${VERSION}_x64-setup.exe"
[ -f "$SETUP" ] || { echo "설치 파일이 없어요: $SETUP" >&2; exit 1; }

mkdir -p "$OUT"
rm -f "$EXE" "$META"
cp "$SETUP" "$EXE"
SHA=$(shasum -a 256 "$EXE" | cut -d' ' -f1)
SIG=$(xcrun swift "$ROOT/deploy/update-sign.swift" sign-windows "$KEY" "$BUILD" "$SHA")
printf '{"version":"%s","build":%s,"sha256":"%s","signature":"%s"}\n' "$VERSION" "$BUILD" "$SHA" "$SIG" >"$META"
echo "midify Windows $VERSION build $BUILD ($SERVER) → $EXE ($(du -h "$EXE" | cut -f1))"
[ "${1:-}" = "--local" ] && exit 0

# 받는 중인 사람이 반쪽 파일을 받지 않게: 임시 이름으로 올린 뒤 한 번에 바꿔 끼운다 (json은 마지막: 새 해시가 새 파일보다 먼저 보이지 않게)
ssh "$HOST" 'mkdir -p work/midify/data/downloads'
scp -q "$EXE" "$HOST:work/midify/data/downloads/midify-windows-setup.exe.part"
scp -q "$META" "$HOST:work/midify/data/downloads/midify-windows.json.part"
ssh "$HOST" 'cd work/midify/data/downloads && mv -f midify-windows-setup.exe.part midify-windows-setup.exe && mv -f midify-windows.json.part midify-windows.json'
echo "uploaded to $HOST"

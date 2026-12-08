#!/bin/sh
# 맥 앱을 배포용으로 빌드해 dmg로 묶어 서버에 올린다 → 맥에서 첫 화면을 열면 'Mac 앱 받기' 버튼이 뜬다 (GET /api/download/mac).
# dmg를 열면 배경 그림 위에 midify와 응용 프로그램 폴더가 나란히 있고, 끌어다 놓으면 설치 끝.
# 개발자 계정이 없어 ad-hoc 서명이다: 받은 사람은 처음 한 번 시스템 설정 › 개인정보 보호 및 보안 › '그래도 열기'.
# 자동 업데이트: 빌드 번호(UTC 시각 yyyymmddHHMM)를 박고, 앱 묶음(midify-mac.aar)을 서명해 같이 올린다.
#   이미 깔린 앱이 빌드 번호를 비교해 받아서 확인(sha256 + Ed25519 서명) 뒤 끌 때 바꿔 끼운다 (macos/Midify/Core/Updater.swift).
#   서명 키: MIDIFY_UPDATE_KEY_FILE (기본 ~/.config/midify/update-signing.key, 처음 한 번 만든다. 이 맥 밖으로 내보내지 않는다)
#   ./deploy/mac.sh            빌드 → dmg → data/downloads → 서버(DEPLOY_HOST)의 ~/work/midify/data/downloads
#   ./deploy/mac.sh --local    서버에 올리지 않고 이 컴퓨터의 data/downloads에만 (로컬 서버로 확인할 때)
# 앱에 박히는 기본 서버 주소: MIDIFY_SERVER (https://…). 올릴 곳: DEPLOY_HOST (ssh 호스트, --local이면 필요 없음).
#   둘 다 deploy/local.env에 적어 두면 매번 안 줘도 된다 (deploy/local.env.example)
# 창 배치(아이콘 위치·배경)는 Finder에 AppleScript로 시킨다. 처음 한 번 '자동화' 허용을 물을 수 있고,
# 거절하면 배치 없이 평범한 창으로 만든다 (설치는 똑같이 된다).
set -eu
cd "$(dirname "$0")/.."
if [ -f deploy/local.env ]; then . ./deploy/local.env; fi
SERVER=${MIDIFY_SERVER:?'앱에 박을 서버 주소를 MIDIFY_SERVER로 (deploy/local.env.example 참고)'}
HOST=${DEPLOY_HOST:-}
[ "${1:-}" = "--local" ] || : "${HOST:?'올릴 서버(ssh 호스트)를 DEPLOY_HOST로 (--local이면 필요 없음)'}"
KEY=${MIDIFY_UPDATE_KEY_FILE:-$HOME/.config/midify/update-signing.key}
ROOT=$(pwd)
OUT="$ROOT/data/downloads"
DMG="$OUT/midify-mac.dmg"
AAR="$OUT/midify-mac.aar"
VOL=midify
BUILD=$(date -u +%Y%m%d%H%M) # 늘 커지는 빌드 번호 = 업데이트 판단 기준
PUBKEY=$(xcrun swift "$ROOT/deploy/update-sign.swift" pubkey "$KEY")

cd macos
xcodegen generate >/dev/null
# generic 대상: arm64 + x86_64 (인텔 맥 친구도)
xcodebuild -project Midify.xcodeproj -scheme Midify -configuration Release -derivedDataPath build/dd -destination generic/platform=macOS \
  MIDIFY_DEFAULT_SERVER="$SERVER" CURRENT_PROJECT_VERSION="$BUILD" MIDIFY_UPDATE_KEY="$PUBKEY" build -quiet
APP=build/dd/Build/Products/Release/midify.app
VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")

# ---- dmg: 앱 + 응용 프로그램 바로가기 + 숨긴 배경 그림
WORK=$(mktemp -d)
MOUNT=
cleanup() {
  [ -n "$MOUNT" ] && hdiutil detach "$MOUNT" -quiet -force 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

STAGE="$WORK/stage"
mkdir -p "$STAGE/.background"
ditto "$APP" "$STAGE/midify.app" # 서명·확장 속성 그대로
ln -s /Applications "$STAGE/Applications"
# 1x + 2x를 한 tiff에: 레티나 화면에서도 배경이 선명하게
tiffutil -cathidpicheck dmg/background.png dmg/background@2x.png -out "$STAGE/.background/background.tiff" >/dev/null
[ -f "$APP/Contents/Resources/AppIcon.icns" ] && cp "$APP/Contents/Resources/AppIcon.icns" "$STAGE/.VolumeIcon.icns"

hdiutil create -quiet -volname "$VOL" -srcfolder "$STAGE" -fs HFS+ -format UDRW -ov "$WORK/rw.dmg"
MOUNT=$(hdiutil attach -readwrite -noverify -noautoopen "$WORK/rw.dmg" | awk -F'\t' '/\/Volumes\// { print $NF; exit }')
DISK=$(basename "$MOUNT") # 같은 이름이 이미 붙어 있으면 'midify 1'처럼 바뀐다

if [ -f "$MOUNT/.VolumeIcon.icns" ]; then
  xcrun SetFile -c icnC "$MOUNT/.VolumeIcon.icns" 2>/dev/null || true
  xcrun SetFile -a C "$MOUNT" 2>/dev/null || true
fi

# 창 660×420 (배경 그림 크기) + 제목 막대. 아이콘 위치는 apps/web/scripts/make-icons.ts의 dmgBackgroundSvg와 같다.
# Finder가 막 붙은 볼륨을 아직 못 볼 때가 있어 몇 번 다시 해 본다. 끝내 안 되면 평범한 창으로 (설치는 똑같이 된다)
layout() {
  osascript 2>&1 <<EOF
tell application "Finder"
  tell disk "$DISK"
    open
    set current view of container window to icon view
    set toolbar visible of container window to false
    set statusbar visible of container window to false
    set the bounds of container window to {200, 120, 860, 568}
    set opts to the icon view options of container window
    set arrangement of opts to not arranged
    set icon size of opts to 120
    set text size of opts to 13
    set background picture of opts to file ".background:background.tiff"
    set position of item "midify.app" of container window to {170, 205}
    set position of item "Applications" of container window to {490, 205}
    close
    open
    update without registering applications
    delay 1
    close
  end tell
end tell
EOF
}
LAYOUT=skipped
for try in 1 2 3; do
  sleep 2
  if ERR=$(layout); then LAYOUT=ok; break; fi
done
if [ "$LAYOUT" = ok ]; then
  echo "dmg window layout: ok"
else
  echo "dmg window layout: SKIPPED — plain window ($ERR)" >&2
  [ "${MIDIFY_DMG_PLAIN_OK:-}" = 1 ] || { echo "배치 없이 올리려면 MIDIFY_DMG_PLAIN_OK=1" >&2; exit 1; }
fi

chmod -Rf go-w "$MOUNT" 2>/dev/null || true
rm -rf "$MOUNT/.fseventsd" "$MOUNT/.Trashes" 2>/dev/null || true
sync
hdiutil detach "$MOUNT" -quiet
MOUNT=

mkdir -p "$OUT"
rm -f "$OUT/midify-mac.zip" "$DMG" "$AAR"
hdiutil convert -quiet "$WORK/rw.dmg" -format UDZO -imagekey zlib-level=9 -o "$DMG"

# ---- 자동 업데이트 묶음: midify.app 통째로 (Apple Archive — 앱은 AppleArchive 프레임워크로 푼다, 외부 도구 없이)
aa archive -d "$(dirname "$APP")" -subdir midify.app -o "$AAR"
# 풀어서 서명이 살아 있는지 확인 (깨졌으면 올리지 않는다)
mkdir -p "$WORK/check"
aa extract -i "$AAR" -d "$WORK/check"
codesign --verify --deep --strict "$WORK/check/midify.app"
SHA=$(shasum -a 256 "$AAR" | cut -d' ' -f1)
SIG=$(xcrun swift "$ROOT/deploy/update-sign.swift" sign "$KEY" "$BUILD" "$SHA")
printf '{"version":"%s","build":%s,"sha256":"%s","signature":"%s"}\n' "$VERSION" "$BUILD" "$SHA" "$SIG" >"$OUT/midify-mac.json"
echo "midify $VERSION build $BUILD ($SERVER) → $DMG ($(du -h "$DMG" | cut -f1)), update $(du -h "$AAR" | cut -f1)"
[ "${1:-}" = "--local" ] && exit 0

# 받는 중인 사람이 반쪽 파일을 받지 않게: 임시 이름으로 올린 뒤 한 번에 바꿔 끼운다 (json은 마지막: 새 해시가 새 묶음보다 먼저 보이지 않게).
# 예전 zip은 지운다
ssh "$HOST" 'mkdir -p work/midify/data/downloads'
scp -q "$DMG" "$HOST:work/midify/data/downloads/midify-mac.dmg.part"
scp -q "$AAR" "$HOST:work/midify/data/downloads/midify-mac.aar.part"
scp -q "$OUT/midify-mac.json" "$HOST:work/midify/data/downloads/midify-mac.json.part"
ssh "$HOST" 'cd work/midify/data/downloads && mv -f midify-mac.dmg.part midify-mac.dmg && mv -f midify-mac.aar.part midify-mac.aar && mv -f midify-mac.json.part midify-mac.json && rm -f midify-mac.zip'
echo "uploaded to $HOST"

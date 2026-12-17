#!/bin/sh
# Linux 데스크톱 앱(.deb, x86_64)을 컨테이너에서 빌드해 서버에 올린다 → Linux에서 첫 화면을 열면 'Linux 앱 받기' (GET /api/download/linux).
# 앱은 Windows 앱과 같은 껍데기(windows/, Tauri)다. 다른 점은 windows/src-tauri/tauri.linux.conf.json과 src/linux.rs.
# 서버까지 혼자 돌리는 Linux 패키지(midify)는 이것과 별개다: deploy/package-linux.sh. 둘은 이름이 달라(midify-desktop) 같이 깔 수 있다.
# 새 버전: 패키지 설치엔 관리자 권한이 필요해 앱이 스스로 바꾸지 않는다. 6시간마다 빌드 번호를 비교해 트레이·설정에서 알리고, 누르면 브라우저로 받는다.
#   ./deploy/linux-app.sh            빌드 → data/downloads → 서버(DEPLOY_HOST)의 ~/work/midify/data/downloads
#   ./deploy/linux-app.sh --local    서버에 올리지 않고 이 컴퓨터의 data/downloads에만
# 앱에 박히는 서버 주소: MIDIFY_SERVER (https://…). 올릴 곳: DEPLOY_HOST (ssh 호스트, --local이면 필요 없음).
#   둘 다 deploy/local.env에 적어 두면 매번 안 줘도 된다 (deploy/local.env.example)
# 필요한 것: Docker (Docker Desktop · colima …). Apple Silicon이면 Rosetta를 켜 두면 훨씬 빠르다 (colima start --vm-type vz --vz-rosetta)
# 버전 글자는 windows/src-tauri/tauri.conf.json의 version (Windows 앱과 같이 쓴다)
set -eu
cd "$(dirname "$0")/.."
if [ -f deploy/local.env ]; then . ./deploy/local.env; fi
SERVER=${MIDIFY_SERVER:?'앱에 박을 서버 주소를 MIDIFY_SERVER로 (deploy/local.env.example 참고)'}
HOST=${DEPLOY_HOST:-}
[ "${1:-}" = "--local" ] || : "${HOST:?'올릴 서버(ssh 호스트)를 DEPLOY_HOST로 (--local이면 필요 없음)'}"
command -v docker >/dev/null || { echo "docker가 없어요 (이 파일 위쪽 '필요한 것' 참고)" >&2; exit 1; }
OUT=data/downloads
DEB="$OUT/midify-linux.deb"
META="$OUT/midify-linux.json"
BUILD=$(date -u +%Y%m%d%H%M) # 늘 커지는 빌드 번호 = 새 버전 판단 기준 (맥·Windows와 같은 방식)
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' windows/src-tauri/tauri.conf.json)
CLI=$(sed -n 's/.*"@tauri-apps\/cli": "\(.*\)".*/\1/p' windows/package.json)
[ -n "$VERSION" ] && [ -n "$CLI" ] || { echo "tauri.conf.json의 version이나 package.json의 @tauri-apps/cli를 못 읽었어요" >&2; exit 1; }

IMAGE=midify-linux-app
docker build --platform linux/amd64 --build-arg TAURI_CLI="$CLI" -t "$IMAGE" - <deploy/linux-app.Dockerfile

# 폴더를 마운트하지 않고 소스는 표준 입력, 결과는 표준 출력으로 주고받는다 (VM·원격 Docker에서도 되게). 컴파일한 것만 볼륨에 남겨 다음 빌드가 빠르다.
# 패키지 버전엔 빌드 번호를 붙인다: 글자가 같으면 apt가 '이미 최신'이라며 새 파일을 깔지 않는다
mkdir -p "$OUT"
rm -f "$DEB" "$META" "$DEB.part"
COPYFILE_DISABLE=1 tar --no-xattrs -C windows --exclude target --exclude gen -cf - src-tauri ui |
  docker run --rm -i --platform linux/amd64 -v midify-linux-app:/cache \
    -e CARGO_HOME=/cache/cargo -e CARGO_TARGET_DIR=/cache/target -e MIDIFY_SERVER="$SERVER" -e MIDIFY_BUILD="$BUILD" \
    "$IMAGE" sh -euc '
      mkdir /src && tar -xf - -C /src && cd /src/src-tauri
      rm -rf /cache/target/release/bundle
      tauri build --ci --bundles deb --config "{\"version\":\"$1\"}" -- --locked >&2
      cat /cache/target/release/bundle/deb/*.deb' sh "$VERSION+$BUILD" >"$DEB.part"
[ -s "$DEB.part" ] || { echo "패키지가 만들어지지 않았어요" >&2; exit 1; }
mv -f "$DEB.part" "$DEB"
printf '{"version":"%s","build":%s}\n' "$VERSION" "$BUILD" >"$META"
echo "midify Linux $VERSION build $BUILD ($SERVER) → $DEB ($(du -h "$DEB" | cut -f1))"
[ "${1:-}" = "--local" ] && exit 0

# 받는 중인 사람이 반쪽 파일을 받지 않게: 임시 이름으로 올린 뒤 한 번에 바꿔 끼운다 (json은 마지막: 새 빌드 번호가 새 파일보다 먼저 보이지 않게)
ssh "$HOST" 'mkdir -p work/midify/data/downloads'
scp -q "$DEB" "$HOST:work/midify/data/downloads/midify-linux.deb.part"
scp -q "$META" "$HOST:work/midify/data/downloads/midify-linux.json.part"
ssh "$HOST" 'cd work/midify/data/downloads && mv -f midify-linux.deb.part midify-linux.deb && mv -f midify-linux.json.part midify-linux.json'
echo "uploaded to $HOST"

#!/bin/sh
# mini(ssh mini, Mac mini)에 배포: 코드 복사 → 의존성 → 웹 빌드 → 서버 재시작 (launchd 사용자 에이전트).
# data/(DB·음원·로그)와 apps/server/.env는 건드리지 않는다. 처음 설치는 README의 '배포' 참고.
# DB·터널 에이전트는 처음 한 번만 올리고 그 뒤로는 그대로 둔다 (다시 띄우면 접속이 끊긴다).
# deploy/launchd/com.qucord.midify-db.plist(또는 -tunnel)를 바꿨다면 mini에서 직접 내렸다 올릴 것:
#   launchctl bootout gui/$(id -u)/com.qucord.midify-db && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.qucord.midify-db.plist
set -eu
HOST=${DEPLOY_HOST:-mini}
DIR=work/midify
cd "$(dirname "$0")/.."
rsync -az \
  --exclude node_modules --exclude /data --exclude .env --exclude .env.local --exclude dist \
  --exclude /macos --exclude /windows --exclude /.claude --exclude /.git --exclude .DS_Store --exclude '*.log' \
  ./ "$HOST:$DIR/"
ssh "$HOST" "set -e
  export PATH=/opt/homebrew/bin:\$PATH
  cd $DIR
  bun install --frozen-lockfile
  bun run --filter @midify/web build
  mkdir -p ~/Library/LaunchAgents data/logs
  for name in midify-db midify midify-tunnel; do
    sed \"s#__HOME__#\$HOME#g\" deploy/launchd/com.qucord.\$name.plist > ~/Library/LaunchAgents/com.qucord.\$name.plist
  done
  dom=gui/\$(id -u)
  launchctl print \$dom/com.qucord.midify-db >/dev/null 2>&1 || launchctl bootstrap \$dom ~/Library/LaunchAgents/com.qucord.midify-db.plist
  # 터널도 DB처럼 처음 한 번만 (설정·인증 파일 data/cloudflared/가 있을 때)
  if [ -f data/cloudflared/config.yml ]; then
    launchctl print \$dom/com.qucord.midify-tunnel >/dev/null 2>&1 || launchctl bootstrap \$dom ~/Library/LaunchAgents/com.qucord.midify-tunnel.plist
  fi
  # 서버: plist가 바뀌었을 수 있으니 내렸다가 (다 내려갈 때까지 기다려) 다시 올린다
  if launchctl print \$dom/com.qucord.midify >/dev/null 2>&1; then
    launchctl bootout \$dom/com.qucord.midify || true
    for i in 1 2 3 4 5 6 7 8 9 10; do
      launchctl print \$dom/com.qucord.midify >/dev/null 2>&1 || break
      sleep 1
    done
  fi
  launchctl bootstrap \$dom ~/Library/LaunchAgents/com.qucord.midify.plist
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    curl -fsS -o /dev/null http://127.0.0.1:18780/api/health && echo 'midify up' && exit 0
    sleep 2
  done
  tail -n 30 data/logs/midify.log
  exit 1"

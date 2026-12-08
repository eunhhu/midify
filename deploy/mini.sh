#!/bin/sh
# 맥(Mac mini 등)에 배포: 코드 복사 → 의존성 → 웹 빌드 → 서버 재시작 (launchd 사용자 에이전트, sudo 불필요).
# 서버의 ~/work/midify에 올린다. data/(DB·음원·로그)와 apps/server/.env는 건드리지 않는다. 처음 설치는 README의 '내 서버로 운영하기'.
#   DEPLOY_HOST=<ssh 호스트> ./deploy/mini.sh    (또는 deploy/local.env에 적어 두기: deploy/local.env.example)
#   MIDIFY_LABEL     launchd 이름 앞부분 (기본 dev.midify → dev.midify.midify, dev.midify.midify-db, dev.midify.midify-tunnel)
#   MIDIFY_CONTACT   로그인 화면에 보일 계정 요청 메일 주소 (없으면 '관리자에게 받으세요'만)
#   MIDIFY_PORT      다 떴는지 볼 서버 포트 (없으면 서버의 apps/server/.env PORT, 그것도 없으면 3000)
# DB·터널 에이전트는 처음 한 번만 올리고 그 뒤로는 그대로 둔다 (다시 띄우면 접속이 끊긴다).
# deploy/launchd/midify-db.plist(또는 -tunnel)를 바꿨다면 서버에서 직접 내렸다 올릴 것:
#   launchctl bootout gui/$(id -u)/<LABEL>.midify-db && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<LABEL>.midify-db.plist
set -eu
cd "$(dirname "$0")/.."
if [ -f deploy/local.env ]; then . ./deploy/local.env; fi
HOST=${DEPLOY_HOST:?'올릴 서버(ssh 호스트)를 DEPLOY_HOST로 (deploy/local.env.example 참고)'}
LABEL=${MIDIFY_LABEL:-dev.midify}
CONTACT=${MIDIFY_CONTACT:-}
PORT=${MIDIFY_PORT:-}
DIR=work/midify
rsync -az \
  --exclude node_modules --exclude /data --exclude .env --exclude .env.local --exclude local.env --exclude '*.local.md' --exclude dist \
  --exclude /macos --exclude /windows --exclude /.claude --exclude /.git --exclude .DS_Store --exclude '*.log' \
  ./ "$HOST:$DIR/"
ssh "$HOST" "set -e
  export PATH=/opt/homebrew/bin:\$PATH
  cd $DIR
  bun install --frozen-lockfile
  VITE_CONTACT_EMAIL='$CONTACT' bun run --filter @midify/web build
  mkdir -p ~/Library/LaunchAgents data/logs
  for name in midify-db midify midify-tunnel; do
    sed -e \"s#__HOME__#\$HOME#g\" -e 's#__LABEL__#$LABEL#g' deploy/launchd/\$name.plist > ~/Library/LaunchAgents/$LABEL.\$name.plist
  done
  dom=gui/\$(id -u)
  launchctl print \$dom/$LABEL.midify-db >/dev/null 2>&1 || launchctl bootstrap \$dom ~/Library/LaunchAgents/$LABEL.midify-db.plist
  # 터널도 DB처럼 처음 한 번만 (설정·인증 파일 data/cloudflared/가 있을 때)
  if [ -f data/cloudflared/config.yml ]; then
    launchctl print \$dom/$LABEL.midify-tunnel >/dev/null 2>&1 || launchctl bootstrap \$dom ~/Library/LaunchAgents/$LABEL.midify-tunnel.plist
  fi
  # 서버: plist가 바뀌었을 수 있으니 내렸다가 (다 내려갈 때까지 기다려) 다시 올린다
  if launchctl print \$dom/$LABEL.midify >/dev/null 2>&1; then
    launchctl bootout \$dom/$LABEL.midify || true
    for i in 1 2 3 4 5 6 7 8 9 10; do
      launchctl print \$dom/$LABEL.midify >/dev/null 2>&1 || break
      sleep 1
    done
  fi
  launchctl bootstrap \$dom ~/Library/LaunchAgents/$LABEL.midify.plist
  port='$PORT'
  [ -n \"\$port\" ] || port=\$(grep -E '^PORT=' apps/server/.env 2>/dev/null | tail -n 1 | tr -cd 0-9)
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    curl -fsS -o /dev/null http://127.0.0.1:\${port:-3000}/api/health && echo 'midify up' && exit 0
    sleep 2
  done
  tail -n 30 data/logs/midify.log
  exit 1"

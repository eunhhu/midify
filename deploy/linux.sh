#!/bin/sh
# 리눅스(라즈베리 파이 등)에 배포: 코드 복사 → 의존성 → 웹 빌드 → 서버 재시작 (systemd 사용자 유닛, deploy/midify*.service).
# 서버의 ~/work/midify에 올린다. data/(DB·음원)와 apps/server/.env는 건드리지 않는다. 처음 설치는 README의 '내 서버로 운영하기'.
#   DEPLOY_HOST=<ssh 호스트> ./deploy/linux.sh    (MIDIFY_CONTACT·MIDIFY_PORT는 deploy/mini.sh와 같다)
# 유닛의 bun 경로는 /usr/local/bin/bun. 다르면 deploy/midify*.service의 ExecStart를 고칠 것
set -eu
cd "$(dirname "$0")/.."
if [ -f deploy/local.env ]; then . ./deploy/local.env; fi
HOST=${DEPLOY_HOST:?'올릴 서버(ssh 호스트)를 DEPLOY_HOST로 (deploy/local.env.example 참고)'}
CONTACT=${MIDIFY_CONTACT:-}
PORT=${MIDIFY_PORT:-}
DIR=work/midify
rsync -az \
  --exclude node_modules --exclude /data --exclude .env --exclude .env.local --exclude local.env --exclude '*.local.md' --exclude dist \
  --exclude /macos --exclude /windows --exclude /.claude --exclude /.git --exclude .DS_Store --exclude '*.log' \
  ./ "$HOST:$DIR/"
ssh "$HOST" "set -e
  cd $DIR
  bun install --frozen-lockfile
  VITE_CONTACT_EMAIL='$CONTACT' bun run --filter @midify/web build
  mkdir -p ~/.config/systemd/user
  cp deploy/midify-db.service deploy/midify.service ~/.config/systemd/user/
  systemctl --user daemon-reload
  systemctl --user enable --now midify-db
  systemctl --user enable midify
  systemctl --user restart midify
  port='$PORT'
  [ -n \"\$port\" ] || port=\$(grep -E '^PORT=' apps/server/.env 2>/dev/null | tail -n 1 | tr -cd 0-9)
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    curl -fsS -o /dev/null http://127.0.0.1:\${port:-3000}/api/health && echo 'midify up' && exit 0
    sleep 2
  done
  journalctl --user-unit midify -n 30 --no-pager
  exit 1"

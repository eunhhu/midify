#!/bin/sh
# Pi(ssh rpi)에 배포: 코드 복사 → 의존성 → 웹 빌드 → 서버 재시작.
# data/(DB·음원)와 apps/server/.env는 건드리지 않는다. 처음 설치는 README의 '배포' 참고.
set -eu
HOST=${DEPLOY_HOST:-rpi}
DIR=work/midify
cd "$(dirname "$0")/.."
rsync -az \
  --exclude node_modules --exclude /data --exclude .env --exclude .env.local --exclude dist \
  --exclude /macos --exclude /windows --exclude /.claude --exclude /.git --exclude .DS_Store --exclude '*.log' \
  ./ "$HOST:$DIR/"
ssh "$HOST" "set -e
  cd $DIR
  bun install --frozen-lockfile
  bun run --filter @midify/web build
  mkdir -p ~/.config/systemd/user
  cp deploy/midify-db.service deploy/midify.service ~/.config/systemd/user/
  systemctl --user daemon-reload
  systemctl --user enable --now midify-db
  systemctl --user enable midify
  systemctl --user restart midify
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    curl -fsS -o /dev/null http://127.0.0.1:18780/api/health && echo 'midify up' && exit 0
    sleep 2
  done
  journalctl --user-unit midify -n 30 --no-pager
  exit 1"

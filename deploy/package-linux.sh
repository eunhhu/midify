#!/bin/sh
# 현재 Linux 아키텍처용 실행 파일, --deb를 주면 Debian 패키지도 생성한다.
set -eu
umask 022
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Linux ] || { echo 'Linux에서 빌드하세요.' >&2; exit 1; }
case "$(bun -p 'process.arch')" in
  x64) arch=amd64 ;;
  arm64) arch=arm64 ;;
  *) echo '지원 아키텍처: x86_64, arm64' >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p dist
bun run --filter @midify/web build

# bun.lock으로 고정된 embedded-postgres의 네이티브 파일과 라이브러리 링크를 보존한다.
native=$(cd apps/server && bun -e '
  import { dirname } from "node:path"
  const entry = Bun.resolveSync("embedded-postgres", process.cwd())
  const { postgres } = await import(Bun.resolveSync(`@embedded-postgres/linux-${process.arch}`, entry))
  console.log(dirname(dirname(postgres)))
')
"$native/bin/postgres" --version
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -czf "$work/postgres.tar.gz" -C "$native" bin lib share
bun build --compile --keep-names --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  --asset=apps/web/dist --asset=apps/server/drizzle --asset="$work/postgres.tar.gz" \
  apps/server/scripts/standalone.ts --outfile=dist/midify

[ "${1:-}" = --deb ] || exit 0
version=${DEB_VERSION:-0.1.0}
dpkg --validate-version "$version"
root="$work/package"
install -Dm755 dist/midify "$root/usr/bin/midify"
install -Dm644 deploy/deb/midify.service "$root/usr/lib/systemd/user/midify.service"
mkdir -p "$root/DEBIAN"
cat > "$root/DEBIAN/control" <<EOF
Package: midify
Version: $version
Architecture: $arch
Section: sound
Priority: optional
Maintainer: midify <eunhhu@users.noreply.github.com>
Depends: libc6 (>= 2.27), libstdc++6
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Homepage: https://github.com/eunhhu/midify
Description: Self-hosted music streaming server and web player
 Includes the Bun runtime, the web player and a private PostgreSQL server.
 Run midify admin first, then midify as the same unprivileged user.
EOF
dpkg-deb --build --root-owner-group -Zxz -z4 "$root" "dist/midify_${version}_${arch}.deb"

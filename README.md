# midify

여럿이 함께 쓰는 셀프호스팅 음악 스트리밍. 내 컴퓨터에 서버를 띄우고, 계정을 나눠 준 사람들과 웹·폰·맥·Windows·Linux에서 같이 듣는다.

- **API 키가 필요 없다**: 곡 정보는 iTunes Search API, 가사는 LRCLIB, 음원은 서버가 YouTube에서 직접 받는다
- **외부 프로그램이 필요 없다**: ffmpeg·yt-dlp·Docker 없이 Bun 하나로 서버·DB(내장 Postgres)·변환까지 (음원 직접 올리기만 서버에 ffmpeg가 있을 때 켜진다)

> 지인끼리 쓰는 셀프호스팅 용도다. 공개 서비스로 운영하면 YouTube 약관·저작권 문제가 생긴다.

## 기능

- **검색·둘러보기**: iTunes 카탈로그 검색, 국가별 Apple Music 차트, 내 기록으로 고르는 추천과 자동 재생 (큐가 끝나 가면 이어 들을 곡을 붙인다)
- **사람마다 따로**: 큐·이어 듣기 위치·좋아요·플레이리스트·재생 기록·설정. 다른 사람이 들은 곡은 보이지 않고 추천에도 쓰지 않는다. 계정은 관리자가 발급한다 (가입 없음)
- **기기 간 이어 듣기**: 웹에서 듣던 곡을 맥 앱에서 그 자리부터
- **가사**: 싱크 가사 우선
- **오프라인 듣기**: 곡·플레이리스트·좋아요를 기기에 저장해 두면 인터넷 없이
- **소리**: 음량 평준화 · 곡 사이 공백 없애기 · 크로스페이드 · 5밴드 이퀄라이저 (아이폰·아이패드 홈 화면 앱과 Linux 앱은 빠짐)
- **한국어·영어·일본어**: 기기 언어를 따르고 설정에서 바꾼다 (기기마다 따로)
- **YouTube 곡** (설정에서 켬, 기본 꺼짐): iTunes에 없는 노래도 YouTube 영상을 곡으로 검색에 섞는다
- **플레이리스트 공유**: 링크를 받은 회원이 듣고, 팔로우하거나 내 플레이리스트로 복사한다. 공유를 끊으면 링크가 닫힌다
- **음원 직접 올리기** (서버에 ffmpeg가 있을 때): mp3·m4a·flac·wav 등을 올리면 스트리밍용으로 바꾼다. 모두에게 공개(검색·홈에 나옴)하거나 나만 듣고, 내가 공유한 플레이리스트로만 나눈다. 사람마다 총량 `UPLOAD_QUOTA_GB`(기본 5)
- **QR로 PC 로그인**: PC 로그인 화면의 QR을 폰 앱(나 → PC 로그인)으로 찍거나 코드를 넣어 승인한다

클라이언트

- **웹**: 데스크톱 브라우저. 단축키는 `?`로 목록
- **폰·태블릿**: 홈 화면에 추가하는 앱(PWA). 아래 탭은 홈·검색·트렌딩·보관함·나. 잠금화면 조작, 백그라운드에서도 다음 곡으로 넘어간다. 폰 브라우저 탭으로 열면 기기·브라우저에 맞춘 설치 안내가 뜬다
- **macOS** (15+): SwiftUI 네이티브 앱. 웹과 같은 화면에 메뉴바·노치에서 지금 곡과 조작, 자동 업데이트
- **Windows** (10·11): 배포한 웹을 띄우는 Tauri 앱에 트레이 미니 플레이어·미디어 키·자동 업데이트 ([windows/README.md](windows/README.md))
- **Linux** (Ubuntu 22.04·Debian 12 이상, x86_64): Windows 앱과 같은 껍데기의 `.deb`. 트레이 메뉴와 새 버전 알림

## 바로 써 보기 (내 컴퓨터에서)

필요한 것: [Bun](https://bun.sh), macOS 또는 Linux

```bash
bun install
bun run db     # 내장 Postgres (data/pg, :5432). 다른 창에 띄워 둔다
bun run dev    # 서버 :3000 + 웹 :5173
```

http://localhost:5173 을 열면 로그인 없이 `local` 사용자로 들어간다 (설정에서 사용자를 바꿔 여러 명을 흉내 낼 수 있다). 처음 트는 곡은 서버가 받아서 변환하는 몇 초가 걸리고, 그다음부터는 바로 나온다.

## Linux 서버를 실행 파일 하나로 / Debian 패키지

서버를 직접 돌리는 사람을 위한 것이다 (이미 있는 서버에 붙는 데스크톱 앱은 [아래](#맥windowslinux-앱-나눠-주기)). 서버와 웹 플레이어, DB 마이그레이션, Bun, PostgreSQL을 실행 파일 하나에 담는다. 실행할 컴퓨터에 Bun·Node.js·PostgreSQL을 따로 설치할 필요가 없다. **설치만 `sudo`로 하고, 관리자 생성과 서버 실행은 같은 일반 사용자로** 한다.

```bash
# Debian/Ubuntu 계열 (amd64 예시)
sudo apt install ./dist/midify_0.1.0_amd64.deb
midify admin       # 첫 관리자(admin) 생성. 다시 실행하면 비밀번호가 바뀐다
midify             # http://127.0.0.1:3000 에서 로그인
```

- 설치 없이 쓰려면 `dist/midify`만 복사하고 `./midify admin`, `./midify`로 실행한다. 필요하면 `chmod +x ./midify`.
- 패키지 설치 후 백그라운드 실행은 `midify` 대신 `systemctl --user daemon-reload` 후 `systemctl --user enable --now midify.service`. 로그는 `journalctl --user -u midify -f`. 로그아웃한 뒤에도 켜 두려면 `sudo loginctl enable-linger $USER`.
- 한 데이터로 서버는 하나만 뜬다. 떠 있는 동안 `midify admin`을 실행하는 것은 괜찮다. `./deploy/linux.sh`로 올린 서버와는 유닛 이름(`midify.service`)이 같으니 한 컴퓨터에서 같이 쓰지 않는다.
- 항상 로그인이 필요한 운영 모드다. 기본 데이터 위치는 `~/.local/share/midify/` (`XDG_DATA_HOME` 기준)로, 소스 실행 시의 `data/`와 별개다. 내장 DB는 `pg/` 아래의 사용자 전용 소켓만 쓰고 TCP 포트를 열지 않는다. 첫 실행 때 PostgreSQL 실행 파일을 `~/.cache/midify/`에 푼다.
- 현재 디렉터리의 `.env`는 읽지 않는다. 포트는 `PORT=3100 midify`처럼 바꾼다. 기존 PostgreSQL을 쓰려면 `midify admin`과 `midify` **양쪽에 같은 `DATABASE_URL`**을 설정한다. 기존 음원 경로는 `MEDIA_DIR`로 지정한다.

### 직접 빌드하기

빌드할 Linux 환경(x86_64 또는 arm64)에 Bun 1.4.5, Node.js 22.12 이상, GNU tar, gzip이 필요하다. `.deb`를 만들 때만 `dpkg`가 추가로 필요하다.

```bash
bun install --frozen-lockfile
bun run package:deb   # dist/midify + dist/midify_0.1.0_<아키텍처>.deb
# 실행 파일만 만들 때: bun run build:linux
# 패키지 버전 변경: DEB_VERSION=0.1.1 bun run package:deb
```

## 내 서버로 운영하기

항상 켜 둘 컴퓨터 한 대와 밖에서 들어올 HTTPS 주소가 필요하다. 아래는 Cloudflare Tunnel 예시다 (공유기 포트를 열지 않아도 된다).

1. `apps/server/.env`를 `.env.example`에서 복사하고 `NODE_ENV=production`, `HOST=127.0.0.1`
2. 웹 빌드: `bun run --filter @midify/web build` → 서버가 `apps/web/dist`를 같은 주소로 서빙한다
3. DB: `bun run db`를 계속 띄워 두거나, 따로 설치한 Postgres를 `DATABASE_URL`로. 처음 띄우기 전에 `PGPASSWORD`를 바꾸고 `DATABASE_URL`도 맞춘다. 마이그레이션은 서버가 시작할 때 자동
4. 서버: `cd apps/server && bun start`
5. 터널: `cloudflared tunnel`로 `http://127.0.0.1:3000`을 내 도메인에 연결. 앱 로그인이 문지기라 Cloudflare Access는 붙이지 않는다 (붙이면 맥 앱·PWA가 Access 로그인 화면에 막힌다)
6. 첫 관리자: `cd apps/server && bun run admin <아이디>` → 비밀번호가 한 번 출력된다 (다시 실행하면 새 비밀번호로 바뀌고 기존 로그인은 끊긴다)
7. 그 계정으로 로그인 → 설정 → **계정 관리**에서 함께 쓸 사람마다 아이디를 발급하고 '복사해서 보내기'로 전달. 잊으면 재발급(그 사람의 기기는 모두 로그아웃), 삭제하면 큐·플레이리스트·좋아요까지 지워진다

주의

- `NODE_ENV=production` 없이 띄우면 개발 모드라 로그인 없이 모두가 `local` 사용자 하나를 같이 쓴다. 터널에 물리기 전에 꼭 운영 모드로
- 서버는 127.0.0.1에만 붙여 둔다 (같은 네트워크에서 http로 바로 붙으면 비밀번호가 평문으로 오간다)
- YouTube 요청은 서버가 있는 회선에서 바로 나간다. 클라우드 서버(데이터센터 IP)는 YouTube가 막는 경우가 많아 집 회선을 권한다
- 다른 컴퓨터에서 ssh로 올리고 계속 띄워 두기: 맥은 `./deploy/mini.sh`(launchd 사용자 에이전트), 리눅스는 `./deploy/linux.sh`(systemd 사용자 유닛). 서버의 `~/work/midify`로 복사 → 설치 → 웹 빌드 → 재시작까지 한다. 올릴 곳(`DEPLOY_HOST`)·앱 주소(`MIDIFY_SERVER`)·로그인 화면의 계정 요청 메일(`MIDIFY_CONTACT`)은 `deploy/local.env`에 적어 둔다 (`deploy/local.env.example`, git에 안 올라감)
- 비밀번호는 argon2id, 세션은 해시만 DB에 둔다. 로그인 실패가 잦으면 15분 동안 막는다 (터널 뒤에선 `cf-connecting-ip` 기준)

### 설정 (`apps/server/.env`)

| 변수 | 기본값 | |
| --- | --- | --- |
| `MEDIA_MAX_GB` | `20` | 받아 둔 곡을 둘 디스크 상한. 넘으면 가장 오래 안 들은 곡부터 지운다 (`0` = 무제한, 1GB ≈ 1,000곡) |
| `MEDIA_DIR` | `data/media` | 곡 저장 위치 |
| `ITUNES_COUNTRY` | `US` | 검색 스토어 (KR 스토어는 음원 검색 결과가 없다) |
| `ITUNES_LOCALE_COUNTRY` | `KR` | 곡·아티스트 이름을 이 나라 표기로 |
| `YT_CLIENTS` | `VISIONOS,ANDROID_VR,IOS` | YouTube에서 받을 때 시도하는 순서 |
| `INGEST_CONCURRENCY` | `2` | 동시에 받는 곡 수 |
| `MATCH_REFRESH` | 켜짐 | `0`이면 매칭 방식이 바뀌어도 받아 둔 곡을 다시 맞추지 않는다 |

### 맥·Windows·Linux 앱 나눠 주기

로그인 전 첫 화면에 '앱 받기' 버튼이 뜬다 (맥에서 열면 dmg, Windows에서 열면 설치 파일, x86_64 Linux에서 열면 deb). 서버의 `data/downloads`에 파일이 있으면 보인다.

```bash
./deploy/mac.sh       # MIDIFY_SERVER·DEPLOY_HOST는 deploy/local.env나 명령줄 환경 변수로
./deploy/windows.sh
./deploy/linux-app.sh   # Docker 컨테이너에서 빌드 (맥에서도 된다)
```

- 이 맥에서 빌드해 서버의 `~/work/midify/data/downloads`로 올린다. `MIDIFY_SERVER`가 앱에 박히는 서버 주소다 (맥 앱은 로그인 화면에서 바꿀 수 있고, Windows·Linux 앱은 그 주소의 웹을 띄운다). Windows 교차 빌드에 필요한 도구는 `deploy/windows.sh` 맨 위
- Linux는 받은 폴더에서 `sudo apt install ./midify-linux.deb`. 패키지 이름은 `midify-desktop`이라 위의 서버 패키지(`midify`)와 같이 깔 수 있다. 설치에 관리자 권한이 필요해 스스로 업데이트하지 않고, 새 버전이 올라오면 트레이와 설정 화면에서 알린다
- 자동 업데이트 (맥·Windows): 배포할 때마다 앱 묶음을 Ed25519로 서명해 같이 올리고, 깔린 앱이 받아서 확인한 뒤 바꿔 끼운다. 서명 키는 처음 배포할 때 `~/.config/midify/update-signing.key`(`MIDIFY_UPDATE_KEY_FILE`)에 생긴다. **잃어버리면 깔린 앱이 새 업데이트를 거부**하니 백업해 둘 것
- 개발자 서명이 없어서 받은 사람은 처음 한 번 '그래도 열기'(맥: 시스템 설정 › 개인정보 보호 및 보안) 또는 SmartScreen '추가 정보' › '실행'(Windows)

## 어떻게 돌아가나

```
apps/server   Bun · Elysia · Drizzle · PostgreSQL            API, 매칭, 곡 받기·변환, HLS
apps/web      Solid · TanStack Router/Query · Tailwind · PWA  플레이어
macos/        SwiftUI · AVPlayer (macOS 15+)                  네이티브 앱 (bun 워크스페이스 밖)
windows/      Tauri 2 · WebView2 / WebKitGTK                  웹을 띄우는 껍데기: Windows·Linux (bun 워크스페이스 밖)
```

### 큐 = HLS 스트림 하나

iOS 홈 화면 앱은 백그라운드에서 `곡 끝 → src 교체 → play()`가 막히는 경우가 있다. 그래서 **큐 전체를 하나의 VOD HLS 플레이리스트로 이어 붙인다** (곡 사이 `#EXT-X-DISCONTINUITY` + 곡별 `#EXT-X-MAP`). 미디어 엘리먼트가 곡 경계에서 끝나지 않으니 그 순간 자체가 없다.

- 다음/이전 곡 = 같은 스트림 안에서 `currentTime` 이동. 지금 곡은 서버가 같이 주는 `timeline`(곡별 시작·길이)으로 판정하고, 잠금화면 스크러버는 `setPositionState`로 지금 곡 기준으로 덮어쓴다
- 스트림 = 지금 곡을 포함해 연속으로 준비된 구간. 아직 안 받은 곡으로 건너뛰면 서버가 그 곡부터 받고, 준비되면 그 곡부터 새 스트림
- 큐가 바뀌면 순서가 바뀐 경우만 바로 다시 불러오고, 뒤에 곡이 붙기만 했으면 다음 곡 경계에서 이어 붙인다
- 클라이언트는 곡이 바뀔 때·15초마다·멈출 때 커서(`PUT /api/queue/cursor`)를 보낸다. 서버는 커서로 미리 받을 곡(지금 + 다음 4곡), 자동 재생, '다음에 재생' 위치를 정하고, 다른 기기에서 열면 그 자리부터 이어 준다
- 재생 기록은 30초 이상 들었거나 끝까지 들은 곡만 남긴다 (직전 곡도 같이 보내 '이 곡 다음에 들은 곡' 추천에 쓴다)
- 맥 앱은 소리 처리(이퀄라이저·공백 없애기·크로스페이드)가 켜져 있으면 HLS 대신 곡 파일을 바이트 범위로 받아 튼다 (AVPlayer는 HLS에 오디오 탭을 끼울 수 없어서)

### 곡 받기 (외부 CLI 없음)

1. **매칭**: iTunes 메타(한글·영문 표기)로 YouTube를 검색해 점수를 매긴다. 길이(±2초)가 가장 강하고, 제목·아티스트·채널(Topic > 아티스트 채널 > 레이블, 노래방·커버 채널 감점)을 보며, 라이브·커버·반주·무대 영상은 크게 깎는다. 60점 미만이면 실패로 두고 수동 지정(`PUT /api/tracks/:id/source`, 모두가 같이 듣는 음원이라 관리자만)
2. **다운로드**: youtubei.js로 itag 140 (AAC-LC 128k 44.1kHz, fMP4)
3. **변환**: fMP4를 재인코딩 없이 잘라 HLS로 (`init.mp4` + `seg_N.m4s` + `index.m3u8`)
4. 작업 큐는 Postgres 테이블 (`FOR UPDATE SKIP LOCKED`). 큐에 넣는 순간 앞 곡부터 미리 받는다

- **매칭 방식 버전** (`MATCHER_VERSION`, `apps/server/src/match/index.ts`): 점수·검색을 바꿔 고르는 영상이 달라질 수 있으면 올린다. 그러면 서버가 받아 둔 곡을 한 번에 한 곡씩 천천히 다시 맞추고, 더 나은 영상이 있을 때만 새로 받아 바꿔 끼운다 (지금 듣는 곡·수동 지정한 곡은 그대로). 미리 보기: `cd apps/server && bun run rematch`
- iTunes 검색은 US 스토어(KR 스토어엔 음원 검색 결과가 없다)이고 표시명만 KR에서 가져온다. **US 스토어에 없는 곡은 못 찾는다** (YouTube 곡을 켜면 영상으로는 찾는다)
- YouTube가 막으면 이미 받은 곡은 계속 나오고, 처음 듣는 곡만 못 받는다. 알아채고 고치는 법은 [docs/youtube.md](docs/youtube.md)

### 캐시·외부 API 예절

- iTunes: 분당 20회 우선순위 큐. 검색·재생처럼 사람이 기다리는 요청이 먼저고, 오래 기다려야 하면 `429 + Retry-After`
- 곡 정보·검색 결과는 메모리 캐시 + DB. Apple 차트는 1시간마다 뒤에서 갱신하고, 가사는 일반 가사만 있으면 7일 뒤 싱크 가사를 다시 찾는다
- HLS 조각·곡 플레이리스트는 `immutable` 캐시 (`?r=` 버전이 바뀌면 새 주소)
- **받아 둔 곡 (LRU)**: `MEDIA_MAX_GB`를 넘으면 가장 오래 안 들은 곡부터 90%까지 지운다. 누군가의 큐에서 지금 곡 근처는 지키고, 매칭은 남겨 다시 들을 때 검색 없이 바로 받는다 (`apps/server/src/ingest/evict.ts`)

## 개발

```bash
bun run test        # 서버: 단위 + 임시 내장 Postgres에 실제 마이그레이션을 건 DB 테스트 (외부망은 가짜 응답)
bun run typecheck
```

- 계정 관리 화면은 개발 쿠키로는 못 들어간다. `bun run admin`으로 만든 계정으로 로그인한다
- 문구를 더하거나 고치면 세 언어를 같이 적는다: 웹 `apps/web/src/lib/messages.ts` · 맥 `macos/Midify/Resources/Localizable.xcstrings` · Windows `windows/src-tauri/src/i18n.rs`와 `windows/ui/i18n.js`. 빠지면 테스트가 잡는다 (맥·Windows 화면만 빨리 보려면 `bun run test:strings`). 서버 오류 문장은 한국어로 두고 앱이 코드(`error`)를 보고 옮긴다
- 추천 평가: `cd apps/server && bun run eval:recommend` (가상 청취 기록으로 '다음에 들은 곡이 추천 10곡 안에 있었나'를 신호별로 비교)
- 아이콘·워드마크: `cd apps/web && bun scripts/make-icons.ts` (글꼴 윤곽선 → SVG → PNG)

macOS 앱: 서체(Pretendard)를 `node_modules`에서 복사하니 먼저 `bun install`

```bash
cd macos && xcodegen generate && open Midify.xcodeproj
```

맥 앱 자동 점검(E2E): `MIDIFY_E2E=1`이면 소리 없이 재생하며 1초마다 상태를 JSON 한 줄로 찍고, `MIDIFY_E2E_SCRIPT`의 동작을 차례로 한다 (목록은 `macos/Midify/Core/E2E.swift` 맨 위)

```bash
MIDIFY_E2E=1 MIDIFY_SERVER=http://127.0.0.1:3000 MIDIFY_DEV_USER=mac-e2e \
MIDIFY_E2E_SCRIPT="play,waitplay:40,next,waitplay:30,seekend:4,wait:8,quit" \
  macos/build/Build/Products/Debug/midify.app/Contents/MacOS/midify
```

## 알려진 한계

- 스트림은 지금 곡 뒤 첫 '준비 안 된' 곡에서 끝난다. 미리 받기로 대부분 가리고 준비되는 대로 이어 재생하지만, 폰이 잠긴 채로 그 지점에 닿으면 이어지지 않을 수 있다
- 다른 기기를 리모컨처럼 조작하거나 동시 재생을 막는 기능은 없다
- 곡 받기 작업자는 프로세스 하나를 가정한다
- 매칭 수동 지정은 API만 있다 (관리자 계정으로). 공식 음원이 검색에 안 걸리는 곡은 제3자가 올린 'Official Audio'로 갈 수 있다
- youtubei.js는 YouTube 응답 변화를 늦게 따라가서 가끔 깨진다 (그때는 라이브러리를 올려 배포: [docs/youtube.md](docs/youtube.md))
- 아이폰·아이패드 홈 화면 앱에선 소리 처리가 안 된다 (웹에서 음량을 바꿀 수 없고, 네이티브 HLS 재생에 Web Audio를 끼우지 않는다)
- 개발 메모: Elysia 1.4 + Bun에서 경로 파라미터에 `t.Numeric()`을 쓰면 500이라 문자열 패턴 + 직접 변환으로 우회 중 · TanStack Solid 패키지가 `solid-js ^1.9`만 지원해서 Solid 1.9 고정 · iOS 26 홈 화면 앱은 화면 높이를 상태 표시줄만큼 짧게 계산해서 앱 높이를 `.h-app`(100lvh)으로 잡는다

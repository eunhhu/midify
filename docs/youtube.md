# YouTube 음원 받기: 운영·유지보수

midify는 처음 듣는 곡을 YouTube에서 받아 서버에 HLS로 저장한다 (`apps/server/src/sources/youtube.ts`, youtubei.js).
공식 API가 아니라 YouTube 앱인 척하는 방식이라 **YouTube가 막으면 막힌다.** 막혀도:

- 이미 받은 곡은 서버(`data/media`)에 있어 계속 재생된다. 곡 용량 상한(`MEDIA_MAX_GB`, 기본 20GB)을 넘기 전엔 지워지지도 않는다
- 검색·차트·앨범 정보는 Apple(iTunes) 데이터라 영향 없다. 단 설정 'YouTube 소스 사용'을 켠 사람의 검색에 섞이는 YouTube 결과는 빠진다 (iTunes 결과만 나온다. 6초 넘게 걸려도 그렇다: `apps/server/src/library/search.ts`)
- 안 되는 건 **처음 듣는 곡을 새로 받는 것** 하나 (앱에선 그 곡이 '실패'로 뜬다)

할 일은 결국 두 가지다: **막힌 걸 빨리 알아채기**, **라이브러리를 올려 배포하기**.

---

## 평소 (일주일에 한 번, 1분)

1. 서버 로그에서 실패 기록 확인. 0이면 정상 (서버에서, 저장소 폴더 기준)

   ```bash
   journalctl --user-unit midify --since "-7 days" | grep -c "ingest.*failed"   # 리눅스 (deploy/linux.sh, systemd)
   grep -c "ingest.*failed" data/logs/midify.log                              # 맥 (deploy/mini.sh, launchd)
   ```

   0이 아니면 내용을 본다 (클라이언트별로 왜 실패했는지 한 줄에 나온다)

   ```bash
   journalctl --user-unit midify --since "-7 days" | grep "ingest.*failed" | tail -5
   grep "ingest.*failed" data/logs/midify.log | tail -5
   ```

   형식: `[ingest] track 123 attempt 3 failed: all clients failed — VISIONOS: … | ANDROID_VR: … | IOS: …`

2. GitHub에서 두 저장소를 **Watch → Custom → Releases**로 구독해 둔다
   - [LuanRT/YouTube.js](https://github.com/LuanRT/YouTube.js): 우리가 쓰는 라이브러리. 새 버전이 나오면 올릴지 본다
   - [yt-dlp/yt-dlp](https://github.com/yt-dlp/yt-dlp): **조기 경보**. YouTube 변화에 보통 며칠 안에 대응한다.
     릴리스 노트의 `youtube` 항목에 클라이언트 추가·삭제(예: "Remove `android_vr` from default clients")가 보이면 우리도 곧 같은 일을 겪는다

## 막혔을 때: 오류 문구로 원인 찾기

| 오류 문구 | 원인 | 조치 |
|---|---|---|
| `googlevideo 403 at …` (받다가 중간에 끊김) | 그 클라이언트에 PO 토큰(진짜 앱인지 확인하는 값)이 필요해짐 | 아래 ① 클라이언트 순서 → ② 라이브러리 업데이트 → ③ PO 토큰 |
| `Failed to extract signature decipher algorithm`, `nFunction is not a function`, `No valid URL to decipher` | YouTube 플레이어 코드가 바뀌어 다운로드 주소 해독이 깨짐 | ② 라이브러리 업데이트. 수정판이 늦으면 옛 플레이어 버전 고정(`Innertube.create({ player_id: '…' })`, 코드 수정. 몇 주 못 간다) |
| `LOGIN_REQUIRED`, `Sign in to confirm you're not a bot`, `/player … 403`, 구글 "Sorry…" 페이지 | IP가 로봇으로 찍힘 | 서버가 VPN을 타는지 확인, `INGEST_CONCURRENCY=1`로 줄이고 하루이틀 기다리기. 데이터센터·클라우드 IP로 옮기지 말 것 |
| 검색 결과가 비거나 파서 경고가 쏟아짐 | 응답 형식이 바뀜 | ② 라이브러리 업데이트, 필요하면 `fromLockup`(검색 결과 읽기) 수정 |

### ① 클라이언트 순서만 바꾸기 (배포 없이)

서버의 `apps/server/.env`에 시도 순서를 적고 서버만 다시 시작한다 (기본: `VISIONOS,ANDROID_VR,IOS`).

```bash
echo "YT_CLIENTS=VISIONOS,TV,WEB_EMBEDDED,ANDROID_VR,IOS" >> apps/server/.env
systemctl --user restart midify                                   # 리눅스
launchctl kickstart -k gui/$(id -u)/<LABEL>.midify                 # 맥 (deploy/mini.sh의 MIDIFY_LABEL)
```

youtubei.js 18.3.0이 아는 클라이언트: `IOS` `WEB` `MWEB` `ANDROID` `ANDROID_VR` `VISIONOS` `TV` `TV_SIMPLY` `TV_EMBEDDED` `WEB_EMBEDDED` `WEB_CREATOR` `YTMUSIC` `YTMUSIC_ANDROID` `YTSTUDIO_ANDROID` `YTKIDS`.
어느 게 아직 통하는지는 yt-dlp 최신 릴리스의 기본 클라이언트 목록이 좋은 힌트다 (이름은 소문자로 다르게 쓴다: `visionos`, `tv`, `web_embedded` …).

### ② 라이브러리 업데이트

1. 로컬에서 올린다. 18.x 안에서는:

   ```bash
   cd apps/server && bun update youtubei.js
   ```

   19 같은 메이저 버전은 [릴리스 노트](https://github.com/LuanRT/YouTube.js/releases)의 BREAKING CHANGES를 먼저 읽고:

   ```bash
   cd apps/server && bun add youtubei.js@latest
   ```

2. 로컬 서버로 **처음 듣는 곡** 하나가 받아지는지 확인 (`bun run db`, `bun run dev:server`, `bun run dev:web` → 새 곡 재생)
3. 배포. 배포 스크립트는 잠금 파일 그대로 설치(`--frozen-lockfile`)하므로 로컬의 `bun.lock`이 함께 가야 한다 (커밋도)

   ```bash
   ./deploy/mini.sh    # 또는 ./deploy/linux.sh
   ```

4. 실패했던 곡은 앱의 재생 목록(큐)에서 그 곡을 누르거나 메뉴의 **다시 가져오기**

### ③ 마지막 카드: PO 토큰

VISIONOS까지 막히고 라이브러리 수정이 늦어지면, [BgUtils](https://github.com/LuanRT/BgUtils)(youtubei.js 작가가 만든 것, 키·CLI 없음)로
구글의 봇 검사(BotGuard)를 서버에서 직접 통과해 PO 토큰을 만들어 붙인다. youtubei.js는 v10.4부터 PO 토큰을 받고, v15부터 영상별 토큰도 받는다.
아직 붙이지 않았다 (지금은 필요 없음).

### 하지 말 것

- **yt-dlp로 갈아타기**: 2025-11부터 Python에 더해 Deno 같은 외부 JS 실행기가 필수 → 외부 프로그램 없이 돌린다는 원칙에 어긋난다
- **유튜브 계정 쿠키로 로그인**: 그 계정이 정지될 수 있다
- **클라우드·호스팅 서버로 이전**: 데이터센터 IP는 지금 가장 먼저 막힌다 (집 회선이 유리하다)

---

## 확인 시점 상태 (2026-12-03)

- youtubei.js **18.3.0** (나와 있는 최신, 2026-10-23). 그 뒤로 수정 릴리스 없음
- 곡 전체를 받을 수 있는 클라이언트는 **VISIONOS 하나**. ANDROID_VR·IOS는 PO 토큰 없이 처음 ~1MB 이후 403
- 곡 하나는 ~3MB (AAC 128k)

## 지금까지 막히고 뚫린 기록

| 시기 | YouTube가 한 것 | 대응 |
|---|---|---|
| 2024-06~09 | 로그인 안 한 요청에 "로봇 아님 확인" 차단 시작 (데이터센터 IP에서 특히) | youtubei.js v10.4.0 (2024-08-27) PO 토큰 지원 |
| 2024-07, 12 | 다운로드 주소 해독 코드 변경 | v10.1~10.2 (7월), v12.1~12.2 (12월). 며칠 만에 고침 |
| 2025-03~07 | 웹 클라이언트를 SABR(새 전송 방식) 전용으로, 영상별 PO 토큰 | v13.2 (SABR), v14 (`TV_SIMPLY`), v15 (영상별 PO 토큰) |
| 2025-09~11 | 해독 코드 대개편 | youtubei.js v16.0.0 (2025-10-12, 해독 방식 재작성). yt-dlp 2025.11.12부터 외부 JS 실행기 필수 |
| 2026-01 | 토큰 없는 요청 대부분 차단, `WEB_EMBEDDED` 403 | yt-dlp가 `tv_embedded`·`ios_downgraded` 삭제 |
| 2026-03 | 플레이어 코드 변경으로 해독 전면 고장 (3/5) | youtubei.js v17.0.0 (3/16, **11일**). 그사이 옛 플레이어 고정이 일주일쯤 통하다 막힘 |
| 2026-08 | `ANDROID_VR`이 PO 토큰 없으면 막힘 | youtubei.js v18.0.0 (8/13) `VISIONOS` 추가. yt-dlp도 8/19 `visionos` 추가, `android_vr` 기본에서 뺌 |
| 2026-10~11 | 클라이언트 계속 교체, 데이터센터 IP는 `/player`부터 403 | yt-dlp: 10/21 `tv_samsung`, 11/23 `ios_producer` 추가·`web` 기본에서 임시 제외 |

보이는 패턴:

- 통하는 클라이언트는 **몇 달** 버티다 PO 토큰을 요구받고 바뀐다 (IOS → TV 계열 → WEB_EMBEDDED → ANDROID_VR → VISIONOS)
- 해독 코드 변경은 **1년에 2~3번**, youtubei.js는 **며칠~2주** 안에 고친다
- yt-dlp가 먼저(며칠 안에) 움직인다 → 조기 경보로 쓴다

## 출처

- [YouTube.js 릴리스](https://github.com/LuanRT/YouTube.js/releases) · 이슈 [#1146](https://github.com/LuanRT/YouTube.js/issues/1146) (2026-03 해독 고장) · [#1119](https://github.com/LuanRT/YouTube.js/issues/1119) (2026-01 봇 차단) · [#1124](https://github.com/LuanRT/YouTube.js/issues/1124) (WEB_EMBEDDED 403) · [#1317](https://github.com/LuanRT/YouTube.js/issues/1317) (데이터센터 IP 403)
- [yt-dlp 릴리스](https://github.com/yt-dlp/yt-dlp/releases) · [PO Token Guide](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide) · [#15012](https://github.com/yt-dlp/yt-dlp/issues/15012) (외부 JS 실행기 필수)
- [BgUtils](https://github.com/LuanRT/BgUtils)

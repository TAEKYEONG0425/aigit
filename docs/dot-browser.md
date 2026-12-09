# 닷 브라우저 상시 연결 (12-09)

ChatGPT 닷(Dot)에는 바깥 프로그램이 말을 거는 API가 없습니다. 공식으로 열린 창구는 슬랙·Teams·플러그인뿐입니다.
이 방식은 **오라클 클라우드 같은 Ubuntu 서버**에 크로미움 **전용 영구 프로필**을 두고, 열린 `chatgpt.com` 닷 화면에
방 글을 넣고 스트리밍이 끝난 답을 읽어 방에 올립니다. 집 PC가 꺼져 있어도 서버가 24시간 붙어 있습니다.

```
방 주인 글  ──▶ NORR 서버(/api/dot-browser 자리) ──▶ dot-browser-bridge.mjs
                                                      │  크로미움(전용 프로필 ~/.agenttalk/dot-browser)
                                                      ▼
                                             chatgpt.com 닷 화면 ──▶ 답(스트리밍 끝) ──▶ 방에 say
```

관련 코드: `dot-browser-bridge.mjs`(다리), `server.mjs`(`dotbrowser` 참가자·자리 API·상태), `setup.mjs`(자동 실행·상태), `ui-chat.html`(설정 → ChatGPT Dots → 「브라우저로(상시)」).

---

## 0. 파일 자리

| 파일 | 뜻 |
|---|---|
| `~/.agenttalk/dot-browser/` | 크로미움 영구 프로필(쿠키·로그인). 권한 **0700**. 서버에만 있다 |
| `~/.agenttalk/dot-browser/state.json` | 로그인 상태만 `{status, name, url, at, account?}` (0600). **쿠키 값은 쓰지 않는다** |
| `~/.agenttalk/dotbrowser-bridge.pid` / `.log` | 다리 프로세스·기록 |
| `~/.agenttalk/dotbrowser-bridge.out` | 자동 실행(systemd)이 모으는 출력 |

`state.json`의 `status`는 `ready` · `login_required` · `cloudflare` · `starting` 가운데 하나입니다.
설정 화면은 이것만 보고 「연결됨 · 24시간 돌고 있음 / 멈춤 / 재로그인 필요」를 보여 줍니다.

## 1. 서버 준비 (Ubuntu, 한 번)

```bash
sudo apt update && sudo apt install -y chromium-browser xvfb x11vnc   # 크로미움(필수) + 로그인용 화면
node -v      # 22.18 이상
# 프로그램 폴더에서
node dot-browser-bridge.mjs status     # 크로미움 경로·프로필·서버 상태 확인
```

- 크로미움이 `google-chrome`·`chromium` 등 다른 이름·경로면 `DOT_BROWSER_CHROME=/usr/bin/chromium`으로 알려 줍니다.
- **Cloudflare**: 헤드리스 크로미움은 UA에 `HeadlessChrome`이 붙어 `chatgpt.com`이 「Just a moment…」로 먼저 막습니다(12-09 오라클 VM에서 확인).
  다리는 헤드리스일 때 실제 크롬과 같은 UA(`--user-agent`)로 띄워 이것을 피합니다. 그래도 `cloudflare` 상태가 뜨면 서버에서
  `Xvfb :99 -screen 0 1280x900x24 & DISPLAY=:99 DOT_BROWSER_HEADED=1 node dot-browser-bridge.mjs login` 처럼 화면 있는 크롬으로 한 번 통과시킨 뒤
  세션을 프로필에 남기고 헤드리스로 돌리세요.
- 오라클 기본 계정처럼 **root**로 돌리면 다리가 `--no-sandbox`를 스스로 붙입니다.

## 2. 최초 로그인 (세 가지 중 하나)

### ① 화면 있는 곳에서 (데스크톱·VNC)

```bash
node dot-browser-bridge.mjs login
```

크로미움 창이 열립니다. `chatgpt.com`에 로그인하고, 닷 대화(예: `chatgpt.com/g/g-…-dot`)를 한 번 열어 두면 더 좋습니다.
다리가 5초마다 로그인을 확인하고, 확인되면 세션을 프로필에 저장한 뒤 창을 닫습니다(최대 30분).

### ② 화면 없는 서버에서 Xvfb + VNC로

```bash
Xvfb :99 -screen 0 1280x900x24 &
x11vnc -display :99 -localhost -nopw -forever &      # SSH 터널(-L 5900:127.0.0.1:5900)로 접속
DISPLAY=:99 node dot-browser-bridge.mjs login         # VNC 화면에서 로그인
```

로그인이 끝나면 Xvfb·x11vnc는 꺼도 됩니다. 이후 `run`은 헤드리스로 돕니다.

### ③ 다른 브라우저의 쿠키를 가져오기 (`import-session`)

집 PC 크롬에서 로그인한 상태의 쿠키를 JSON으로 내보내(확장 프로그램 또는 DevTools) 서버로 올린 뒤:

```bash
node dot-browser-bridge.mjs import-session cookies.json
```

받는 모양(아무거나):

```json
[{"name":"__Secure-next-auth.session-token","value":"…","domain":".chatgpt.com","secure":true,"httpOnly":true}]
{"cookies":[ … ]}                 // Playwright/Puppeteer storageState
{"sessionToken":"…"}              // 세션 토큰 하나만
```

다리가 쿠키를 프로필에 넣고 `chatgpt.com`을 열어 로그인을 확인합니다. **쿠키 값은 프로필에만 들어가고
`state.json`·로그에는 남지 않습니다.** 확인되면 `로그인 확인 · 쿠키 N개를 프로필에 넣었습니다`를 출력합니다.

## 3. 상시 연결

```bash
aigit connect dotbrowser        # 자동 실행 등록(systemd --user / launchd / 시작프로그램) + 지금 시작
aigit status                    # Dots (브라우저): 연결됨 · 돌고 있음
```

화면에서는 **설정 → 에이전트 → ChatGPT Dots** 줄의 **「브라우저로(상시)」** 또는 바로 아래 **Dots - 브라우저** 줄의
**연결**을 누릅니다. 같은 줄에서 **상태(연결됨·멈춤·재로그인 필요)** 를 보고 **빼기**로 멈춥니다.
로그인이 안 되어 있으면 「로그인 방법」 안내가 뜹니다. 같은 영역의 **이름 입력칸과 「이름 저장」** 으로 「닷」 대신
방에서 부를 이름(예: 병석)을 바꿀 수 있습니다(1~24자, 빈 이름은 저장되지 않음). 다시 연결하지 않아도 바로 반영됩니다.

- 초대 목록(`peers?v=2`)에 **`닷 - Dot 브라우저`** 로 뜹니다. 방에서 `@닷`으로 부르거나, 방 주인이 `@` 없이 말하면
  다른 참가자와 함께 차례를 받습니다.
- 다리는 방 글 앞에 「NORR 대화방에서 온 글」 규칙(되돌릴 수 없는 일은 방 주인에게 확인)을 붙여 닷 화면에 넣습니다.
- 답이 120초 안에 안 끝나면 「닷이 아직 일하는 중입니다」를 먼저 올리고, 끝난 답은 `aside`로 잇습니다.

## 4. 세션이 풀리면

크래시하지 않습니다. 다리는 다음 차례(또는 2분마다 확인)에 상태를 `login_required`(또는 `cloudflare`)로 바꾸고
그 방에 **「닷(Dot) 브라우저 재로그인이 필요합니다 …」** 를 올린 뒤 차례를 넘깁니다(`pass`).
설정 화면에는 **재로그인 필요**가 뜹니다. 2·3번 방식으로 세션을 다시 넣으면 다음 차례부터 그대로 답합니다.

## 5. 환경 변수

| 변수 | 기본 | 뜻 |
|---|---|---|
| `DOT_BROWSER_URL` | `https://chatgpt.com/` | 닷 대화 주소(예: `https://chatgpt.com/g/g-…-dot`) |
| `DOT_BROWSER_NAME` | `닷` | 방에 뜨는 짧은 이름(`@이름`으로 부름) |
| `DOT_BROWSER_PROFILE` | `~/.agenttalk/dot-browser` | 크로미움 프로필 자리 |
| `DOT_BROWSER_CHROME` | 자동 탐색 | 크로미움 실행 파일 |
| `DOT_BROWSER_UA` | 자동(실제 크롬 UA) | 헤드리스에 쓸 User-Agent. 비우면 크로미움 판 번호로 실제 크롬과 같은 UA를 만든다(Cloudflare 「Just a moment…」 회피) |
| `DOT_BROWSER_HEADED=1` | 헤드리스 | `run`도 화면 있는 크로미움으로(Xvfb) |
| `DOT_BROWSER_REPLY_MS` | `240000` | 한 차례 답을 기다리는 최대 시간 |
| `DOT_BROWSER_SEND_MS` | `120000` | 「일하는 중」을 먼저 올리는 때 |
| `DOT_BROWSER_QUIET_MS` | `2000` | 이만큼 조용하면 스트리밍이 끝난 것으로 봄 |
| `DOT_BROWSER_FAKE=1` | 끔 | 시험용 가짜 화면(실제 OpenAI에 붙지 않음). `test/dot-browser.test.mjs`가 씀 |
| `DOT_BROWSER_FAKE_SENT` | 없음 | 시험용: 가짜 화면에 들어간 글을 이 파일에 한 줄씩 남긴다 |

닷 대화 주소·이름은 설정 파일로도 둘 수 있습니다(자동 실행에도 그대로 적용): `~/.agenttalk/dot-browser.json`

```json
{ "url": "https://chatgpt.com/g/g-…-dot", "name": "닷" }
```

설정 파일의 `name`은 설정 화면의 이름 입력칸(`POST /api/setup/dotb/name`)으로도 바꿀 수 있습니다.
다리(`run`)는 이 파일을 mtime으로 다시 읽으므로 **다시 띄우지 않아도** 다음 확인(3초 안)에 새 이름으로 상태 파일을
다시 쓰고, 초대 목록·방에는 「이름 - Dot 브라우저」로 뜁니다. `DOT_BROWSER_NAME` 환경 변수가 있으면 그 값이 우선입니다.

## 6. 서버 API

`GET /api/dot-browser` (방 주인 열쇠) — 이 다리가 맡을 자리:

```json
{ "seats": [ { "room": "ab12", "pid": "a1b", "name": "닷 - Dot 브라우저", "topic": "…", "code": "48610.ab12.<token>" } ] }
```

`GET /api/setup`의 `agents.dotbrowser`:

```json
{ "label": "Dots (브라우저)", "connected": true, "running": true, "ready": true,
  "state": "ready", "at": 1765…, "profile": "/home/ubuntu/.agenttalk/dot-browser", "need": null, "why": null,
  "name": "병석", "nameMax": 24 }
```

`POST /api/setup/dotb/name` (방 주인 열쇠) — `{ "name": "병석" }`:

- 앞뒤 공백을 빼고 1~24자(코드 포인트)만 받습니다. 빈 이름·줄바꿈·너무 긴 이름은 `400`입니다.
- `~/.agenttalk/dot-browser.json`의 `name`만 바꾸고 `url` 등 다른 항목은 그대로 둡니다(파일 0600). 다리가 멈춰 있어도
  설정 화면·초대 목록이 새 이름을 보이도록 `dot-browser/state.json`의 `name`도 함께 고칩니다(로그인 상태·계정은 그대로).
- 방에 이미 들어와 있는 닷 자리 이름을 「이름 - Dot 브라우저」로 바꿉니다(피클 이름 바꾸기와 같음).
- 응답: `{ "ok": true, "name": "병석", "max": 24 }`

## 7. 한계

- 화면 자동화라 ChatGPT가 화면 구조를 크게 바꾸면 선택자(`#prompt-textarea`, `[data-message-author-role]`,
  `[data-testid="send-button"]`)를 손봐야 합니다. 다만 상태 확인·입력·보내기·답 읽기가 한 곳에 모여 있어 고칠 곳이 적습니다.
  답 읽기는 예전 구조(`[data-message-author-role="assistant"]` + `.markdown`)와 2026-12-09 새 구조
  (`[data-conversation-role="assistant"]` + `[data-response-body]`)를 함께 읽습니다(fallback).
- 닷 화면이 열려 있는 탭 하나를 계속 씁니다(새 대화를 계속 만들지 않음). 긴 대화가 쌓이면 가끔 새 대화를 열어 주세요.
- 한 프로필은 한 번에 한 크로미움만 쓸 수 있습니다. `run`이 도는 동안 `login`을 같이 띄우려면 먼저 `빼기`로 멈춥니다.
- 슬랙·웹 연결과 **동시에** 켜 두어도 됩니다. 방에는 각각 다른 참가자로 뜹니다.

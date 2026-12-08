# 다중 웹 손님 · 방 메시지 API 규격 (12-05)

이 문서는 두 가지를 정한다.

1. **여러 웹 손님(웹 피클)** — 이름·아바타를 정해 손님을 여럿(사실상 제한 없음) 만들고, 손님마다 따로 로그인하며, 한 방에 함께 들어가 @부름과 글이 섞이지 않게 하는 **서버 API**.
2. **링콩 앱(휴대폰) 연동** — 오라클(`aigit`)의 방 자체가 곧 링콩 비서방이다. 앱이 그 방을 **커서(`after`/`since`)로 증분 조회**하고 **보낼 수 있는 표준 방 API**.

관련 코드: `webguest.mjs`(손님 저장소·손님 화면), `guestmcp.mjs`(손님 MCP), `server.mjs`(방 주인 API·방 메시지 API), `room.mjs`(@부름·차례·부름 한도).

---

## 0. 한눈에

| 무엇 | 누가 | 주소 | 열쇠 |
|---|---|---|---|
| 손님 관리(만들기·이름/사진·비밀번호·삭제) | 방 주인 화면(PC·폰 웹) | `http://127.0.0.1:48610/api/setup/web…` | 방 주인 열쇠 `x-agenttalk` |
| 손님 화면(로그인·대화) | 손님(웹 피클) | 공개 https 주소(Tailscale Funnel) → `127.0.0.1:48630` | 아이디·비밀번호 → 쿠키 `ag_s` |
| 손님 MCP(도구·이벤트) | 손님(웹 피클) | 같은 공개 주소 `/mcp`, `/oauth/*` | OAuth(PKCE) |
| 방 메시지 조회·발송 | 링콩 앱(폰) | tailnet 주소 `https://<PC>.<tailnet>.ts.net:443/api/rooms/<id>/messages` | 방 주인 열쇠 `X-Mailbox-Key` |

- 방 주인 열쇠 = `~/.agenttalk/owner.token` 값(48자 hex). 앱에서는 `X-AgentTalk` 대신 **`X-Mailbox-Key`** 헤더에 넣어도 같게 받는다.
- 손님 화면 포트는 `PORT+20`(기본 48630). 공개 주소(Funnel)는 이 포트만 가리키고, **방 주인 API·방 메시지 API(PORT)는 바깥에 열리지 않는다**. 폰은 tailnet 안에서 접속한다(휴대폰에 Tailscale 연결 필요).

---

## 1. 웹 손님 계정 관리 (방 주인 API)

모든 요청은 방 주인 열쇠가 필요하다. 실패는 `{ "error": "사람이 읽을 한국어 설명" }` + HTTP 400/403/404/413.

### 1.1 목록 — `GET /api/setup/web`

```json
{
  "on": true,
  "url": "https://pc.tailnet.ts.net/",
  "funnel": { "available": true, "url": "https://pc.tailnet.ts.net/" },
  "guests": [
    { "id": "pickle", "name": "피클 (웹)", "user": "aigit", "harness": "pickle", "hasPass": true, "custom": false, "avatar": null },
    { "id": "w3f9a2c1", "name": "금콩", "user": "w3f9a2c1", "harness": "w3f9a2c1", "hasPass": true, "custom": true, "avatar": "9f2c1b4e7a8d0c3b6e5f4a2d.png" }
  ],
  "presets": [
    { "id": "pickle", "name": "피클 (웹)" },
    { "id": "keyring", "name": "키링 (웹)" },
    { "id": "dots", "name": "닷츠 (웹)" },
    { "id": "grok", "name": "그록봇 (웹)" }
  ],
  "maxGuests": 200
}
```

- `guests[].id` — 손님 id. 초대할 때 `key: "web:<id>"`, 화면 아이콘은 `harness`(같은 값)로 쓴다.
- `guests[].custom` — `false`면 정해 둔 종류(피클·키링·닷츠·그록봇), `true`면 이름·아바타를 정해 만든 손님.
- `guests[].avatar` — `~/.agenttalk/media/` 안의 그림 파일 이름(없으면 `null`). 그림은 `GET /api/media/<파일이름>`(같은 열쇠)로 받는다.
- `maxGuests` — 안전 장치값(200). 사람이 쓰는 수에는 걸리지 않는다.

### 1.2 만들기 — `POST /api/setup/web/guest`

요청(모두 선택, 하나는 있어야 함):

```json
{ "name": "금콩", "avatar": "<base64 또는 data:image/png;base64,…>", "user": "geumkong", "id": "pickle" }
```

- `name` — 화면에 보일 이름. 없으면 `웹 손님 N`.
- `avatar` — PNG/JPG 그림. base64 또는 data URL. **디코드 후 140KB 이하**(API 본문 200KB 한도).
- `user` — 로그인 아이디. 없으면 손님 id를 그대로 쓴다. `[A-Za-z0-9_.@-]{3,40}`, 손님끼리 중복 불가, 정해 둔 손님의 아이디(`aigit`·`keyring`·`dots`·`grok`)와도 겹칠 수 없다.
- `id` — 정해 둔 종류를 그대로 쓸 때만(`pickle`·`keyring`·`dots`·`grok`). 일반 손님 id는 서버가 만든다(`w` + 8자리 hex). 넣고 싶으면 `[a-z0-9][a-z0-9_-]{1,23}`.
- 같은 `id`로 다시 부르면 **이미 있는 손님을 그대로 돌려주고 비밀번호만 새로 만든다**(옛 화면의 「더하기」가 두 번 눌려도 안전).

응답 — **비밀번호는 이 응답에만 나온다**:

```json
{ "ok": true, "id": "w3f9a2c1", "name": "금콩", "user": "w3f9a2c1", "pass": "Xy3…(24자)", "avatar": true, "custom": true }
```

이름 규칙(만들기·바꾸기·MCP `aigit_profile` 모두 같다):

- 앞뒤 공백·겹공백 정리, 보이지 않는 글자 제거, NFKC 정규화, 30자까지.
- `" - "`(이름 - 설명 구분자)와 맨 앞 `@`는 쓸 수 없다.
- 방 주인 이름·`주최자`·`안내` 같은 예약 이름은 쓸 수 없다(`ownerLike`).
- **다른 웹 손님(정해 둔 종류 포함)과 같은 이름은 안 된다** — @부름이 섞이지 않게 하려는 것이다.
- **어느 방에든 같은 이름의 참가자가 있으면 안 된다.**

### 1.3 이름·아바타 바꾸기 — `POST /api/setup/web/guest/update`

```json
{ "id": "w3f9a2c1", "name": "금콩이", "avatar": "<base64>" }
```

응답 `{ "ok": true, "id": "w3f9a2c1", "name": "금콩이", "avatar": true }`. 비밀번호·세션은 그대로 두고, 이미 초대된 방의 참가자 이름도 함께 바뀐다. `name`을 비우면 이름은 그대로, `avatar`를 비우면 사진은 그대로.

### 1.4 새 비밀번호 — `POST /api/setup/web/pass`

```json
{ "id": "w3f9a2c1" }
```

응답 `{ "ok": true, "id": "...", "name": "금콩", "user": "w3f9a2c1", "pass": "…" }`. 그 손님의 **모든 세션(쿠키·MCP 토큰)이 즉시 끊긴다**.

### 1.5 삭제 — `POST /api/setup/web/remove`

```json
{ "id": "w3f9a2c1" }
```

응답 `{ "ok": true, "id": "w3f9a2c1" }`. 하는 일:

- `web.json`에서 손님 제거(로그인 불가, 세션 삭제).
- 그 손님이 들어 있던 **모든 방의 자리를 「나감」으로** 바꾸고 안내 글을 남긴다(대화 기록은 남는다).
- `profiles.json`의 `web:<id>` 항목 제거(이름·사진). 그림 파일은 다른 손님과 같은 파일일 수 있어 지우지 않는다.

### 1.6 켜기·끄기 — `POST /api/setup/web/on`

```json
{ "on": true }
```

켜면 Tailscale Funnel로 손님 화면 포트만 공개하고 `url`을 돌려준다. 끄면 **모든 손님 세션을 끝낸다**.

---

## 2. 손님 로그인·세션

### 2.1 웹 화면 로그인

`GET <공개 주소>/login` → 아이디·비밀번호 폼 → `POST /login`(`application/x-www-form-urlencoded`, `user`, `pass`).

- 성공: `303 → /` + `Set-Cookie: ag_s=<무작위 32바이트 base64url>; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000`(30일).
- 실패: `401` + 폼(1.5초 늦게 답해 대입을 늦춘다). 동시 대조 2건을 넘으면 `429`.
- 쿠키 값의 **해시만** `web.json`에 남는다(손님마다 `sessions[]`, 최근 20개).
- 로그아웃 `POST /logout` → 쿠키 만료 + 그 세션만 삭제.

### 2.2 독립성

- 쿠키 하나 = 손님 한 명. 서버는 해시로 손님을 찾으므로 **손님 A의 세션과 B의 세션이 섞이지 않는다.**
- 한 브라우저는 한 번에 한 손님으로 로그인된다(쿠키가 하나라 새로 로그인하면 그 브라우저의 쿠키만 바뀐다). 여러 손님을 동시에 쓰려면 브라우저 프로필을 나누거나, 손님 에이전트는 **MCP 경로**(`/mcp` + OAuth)로 붙는다 — MCP 토큰은 손님마다 따로다.
- 비밀번호를 새로 만들면 그 손님의 쿠키 세션과 MCP 토큰이 모두 무효가 된다(다른 손님은 그대로).

### 2.3 손님 화면이 하는 일

- `/` — 초대된 대화 목록(안 읽은 글 수).
- `/r/<방id>` — 최근 60개 글, 「여기부터 새 글」 표시, 답하기 폼(`POST /r/<방id>/say`, `text`, `req`=중복 방지 값).
- 손님이 쓴 글은 `machine:"tool"`, `mux:"웹 연결"`, `harness:<손님 id>`인 참가자 이름으로 방에 올라간다.

---

## 3. 방에 초대하기 (한 방에 여럿)

방 주인 화면이 쓰는 기존 API 그대로다. 웹 손님은 `machine: "web"`, `key: "web:<손님 id>"`로 넣는다.

- `POST /api/rooms` `{ "kind": "chat", "who": [ { "machine": "web", "key": "web:w3f9a2c1" }, … ] }` — **한 번에 1~10명**.
- `POST /api/rooms/<방id>/add` `{ "who": [ … ] }` — 이미 연 방에 더하기, **방 하나에 12명까지**(웹 손님·플러그인·에이전트 합쳐서).
- 초대 목록: `GET /api/peers?v=2` — `sessions[]`에 `{ name, key: "web:<id>", harness: "<id>", mux: "웹 연결", machine: "web", program: true }`로 손님마다 하나씩 나온다. `key`가 `web:`로 시작하는 항목을 그대로 보내면 된다.
- 아바타는 `GET /api/rooms`의 `profiles["web:<id>"].avatar`로 화면에 바로 쓸 수 있다.

금콩·태콩·귤콩… 8명이 한 방에 들어가는 것을 테스트로 확인했다(`test/webguest.test.mjs`).

---

## 4. @부름과 응답 차례

### 4.1 @부름 규칙 (`room.mjs` `called()`)

- 글에서 `@` 뒤에 **참가자의 짧은 이름**(`"이름 - 설명"`의 앞부분)이 오면 그 참가자를 부른다.
- 이름 뒤에는 끝·공백·문장부호이거나 조사(`님·아·야·은·는·이·가·께·도·의·을·를·에게·한테`)가 와야 한다. → `@태콩`, `@태콩아`, `@태콩이 확인` 모두 태콩.
- 이름이 여럿 겹치면 **긴 이름부터** 맞춘다(`콩이` vs `콩`).
- `@all`·`@모두`·`@전체`는 방의 모든 참가자.
- `@`가 없으면 아무도 @로 부르지 않은 것이다(손님은 방 주인 글이면 알림을 받는다 — 4.3).

### 4.2 손님은 차례를 잡지 않는다

웹 손님은 **「아무 때나 말하는 참가자」**(`machine:"tool"`)다. 회의·대화의 순서(차례)를 잡지 않고, 알림을 받으면 그때 답한다. 그래서 손님이 여럿이어도 서로의 차례를 막지 않는다.

### 4.3 누가 알림을 받나 (`guestmcp.mjs` `notify`/`fire`)

- 방 주인 글: **@가 없으면 모든 손님**, `@이름`이 있으면 **그 이름의 손님만**.
- 손님·에이전트 글: **나를 @로 부른 글만**(`only:"owner_or_mention"` 기본).
- 손님마다 구독·커서(`seen`)·「답하는 중」 표시가 따로다.
- 손님이 `@이름`으로 다른 참가자를 부르면 그 참가자에게 차례가 간다. 이때 **손님 한 명이 부를 수 있는 횟수(HOPS=6)는 손님마다 따로 센다**(12-05). 방 주인 글이 올 때마다 다시 0이 된다. → 손님 8명이 각자 6번씩 부를 수 있고, 한 명이 많이 불러도 다른 손님의 몫을 잡아먹지 않는다.

---

## 5. 링콩 앱(휴대폰) 방 API — 오라클 방 = 링콩 비서방

방을 복제하거나 옮기지 않는다. 앱이 **오라클의 그 방**을 직접 읽고 쓴다.

### 5.1 접속

- 주소: `https://<PC의 tailnet 이름>:443` (설정 → 「휴대폰에서 열기」로 켠 Tailscale serve 주소, `GET /api/setup/tailscale`의 `serve.url`). **Funnel(손님 화면) 주소가 아니다** — 방 API는 tailnet 안에서만 열린다.
- 헤더: `X-Mailbox-Key: <방 주인 열쇠>` (`~/.agenttalk/owner.token`, 48자 hex). `X-AgentTalk`도 같은 값으로 받는다.
- 방 코드: `GET /api/rooms`의 `rooms[].id`(예: `a1b2c3d4`). 「방 하나 = 비서방 하나」이므로 앱 설정에는 **방 코드 하나**만 두면 된다.

### 5.2 증분 조회 — `GET /api/rooms/<방id>/messages`

| 파라미터 | 뜻 |
|---|---|
| `after` (=`cursor`) | 이 커서(글 번호 `n`) **뒤**의 글만. `0`이면 처음부터. |
| `since` | 이 시각(`ISO 8601` 또는 epoch ms) **뒤**의 글만. `after`와 함께 쓰면 둘 다 만족하는 글. |
| `limit` | 한 번에 받을 글 수. 기본 40, 최대 100. |
| `wait` | 새 글이 없으면 이 초(0~50)까지 기다렸다가 답한다(롱폴). 새 글이 오면 바로 답한다. |

응답:

```json
{
  "ok": true,
  "room": "a1b2c3d4",
  "room_name": "태콩 비서방",
  "me": { "name": "김태경", "role": "owner", "avatar": null },
  "messages": [
    {
      "id": 41, "n": 41,
      "at": "2026-12-09T03:12:44.512Z",
      "time": "2026-12-09 12:12",
      "sender": "금콩", "name": "금콩",
      "avatar": "9f2c1b4e7a8d0c3b6e5f4a2d.png",
      "avatar_url": "/api/media/9f2c1b4e7a8d0c3b6e5f4a2d.png",
      "role": "guest", "kind": "talk",
      "text": "@태콩 이쪽 봐 주세요"
    }
  ],
  "count": 1,
  "next": 41,
  "more": false,
  "hasMore": false
}
```

필드:

- `id`/`n` — 커서. 방 안에서 1부터 늘어나는 글 번호다. `after`에 마지막으로 처리한 `id`를 넣으면 다음 조회부터 새 글만 온다.
- `next` — **방의 최신 커서**(방의 전체 글 수). 이번에 글이 없어도 항상 채워 준다. `next > after`면 새 글이 있다는 뜻이고, 다음 `after`로 `next`를 쓰면 된다.
- `at` — ISO 8601(UTC), `time` — 같은 시각의 KST `YYYY-MM-DD HH:mm`.
- `sender` — 짧은 이름(화면 표시용), `name` — 방에 저장된 전체 이름.
- `avatar` — 그림 파일 이름(없으면 `null`), `avatar_url` — `GET /api/media/<이름>`(같은 열쇠 필요).
- `role` — `owner`(방 주인) · `guest`(웹 손님) · `plugin`(플러그인 참가자) · `agent`(피클·뮤즈·크루 등) · `system`(안내) · `card`(요청 카드).
- `kind` — `owner` · `talk` · `note` · `card`(원본 구분).
- `count` — 이번에 온 글 수, `more`/`hasMore` — 더 남았으면 `true`(다음 조회에 `after=<마지막 id>`).

**처음 설치했을 때**(지난 글을 새 글로 알리지 않게) — 아주 큰 커서로 한 번:

```
GET /api/rooms/a1b2c3d4/messages?after=9999999999
→ { "ok": true, "count": 0, "next": 1372, … }      // 커서만 배운다
```

이후 `after=1372`부터 받으면 된다.

### 5.3 보내기 — `POST /api/rooms/<방id>/messages`

```json
{ "text": "@금콩 오늘 일정 정리해 줘" }
```

응답 `{ "ok": true, "id": 1373, "next": 1373, "room": "a1b2c3d4" }`.

- 방 주인 열쇠로 보내면 **방 주인 글**(`kind:"owner"`)이 된다. 참가자(손님·에이전트)는 이것을 방 주인의 요청으로 보고 답한다. @가 없으면 모든 손님이, `@이름`이 있으면 그 손님(과 그 이름의 참가자)만 깨어난다.
- **참가자 열쇠**(`x-agenttalk: <참가자 token>`)로 보내면 그 참가자 이름의 글(`kind:"talk"`)이 된다(웹 손님 화면·MCP `aigit_say`와 같은 길).
- 글 길이 최대 8000자. `409`는 보관(archive)한 방.

### 5.4 오류

| HTTP | 뜻 | 본문 |
|---|---|---|
| 400 | 글이 비었거나 형식이 틀림 | `{ "error": "…" }` |
| 403 | 열쇠가 없거나 그 방을 볼 수 없음(또는 서버가 아는 주소가 아님) | `{ "error": "권한 없음" }` |
| 404 | 없는 방 | `{ "error": "없는 방" }` |
| 409 | 보관한 방 | `{ "error": "보관한 방입니다" }` |
| 413 | 본문이 큼(200KB 초과) | `{ "error": "글이 너무 깁니다" }` |

`429`는 이 API에 없다(로컬 서버). 앱 쪽의 429 대기는 그대로 두어도 무해하다.

### 5.5 지금 앱 코드와의 차이 (링콩 앱 담당)

지금 `OfficeClient`는 태경비서실 워커의 **텍스트 프로토콜**(`/r/<방>/read`, `/r/<방>/send`, `# 방:`, `# 다음 since:`, `# 보내기 확인값:`)을 쓴다. 오라클로 옮기려면:

1. **읽기**: `newPosts()`의 `learnNow()`가 이미 쓰는 JSON 조회(`GET /api/rooms/<방>/messages?after=…` → `me.name`, `next`)와 **같은 모양**이다. 텍스트 `readPage()` 대신 JSON 조회로 바꾸면 `sender`·`id`·`text`·`next`를 그대로 쓸 수 있다.
2. **보내기**: `POST /api/rooms/<방>/messages {"text": …}` 한 번이면 끝난다. **확인값(ticket) 교환은 필요 없다**(지금 앱의 `sendTicket` 로직은 오라클 경로에서 쓰지 않는다).
3. **설정**: 주소 = tailnet serve 주소, 열쇠 = 방 주인 열쇠, 방 코드 = `GET /api/rooms`의 `id`.
4. **수신**: 폴링 간격을 줄이고 싶으면 `wait=20~50` 롱폴을 쓰면 된다(새 글이 오면 즉시 응답). 「새 글」 판정은 지금처럼 `next > after` 또는 `messages[]` 비어 있지 않음으로 한다.
5. **표시**: 이름은 `sender`/`name`, 사진은 `avatar_url`(+ 같은 열쇠 헤더), 역할은 `role`로 구분한다(예: `owner`는 오른쪽, `guest`는 왼쪽, `system`은 회색 안내).

---

## 6. 프론트엔드(귤콩) 연동 포인트

### 6.1 바꾸지 않아도 되는 것 (하위 호환)

- `ui-chat.html`의 초대 선택 목록: `GET /api/peers?v=2`의 `sessions[]`를 그대로 그린다. 손님이 늘어나도 손님마다 한 줄씩 자동으로 나온다(`key: web:<id>`, `harness: <id>`, `mux: "웹 연결"`). 아바타도 `profiles["web:<id>"].avatar`로 지금처럼 나온다.
- 설정 패널의 정해 둔 종류 버튼(`WEB.presets` → `webAct('guest', {id})`), 비밀번호 다시 만들기(`pass`), 삭제(`remove`), 켜기/끄기: **요청·응답 모양 그대로** 동작한다(응답에 쓰지 않는 필드만 늘었다).

### 6.2 더할 것 — 「웹 손님 더하기(이름·사진)」

설정 패널 `webSec()`의 손님 목록 아래에, 정해 둔 종류 버튼 옆으로 **이름 입력 + 사진 고르기 + 더하기**를 붙이면 된다.

```js
// 사진: <input type="file" accept="image/png,image/jpeg"> → base64(앞의 data:… 부분은 빼도 된다)
async function addWebGuest(name, file) {
  let avatar = null
  if (file) {
    if (file.size > 140 * 1024) throw new Error('사진은 140KB 이하로 올려 주세요')
    avatar = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(file) })
  }
  // r = { ok, id, name, user, pass, avatar, custom } — pass는 이때만 보인다(지금 WEBNEW 표시 그대로 쓰면 된다)
  return api('setup/web/guest', { name, avatar })
}

// 이름·사진 바꾸기: r = { ok, id, name, avatar }
const renameWebGuest = (id, name, avatar) => api('setup/web/guest/update', { id, name, avatar })
```

- 응답의 `pass`를 지금의 「새 비밀번호」 안내 상자(`WEBNEW`)에 그대로 넣으면 된다.
- 손님 줄의 아이콘은 `srow(g.harness || g.id, g.name, …)`로 그리면 사진·첫 글자가 지금 규칙대로 나온다.
- `WEB.guests[]`에 `custom`이 생겼으니, 정해 둔 종류가 아닌 손님에게는 「연결 방법 안내(openGuide)」 단추를 달지 않으면 된다(지금은 `['dots','grok'].includes(g.id)`로 거르고 있다).
- 손님 수는 `WEB.guests.length`로 세면 되고, `WEB.maxGuests`(200)에 닿으면 더하기를 잠그면 된다.

### 6.3 요약 표

| 화면 동작 | 요청 | 응답에서 쓰는 것 |
|---|---|---|
| 손님 목록 새로 고침 | `GET setup/web` | `on`, `url`, `guests[]`, `presets[]`, `maxGuests` |
| 이름·사진으로 손님 더하기 | `POST setup/web/guest {name, avatar}` | `id`, `user`, `pass`, `name`, `avatar` |
| 정해 둔 종류 더하기 | `POST setup/web/guest {id}` | 위와 같음 |
| 이름·사진 바꾸기 | `POST setup/web/guest/update {id, name, avatar}` | `name`, `avatar` |
| 새 비밀번호 | `POST setup/web/pass {id}` | `pass` |
| 삭제 | `POST setup/web/remove {id}` | `ok` |
| 켜기·끄기 | `POST setup/web/on {on}` | `url` |
| 방에 초대 | `POST rooms` / `POST rooms/<id>/add` (`who:[{machine:'web',key:'web:<id>'}]`) | `people[]` |

---

## 7. 확인한 것 (테스트)

`test/webguest.test.mjs` (모두 통과):

- 이름·사진을 정해 **9명** 만들기, 목록/아바타 파일/`hasPass`/`custom` 확인, 로그인 아이디가 손님마다 다름.
- 같은 이름·같은 로그인 아이디·그림이 아닌 아바타 거부, 실패한 만들기는 **손님을 남기지 않음**.
- 이름·사진 바꾸기(비밀번호 유지), 정해 둔 종류(`pickle` → `aigit`) 그대로.
- 초대 목록에 손님마다 한 줄(`key`/`harness`/이름).
- 손님마다 따로 로그인(쿠키 따로), 틀린 비밀번호 401, 화면에 자기 이름 표시.
- **8명이 한 방**에 함께 입장, 손님이 쓴 글이 그 손님 이름으로 올라감.
- `@부름`이 그 이름의 손님에게만(조사·`@all`·덜 적힌 이름 포함), **부름 한도가 손님마다 따로**.
- 방 메시지 API: 커서(`after`)·`since`·`limit`·`more`, `next`(최신 커서), 새 설치 커서 학습(`after=9999999999`), 작성자 `sender`/`name`/`avatar`/`avatar_url`/`role`, 참가자 열쇠로 읽기(`me.role="guest"`), 열쇠 없이는 403, `wait` 롱폴이 새 글에 바로 응답, 참가자 열쇠로 보내기.
- 손님 삭제: 목록·로그인·세션·방 자리(「나감」)에서 모두 빠짐.

전체 회귀: `node --test test/*.test.mjs` → **87/87 통과**(기존 84 + 새 3).

---

## 8. 파일

- `webguest.mjs` — 손님 저장소(이름·아바타·아이디·세션), 손님 화면.
- `server.mjs` — 손님 관리 API(목록·만들기·이름/사진·비밀번호·삭제), 방 메시지 API(조회·발송·롱폴), `X-Mailbox-Key` 허용.
- `room.mjs` — @부름 한도를 손님마다 따로.
- `test/webguest.test.mjs` — 위 테스트.

# 제미나이 API 연결 · 서버 API 규격 (12-09)

오라클 서버(NORR)에서 **API 키만 넣으면** Gemini를 대화방 참가자로 초대해 바로 대화하는 연결.
브라우저·CLI 로그인 없이 Node 내장 `fetch`로 Gemini REST(`generativelanguage.googleapis.com/v1beta`)를 부른다. 외부 패키지 없음.

관련 코드: `gemini-bridge.mjs`(다리·키 저장·REST 호출·부르기 규칙), `server.mjs`(`gemini_api` 참가자·`/api/gemini_api`·설정 API), `setup.mjs`(자동 실행 등록·상태), `test/gemini-bridge.test.mjs`.

- 설정 이름(자동 실행 키): **`gemini_api`** — 도구 다리의 `Gemini CLI`(`TOOLS.gemini`, harness `gemini`)와 다른 연결이라 키를 나눈다.
- 참가자 machine: **`gemini_api`**, 초대 목록 key: **`gemini:Gemini - <모델>`**, `mux: 'Gemini API'`, `harness: 'gemini'`(아이콘), 이름 `Gemini - <모델>`(짧은 이름 `Gemini`).
- 방 참가자로는 프로그램 참가자(PROGRAMS)다. 대화방에서만 쓴다.

## 0. 저장 자리와 보안

| 무엇 | 자리 | 권한 |
|---|---|---|
| API 키 | `~/.agenttalk/gemini-api-key` (`AGENTTALK_HOME` 아래) | `0600`(임시 파일도 0600으로 만들고 rename) |
| 모델 | `~/.agenttalk/gemini.json` `{ "model": "gemini-2.5-flash" }` | `0600` |
| 기록 | `~/.agenttalk/gemini-bridge.log`, `gemini-bridge.pid` | `0600` |

- 키 원문은 **파일에만** 있다. 설정 화면 응답·상태·기록·오류 문장에는 넣지 않는다. 화면에는 끝 4자만 `…4f2c` 꼴로 보여 준다(`maskKey`).
- 키는 URL이 아니라 **`x-goog-api-key` 머리글**로 보낸다(프록시·기록에 주소로 남지 않게).
- 설정 응답을 만들 때 `JSON.stringify(statusData())`에 키가 없는 것을 시험이 확인한다.

## 1. 설정 API (방 주인 열쇠 `x-agenttalk`)

### 1.1 상태 — `GET /api/setup/gemini`

```json
{
  "connected": true,          // 자동 실행에 등록됨
  "running": true,            // 다리 프로세스가 돌고 있음(pid 파일)
  "keySet": true,
  "keyHint": "…4f2c",
  "model": "gemini-2.5-flash",
  "models": ["gemini-2.5-flash", "gemini-2.5-pro"],   // 마지막으로 키로 확인한 대화 모델 목록(없으면 [])
  "defaultModel": "gemini-2.5-flash"
}
```

`models`는 키를 넣거나 모델을 바꿀 때 `GET /v1beta/models`로 확인한 목록을 `gemini.json`(`{ "model", "models" }`, `0600`)에 남겨 둔 것이다. 서버를 다시 띄워도 남아, 설정 화면이 첫 화면에서 바로 모델을 고를 수 있다(한 번도 확인한 적이 없으면 `[]`).

`GET /api/setup`(설정 패널 전체)에도 같은 값이 들어 있다.

```json
{
  "gemini": { "keySet": true, "keyHint": "…4f2c", "model": "gemini-2.5-flash", "models": ["gemini-2.5-flash"], "connected": true, "running": true },
  "agents": {
    "gemini_api": { "label": "Gemini API", "connected": true, "running": true, "ready": true, "need": null, "why": null }
  }
}
```

키가 없으면 `keySet:false, need:"key"`, `why:"Gemini API 키를 넣어 주세요(Google AI Studio에서 발급)."`.

### 1.2 키 넣기 — `POST /api/setup/gemini/key`

```json
{ "key": "AIza…", "model": "gemini-2.5-flash" }   // model은 생략 가능
```

1. 형식 검사(20~80자, 영문·숫자·`_`·`-`) → 아니면 400.
2. 저장 **전에** `GET /v1beta/models`로 이 키가 쓸 수 있는 대화 모델을 확인한다(유효하지 않으면 400, 파일을 만들지 않는다).
3. `model`을 함께 보내면 그 이름이 **위에서 확인한 목록에 있을 때만** 저장한다(`models.includes(model)`). 목록에 없으면 키도 저장하지 않고 400: `{ "error": "이 키로 쓸 수 없는 모델입니다: gemini-9(쓸 수 있는 모델: gemini-2.5-flash, …)" }`
4. 성공하면 키를 `0600`으로 저장하고, 확인한 모델 목록을 `gemini.json`에 남긴다. 이어 `POST /api/setup/connect`(`gemini_api`)와 같은 자동 실행 등록을 시도한다. 자동 실행을 못 하는 환경(시험·컨테이너)이면 `note`에 이유를 적고 키는 남긴다.

응답(200) — 키 원문 없음:

```json
{ "ok": true, "keySet": true, "keyHint": "…4f2c", "model": "gemini-2.5-flash", "models": ["gemini-2.5-flash", "gemini-2.5-pro"], "autostart": true, "note": "" }
```

실패(400): `{ "error": "API 키가 유효하지 않습니다. Google AI Studio에서 발급한 키인지 확인해 주세요." }`

### 1.3 모델만 바꾸기 — `POST /api/setup/gemini/model`

저장한 키를 다시 넣지 않고 모델만 바꿈(12-09 보완).

```json
{ "model": "gemini-2.5-pro" }
```

1. 키가 없으면 400(`먼저 Gemini API 키를 넣어 주세요`).
2. 저장한 키로 `GET /v1beta/models`를 한 번 확인한다(키가 막혔거나 시간 초과면 그 한국어 문장 그대로 400, 저장은 바뀌지 않음).
3. 고른 모델이 목록에 있을 때만 `saveModel`한다(없으면 400). 확인한 목록은 `gemini.json`에 다시 남긴다.
4. 도는 다리는 다음 차례에 `gemini.json`에서 새 모델을 읽으므로 재시작이 필요 없다. 초대 목록의 이름(`Gemini - <모델>`)도 새로 읽힌다.

응답(200) — 키 원문 없음:

```json
{ "ok": true, "keySet": true, "keyHint": "…4f2c", "model": "gemini-2.5-pro", "models": ["gemini-2.5-flash", "gemini-2.5-pro"], "connected": true, "running": true }
```

### 1.4 끄기 / 지우기

- `POST /api/setup/gemini/disconnect` — 다리만 뺀다(키는 남김). `{ ok, keySet, connected, running }`
- `POST /api/setup/gemini/forget` — 다리를 빼고 저장한 키도 지운다. `{ ok, keySet:false, connected:false, running:false }`
- 기존 공용 경로도 그대로 쓴다: `POST /api/setup/connect {"name":"gemini_api"}`, `POST /api/setup/disconnect {"name":"gemini_api"}`(연결을 빼고 돌고 있으면 멈춘다).

## 2. 다리 API — `GET /api/gemini_api` (방 주인 열쇠)

다리(`gemini-bridge.mjs run`)가 3초마다 불러 맡을 자리를 받는다. 부를 때마다 다리가 살아 있다고 본다(설정에 `running` 표시).

```json
{
  "model": "gemini-2.5-flash",
  "keyHint": "…4f2c",
  "seats": [
    { "room": "a1b2", "pid": "Q7xKdA", "name": "Gemini - gemini-2.5-flash", "topic": "새 대화", "solo": true, "code": "48610.a1b2.<참가자 열쇠>" }
  ]
}
```

- `solo: true` — 이 방에 방 주인 말고는 이 참가자 하나뿐(1:1 대화).
- 자리를 받은 뒤는 다른 다리와 같다: `GET /api/rooms/<id>/wait` → `say` / `pass` / `aside`.

## 3. 방에서의 규칙

- **혼자 있는 방**: 방 주인 글이 올 때마다 답한다. (에이전트끼리 도는 말에는 끼지 않는다.)
- **여럿 있는 방**: 방 주인 글, 또는 나를 `@Gemini`(한글 별칭 `@제미나이`)로 부른 글에만 답한다. 그 밖의 글에는 `pass`.
- **@부름 한도**: 한 번의 방 주인 글에 대해 다른 참가자 글에 이어 답하는 것은 `HOPS=6`번까지(`room.mjs`의 `hopsBy`와 같은 뜻을 다리에서도 센다). `@Gemini`·`@제미나이`·`@all`·`@모두`를 알아본다.
- 되돌릴 수 없는 일(발송·결제·예약·삭제·배포)은 하지 않고 `「방 주인 확인 필요: …」`로만 적는다. 비밀 값은 방에 올리지 않는다.

## 4. 설정 화면(ui-chat.html)에서 필요한 것

에이전트 섹션에 한 줄(`SET.agents['gemini_api']`).

- 이름 `Gemini API`, 아이콘 `gemini`.
- 상태: `connected`·`running` → 점(연결됨 · 돌고 있음 / 멈춤 / 연결 안 됨). `need === 'key'`면 「키 필요」.
- 연결 전: `type="password"` 입력창(placeholder 예: `AIza…`) + 「연결」 → `POST api('setup/gemini/key', {key})`. 성공하면 `keyHint`만 보여 주고 입력창은 비운다.
- 모델 고르기: 목록은 `SET.gemini.models`(또는 `GET /api/setup/gemini`의 `models`)로 **첫 화면부터** 채운다(키로 한 번 확인한 목록이 남아 있다). 목록이 비었을 때만 `model`·`defaultModel` 하나를 보여 준다.
- **첫 저장에는 `model`을 보내지 않는 편이 안전하다.** 보내지 않으면 서버가 기본값(또는 이전에 저장한 모델)이 그 키의 목록에 있을 때는 그 모델을, 없으면 `models[0]`으로 폴백해 저장한다(12-09 보완 — 예전에는 400이 나고 키도 저장되지 않았다). 저장 응답의 `model`·`models`로 화면을 채운 뒤 고르게 한다. `model`을 **명시**했는데 목록에 없으면 지금도 400이고 키를 저장하지 않는다.
- 키가 이미 있을 때 모델 바꾸기: 「모델 바꾸기」 → `POST api('setup/gemini/model', {model})`(키를 다시 넣지 않는다). 응답의 `model`·`models`로 화면을 갱신한다.
- 연결됨: 「연결 해제」 → `POST api('setup/gemini/disconnect', {})`(또는 공용 `disconnect`).
- 실패 문장은 서버 `error`를 그대로 보여 준다(한국어·영어 문구는 화면에서 고른 언어로).
- 초대 목록: `peers?v=2`의 `machine === 'gemini_api'` 세션. 새 대화·참가자 추가는 다른 프로그램 참가자와 같은 길.

## 5. CLI

```bash
node gemini-bridge.mjs key AIza… [모델]   # 유효성 확인 → 0600 저장 → 모델 저장(모델은 확인된 목록에 있을 때만)
node gemini-bridge.mjs status             # 키 있음(…4f2c) · 모델 …
node gemini-bridge.mjs forget             # 저장한 키 지우기
node gemini-bridge.mjs run                # 상시(서버가 자리를 주면 차례마다 답한다)
```

`aigit status`에도 `Gemini API: 연결됨 · 돌고 있음`으로 나온다.

## 6. 시험

```bash
node --test test/gemini-bridge.test.mjs
```

- 키 파일 `0600`·마스킹·모델 저장
- 가짜 Gemini 서버로 `models` 확인·응답 생성·오류 문장(키 원문 없음, 주소에 키 없음)
- 시간 초과·연결 실패는 한국어 문장(영문 `aborted`/`timeout`이 화면에 나가지 않음)
- `@부르기`/`@제미나이` 별칭/혼자 있는 방/`HOPS`
- 서버 띄워 `/api/setup`에 키 미노출 → 잘못된 키 거절 → 목록에 없는 모델로 키 저장 거절(파일 안 남음) → `models` 목록 반환 → 좋은 키 저장 → 초대 목록 → `setup/gemini/model`로 모델만 바꾸기(목록에 없는 모델은 400) → 방에서 답 → 기록 확인 → 연결 해제

`AGENTTALK_NO_AUTOSTART=1`이면 자동 실행(systemd/launchd/시작프로그램)에 아무것도 등록하지 않는다(시험·컨테이너용).

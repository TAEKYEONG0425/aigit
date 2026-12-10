# 다중 피클 직접 연결 규격 (12-09)

설정 맨 위 **에이전트** 칸에서 피클 계정마다 하나씩, 7개 이상도 **직접 연결**(`pickle-bridge.mjs` + QR 패스키 로그인)로 붙이고 한 방에 함께 초대하기 위한 서버·파일 규격.

관련 코드: `pickles.mjs`(피클 목록·파일 자리), `pickle-bridge.mjs`(`--id`마다 다리 하나), `pickle-passkey.mjs`(QR 로그인 결과를 그 피클의 세션 파일에 저장), `server.mjs`(목록·자리·카드 답을 피클 ID별로), `setup.mjs`(`pickle:<id>` 자동 실행), `ui-chat.html`(`pkRows` — 피클마다 한 줄 + 「+ 피클 추가」).

---

## 0. 파일 자리

| 파일 | 뜻 |
|---|---|
| `~/.agenttalk/pickles.json` | 연결 목록 `{version:1, list:[{id,name,avatar,named,customAvatar,at}]}` |
| `~/.agenttalk/pickle-session.json` | **기본 피클(ID `pickle`)의 세션** — 옛 단일 연결 파일을 그대로 쓴다 |
| `~/.agenttalk/pickle-sessions/<id>.json` | 추가한 피클의 세션(`{login_session_token}`, 0600) |
| `~/.agenttalk/pickle-sessions/<id>.pid` / `.log` | 그 피클 다리의 PID·로그 |

- `id`는 `^[a-z0-9][a-z0-9_-]{2,31}$`. 새로 만들면 `p` + 8자리 hex.
- 세션 파일이 있으면 **연결됨**. 목록 파일에 없어도 `pickle-session.json`이나 `pickle-sessions/*.json`이 있으면 목록에 나타난다(업그레이드해도 연결이 끊기지 않게).
- 이름은 방에서 `@이름`으로 부르므로 1~24자, ` - `·`@` 금지, 방 주인·안내 같은 이름 금지, 피클끼리 같은 이름(보이지 않는 글자·전각 차이 포함) 금지.

## 1. 방 주인 API — `GET /api/setup/pickle`

```json
{ "ok": true, "pickles": [
  { "id": "pickle", "name": "귤콩", "avatar": "9f2c…4a2d.png", "connected": true, "running": true, "installed": true, "default": true },
  { "id": "p3f9a2c1", "name": "금콩", "avatar": null, "connected": false, "running": false, "installed": false, "default": false }
], "node": "22.18.0", "max": 50 }
```

| 요청 | 하는 일 |
|---|---|
| `POST /api/setup/pickle/add` `{name, avatar?}` | 피클 하나 추가(사진은 PNG·JPG 140KB 이하 base64). `{id, name, avatar, session}` |
| `POST /api/setup/pickle/update` `{id, name?, avatar?}` | 이름·사진 바꾸기. 방에 있는 그 피클 자리 이름도 따라 바뀐다 |
| `POST /api/setup/pickle/remove` `{id}` | 다리를 끄고 세션·목록·프로필에서 지운다. 방에서는 나간 사람으로 |
| `POST /api/setup/pickle/passkey/start` `{id}` | **그 피클 ID**의 QR 패스키 로그인 시작. 결과는 `pickle-sessions/<id>.json`에 저장되고, 끝나면 그 피클 다리를 자동 실행에 등록한다 |
| `GET /api/setup/pickle/passkey/status` | 진행 상태(한 번에 하나). `pickleId`가 어느 피클의 로그인인지 알려 준다 |
| `POST /api/setup/pickle/passkey/cancel` | 취소 |

- `start`에 `id`를 빼면 옛 화면·터미널과 같게 기본 피클(`pickle`)로 시작한다.
- 화면에서 정한 이름·사진(`named`/`customAvatar`)은 피클 앱이 올리는 캐릭터 이름·얼굴보다 우선한다.

## 2. 다리 API — `GET /api/pickle?id=<id>`

그 피클이 맡을 자리와, **그 피클이 올린 카드에 대한 답**만 준다. 다른 피클의 자리·답은 보이지 않는다(여럿이 동시에 돌아도 서로 가로채지 않음).

```json
{ "id": "p3f9a2c1", "answers": [], "seats": [
  { "room": "ab12", "pid": "a1b", "pickleId": "p3f9a2c1", "name": "금콩", "code": "48610.ab12.<참가자 열쇠>", "solo": false, "topic": "금콩, 태콩" }
] }
```

- `id`가 없으면 기본 피클(`pickle`)로 본다(옛 다리와 호환).
- 방 참가자에는 `machine:"pickle"`과 `pickle`(=피클 ID)이 남고, 화면에는 `pickleId`로 나간다.
- 카드에는 올린 피클의 ID가 `card.pickle`로 남고, 방 주인이 답하면 `answers[].pickleId`로 그 다리에만 간다.

## 3. 프로필 — `POST /api/pickle/profile` `{id, name, b64?, ext?}`

피클 앱의 캐릭터 이름·얼굴을 그 피클의 항목에 반영한다. 화면에서 정한 이름·사진이 있으면 덮지 않는다. 방에 있는 그 피클 자리 이름도 새 이름으로 바뀐다.

## 4. 초대 목록 `GET /api/peers` (`v=2`, 옛 `v=1`도 같음)

연결된 피클마다 한 항목:

```json
{ "name": "금콩", "key": "pickle:p3f9a2c1", "id": "p3f9a2c1", "pickleId": "p3f9a2c1",
  "machine": "pickle", "harness": "pickle", "mux": "피클", "avatar": "9f2c…4a2d.png", "program": true, "status": "idle" }
```

- `key`는 피클 ID로만 만든다(이름을 바꿔도 같은 피클).
- 방을 열 때 `who: [{machine:"pickle", key:"pickle:<id>"}]`로 그 피클을 넣는다.
- 피클 항목에는 남은 한도도 함께 온다(12-10, 설정·방 `people[]`와 같은 값): `quotaRemainingPct`(0~100 정수 또는 `null`)와 `quota` = `{remainingPct, usedPct, remaining, allowance, used, bonus, tickets, ticketCredits, exhausted, resetAt, updatedAt}`. `usedPct`는 `100 - remainingPct`이고, 계산식은 공식 피클 앱과 같다(`usedPct = allowance > 0 ? floor((allowance - remaining) * 100 / allowance) : null`, 0~100으로 자름, `exhausted`면 100/0). `bonus`(보너스 한도)는 참고 값으로만 담고 퍼센트에는 넣지 않는다(공식 앱과 같음). 받은 적이 없으면 둘 다 `null`이다(가짜 숫자를 만들지 않는다). 값은 다리가 켜질 때와 2분마다 부르는 `POST /api/session`(`room_demand: "none"`)의 `credits`, 그리고 피클 앱의 `usage` 이벤트에서 계산한 마지막 값이다(다리가 꺼져 있으면 그대로 남는다). 피클이 아닌 세션(크루·오르카 등)에는 이 필드를 붙이지 않는다.

## 5. 연결하면 다리는 반드시 떠 있다(12-09)

`POST /api/setup/connect {name:"pickle:<id>"}`(설정의 「QR로 연결」·「다시 연결」이 마치는 길)는 자동 실행을 등록하는 것으로 끝내지 않고 **pid로 실제 기동을 확인**한다.

1. 등록(맥 launchd · 윈도우 시작프로그램 `.vbs` · 리눅스 systemd) → 1.2초 안에 pid가 살아나면 끝. 등록 자체가 실패하면(systemd 없는 오라클 VM·컨테이너 등) 경고만 남기고 3번(직접 실행)으로 넘어간다.
2. 아니면 `kick`(다시 띄우기) → 4초 동안 pid 확인.
3. 그래도 안 뜨면 **서버가 다리를 직접 `detached`로 띄운다**(로그 `<이름>.out`). 윈도우에서 시작 스크립트가 정책·백신·좁은 PATH 때문에 실행되지 않는 PC도 이 길로 뜬다.
4. 끝까지 안 되면 오류로 알린다(「로그인은 됐지만 피클 다리를 켜지 못했습니다」 + 로그 경로). 예전에는 조용히 성공으로 돌려줘 화면에 「연결됨 · 멈춤」만 남았다.

서버는 5초 뒤 한 번, 그 뒤 60초마다 **연결됨 + 자동 실행 등록됨 + 안 돌고 있음**인 피클을 다시 켠다. 다리가 죽어도 사람이 다시 누를 필요가 없다. 다시 켜 본 뒤 2.5초 더 살아 있는지 보고(뜨자마자 죽는 다리를 성공으로 세지 않는다), 살아 있으면 다음 점검(60초 뒤)에 바로 다시 시도하고, **연달아 실패할 때만** 간격을 5·10·20·40·60분으로 늘린다. 윈도우는 `wscript.exe`를 PATH가 아니라 `%SystemRoot%\System32`에서 찾고, 실행 결과가 실패면 곧바로 직접 실행으로 넘어간다.

## 6. 한도

- 방 정원 12명(크루·피클·웹 손님 모두 포함, 방 주인은 세지 않음) → 피클 7~10명 + 크루가 함께 들어간다.
- 새 대화에서 한 번에 고르는 수 1~10, 이미 연 방에 더하기 1~10(합계 12까지).
- 연결할 수 있는 피클 계정 50개.

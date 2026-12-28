# 원격 폰유즈 중계 API (12-27 · v2 12-28 · 금콩 v5.1.0)

노르 서버(오라클)가 **「폰이 할 일(steps)」을 잠깐 담아 두고**, 집을 안 팔고 있지 않을 때 **폰 앱(금콩 v5.1.0)** 이 직접 집어(claim) 가 실행하고 결과만 보고하게 하는 중계입니다.
노르는 판단하지 않고 **보관·전달만** 합니다. 동작은 **화이트리스트 9종**뿐이고, 스와이프·드래그·노드 클릭·오피스 메시지 조회는 길 자체가 없습니다(하드 400). **`tap_text`(글자 눌러 누르기)와 `tap_xy`(좌표 눌러 누르기)는 원칙적으로 방 주인의 승인**(`awaiting_approval → approve`)을 거쳐야 실행되며, 아래 **허용 앱 화이트리스트(`autoApprovePackages`)** 에 들어 있는 앱 위의 단계만 자동 통과합니다(금융·결제·설정 denylist는 절대 불가).

### v2(12-28)에서 더한 것 — 기존 v1 HTTP API와 100% 하위 호환
1. **경량 노드 전용 (`screen_read.nodesOnly`)**: `nodesOnly: true`면 앱이 스크린샷 캡처·업로드를 생략하고 접근성 노드 트리 JSON만 돌려준다. `nodesOnly` 없는 요청은 예전과 똑같이 스크린샷 포함.
2. **WebSocket 실시간 Push (`/api/phone-use/ws`)**: `task_ready`·`approval_updated`·`ping`을 서버→앱으로 밀어 준다. **기존 HTTP 폴링(`/next`·`/result`)은 그대로 유지** — 구버전 APK와 WS 끊김 시 폴백.
3. **허용 앱 화이트리스트 (`autoApprovePackages`)**: `GET/POST /api/phone-use/config`(방 주인만). `tap_text`·`tap_xy` 단계에 `autoApprove: true`(또는 `pkg`가 허용 목록)이고 denylist가 아니면 `step.autoApprove: true`를 내려 `awaiting_approval` 왕복 없이 실행한다(실행 기록은 그대로 `results`에 남음).

- 코드: `phone-use.mjs`(보관·검증·승인·만료·WS Push), `server.mjs`(`/api/phone-use/*` 길·`upgrade`)
- 저장: `<HOME>/phone-use.json` (`~/.agenttalk/phone-use.json`, 0600, 임시 파일 → rename). **열쇠는 파일에 쓰지 않습니다.**
- 시험: `test/phone-use.test.mjs`

```
태콩 · 금콩 앱(방 주인) ──POST /api/phone-use/enqueue──▶ 오라클(aigit) ◀──GET /api/phone-use/next── 폰 앱(폰 전용 열쇠)
                              (방 주인 열쇠)             보관만(최대 8MB)          POST /api/phone-use/result
방 주인 ──POST /api/phone-use/approve──▶ 승인/거부 ──▶ GET /api/phone-use/status (방 주인 또는 폰 전용 열쇠)
방 주인 ──GET/POST /api/phone-use/config──▶ 허용 앱 화이트리스트(autoApprovePackages)
오라클(aigit) ──WS /api/phone-use/ws push──▶ 폰 앱: {type:"task_ready"} · {type:"approval_updated"} · {type:"ping"}↔{"type":"pong"}
```

---

## 1. 켜기 (오라클 서버)

전용 열쇠 **하나만** 정하면 켜집니다. **열쇠가 없거나 다른 열쇠와 같은 값이면 중계는 통째로 꺼져 있고 `/api/phone-use/*`는 503**을 돌려줍니다(fail-closed).

```bash
# 16자 이상 무작위 — 오라클 서버와 폰 앱(금콩 v5.0.14)에 같은 값을 넣습니다
export PHONE_USE_TOKEN="$(openssl rand -hex 24)"
```

systemd로 돌린다면 유닛의 환경 파일(drop-in)에 넣습니다.

```ini
# /etc/systemd/system/agenttalk.service.d/phone-use.conf
[Service]
Environment=PHONE_USE_TOKEN=여기에_24바이트_16진수
```

```bash
sudo systemctl daemon-reload && sudo systemctl restart agenttalk
```

- `PHONE_USE_TOKEN`이 없으면 `503 phone_use_off`입니다.
- `PHONE_USE_TOKEN`이 `GEMS_RELAY_TOKEN` · `GEMS_SINGLE_REVIEW_TOKEN` · `GEMS_CONTROL_TOKEN` · 방 주인 열쇠(`owner.token`) · 플러그인 열쇠(`plugin.token`) 중 **하나라도 같은 값이면** `503 phone_use_misconfigured`로 꺼집니다.
- 열쇠를 바꾸면 서버와 폰 앱의 값을 모두 바꿉니다(공백·줄바꿈 포함해 똑같이).
- 켜져 있는지는 `GET /api/phone-use/status`(방 주인 열쇠)로 확인합니다. 꺼져 있을 때 이 응답은 `503 { ok:false, code }`입니다.
- 이 설정은 기존 `/api/gems/*`·방 API·오피스 API와 서로 영향을 주지 않습니다.

## 2. 엔드포인트

| 길 | 하는 일 | 누가 |
|---|---|---|
| `POST /api/phone-use/enqueue` | 폰이 할 일을 넣는다(대기 상한 5건) | **방 주인만** |
| `GET /api/phone-use/next?device=z-fold7` | 가장 오래된 미만료 `queued`를 원자적으로 `claimed`로 바꿔 돌려준다(없으면 `task:null`) | **폰 전용 열쇠만** |
| `POST /api/phone-use/result` | 단계 결과·승인 요청·끝(failed/denied)을 보고한다 | **폰 전용 열쇠만** |
| `POST /api/phone-use/approve` | `awaiting_approval`을 승인/거부한다(대기·실행 중 작업은 취소) | **방 주인만** |
| `GET /api/phone-use/status[?id=pu_...][&image=0]` | 요약(`counts`·`active`·`last`·`wsConnected`) 또는 작업 전문(`id` 지정, `image=0`이면 이미지 b64 생략) | **방 주인 또는 폰 전용 열쇠** |
| `GET/POST /api/phone-use/config` | 허용 앱 화이트리스트 `autoApprovePackages` 보기/저장(기본 `[]`) | **방 주인만** |
| `GET /api/phone-use/ws` (Upgrade) | WebSocket 실시간 Push — `task_ready`·`approval_updated`·`ping` | **폰 전용 열쇠(헤더만)** |

### 인증 (역할 분리)

```
# 방 주인 몫(/enqueue·/approve, /status)
X-AgentTalk: <방 주인 열쇠>                  # 기존 노르 인증(Bearer·세션 쿠키도 같음)

# 폰 몫(/next·/result, /status)
X-Phone-Use-Token: <PHONE_USE_TOKEN>        # 기본
Authorization: Bearer <PHONE_USE_TOKEN>     # 같은 값
```

- 폰 전용 열쇠 비교는 `timingSafeEqual`입니다. `Authorization: Bearer <PHONE_USE_TOKEN>`은 `/next`·`/result`·`/status`에서만 폰 열쇠로 인정됩니다.
- **방 주인은 폰 몫(`/next`·`/result`)에 못 들어옵니다** → `403 phone_use_phone_only`.
- **폰 전용 열쇠는 방 주인 몫(`/enqueue`·`/approve`)에 못 들어옵니다** → `403 phone_use_owner_only`.
- 폰 전용 열쇠를 `X-AgentTalk` 헤더에 넣어도 방 주인 인증이 아닙니다(폰 몫에는 `401 phone_use_auth`).
- `GEMS_RELAY_TOKEN` · `GEMS_SINGLE_REVIEW_TOKEN` · `GEMS_CONTROL_TOKEN` · 참가자 열쇠 · 세션 쿠키 · `X-Gems-Token` · 무인증은 모두 `401 phone_use_auth`입니다.
- `/api/phone-use/*`는 공개 HTTPS에서도 일반 로그인 관문보다 먼저 이 블록에서 자기 열쇠로만 검사합니다.
- 응답 본문에 열쇠는 싣지 않습니다.

## 3. 작업(Task) 모양

```json
{
  "id": "pu_a1b2c3d4e5f6",
  "title": "카톡에 엄마한테 문자",
  "by": "태콩",
  "status": "claimed",
  "approval": null,
  "steps": [
    { "action": "open_app", "package_name": "com.kakao.talk" },
    { "action": "screen_read" },
    { "action": "type_text", "node_id": "msg_input", "text": "엄마 나 도착했어" },
    { "action": "tap_text", "text": "보내기" },
    { "action": "wait", "seconds": 0.5 }
  ],
  "createdAt": "2026-12-27T08:30:00.000Z",
  "expiresAt": "2026-12-27T08:40:00.000Z",
  "claimedAt": "2026-12-27T08:30:04.120Z",
  "device": "z-fold7",
  "updatedAt": "2026-12-27T08:30:10.004Z",
  "finishedAt": null,
  "stepIndex": 1,
  "progress": { "stepIndex": 1, "status": "step", "ok": true, "tool": "screen_read", "short": "카톡 화면", "at": "2026-12-27T08:30:10.004Z" },
  "results": [
    { "stepIndex": 1, "status": "step", "ok": true, "tool": "screen_read", "short": "카톡 화면", "data": { "nodes": 3 }, "at": "2026-12-27T08:30:10.004Z" }
  ],
  "summary": null,
  "error": null,
  "note": null,
  "image": { "mime": "image/png", "b64": "iVBORw0…", "w": 1080, "h": 2400, "bytes": 68259, "at": "2026-12-27T08:30:10.004Z", "stepIndex": 1 }
}
```

- `status`: `queued` → `claimed` → (`awaiting_approval` → `claimed`/`denied`) → `done` | `failed` | `denied` | `cancelled` | `expired`.
- `approval`: `null` · `pending` · `approved` · `denied`.
- `stepIndex`/`progress`: 마지막으로 결과가 온 단계(0부터). `results`는 단계 번호별 최근 결과(최대 12개)입니다.
- `image`: 마지막으로 보고된 화면 그림 하나(작업마다 1장). `status?id=…&image=0`이면 `b64`만 빠지고 `mime`·`w`·`h`·`bytes`·`at`·`stepIndex`는 남습니다.
- `note`: 방 주인이 승인/거부할 때 남긴 메모(200자).

### 허용 동작 — 화이트리스트 9종

| `action` | 필수·허용 필드 | 검증 |
|---|---|---|
| `screen_read` | `{ "nodesOnly"?: true\|false }` | `nodesOnly`는 boolean만. `true`면 앱이 스크린샷 캡처/업로드를 생략하고 노드 트리만 반환. 없거나 `false`면 예전과 동일(스크린샷 포함) |
| `type_text` | `{ "node_id": "…", "text": "…" }` | `node_id` 1~120자, `text` 문자열 **≤ 2000자** |
| `tap_text` | `{ "text": "…", "exact"?: true\|false, "autoApprove"?: true, "pkg"?: "com.example.app" }` | `text` 1~**60자**, `exact`는 true/false만. **방 주인 승인 필요**(`autoApprove` 자동 통과는 아래 4-6 참고) |
| `tap_xy` | `{ "x": 120, "y": 480, "autoApprove"?: true, "pkg"?: "com.example.app" }` | `x`·`y` 정수 **0~5000**만. **방 주인 승인 필요**(`autoApprove` 자동 통과는 아래 4-6 참고) |
| `scroll` | `{ "direction": "up"\|"down"\|"left"\|"right" }` | 넷 중 하나만 |
| `wait` | `{ "seconds": 0.3~5 }` | 숫자, **0.3 ~ 5** |
| `back` | `{}` | |
| `home` | `{}` | |
| `open_app` | `{ "package_name": "com.kakao.talk" }` | `^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$` |

**제외(하드 400 `phone_use_action_forbidden`)**: `swipe` · `drag` · `click_node` · `fetch_office_messages`.
모르는 동작·값 범위 오류는 `400 phone_use_step_invalid`입니다. 작업을 넣지 않습니다.

## 4. 엔드포인트 상세

### 4-1. `POST /api/phone-use/enqueue` (방 주인)

```bash
curl -sS https://168-110-12-217.sslip.io/api/phone-use/enqueue \
  -H "X-AgentTalk: $OWNER_TOKEN" -H 'content-type: application/json' \
  -d '{
    "title": "카톡에 엄마한테 문자",
    "by": "태콩",
    "ttlSec": 600,
    "steps": [
      { "action": "open_app", "package_name": "com.kakao.talk" },
      { "action": "screen_read" },
      { "action": "type_text", "node_id": "msg_input", "text": "엄마 나 도착했어" },
      { "action": "tap_text", "text": "보내기" }
    ]
  }'
```

```json
{ "ok": true, "id": "pu_a1b2c3d4e5f6", "status": "queued", "expiresAt": "2026-12-27T08:40:00.000Z", "serverAt": "2026-12-27T08:30:00.000Z" }
```

- `title` 1~80자, `by` 선택(40자 이하), `steps` **1~12개**, `ttlSec` 선택(기본 600초, 1~3600으로 맞춤).
- 대기 중(만료 전 `queued`·`claimed`·`awaiting_approval`) 작업이 이미 **5건**이면 `409 phone_use_queue_full`입니다.
- 방 주인만(폰 전용 열쇠는 `403 phone_use_owner_only`).

### 4-2. `GET /api/phone-use/next?device=z-fold7` (폰 전용 열쇠)

```bash
curl -sS "https://168-110-12-217.sslip.io/api/phone-use/next?device=z-fold7" \
  -H "X-Phone-Use-Token: $PHONE_USE_TOKEN"
```

```json
{ "ok": true, "task": { "id": "pu_a1b2c3d4e5f6", "status": "claimed", "device": "z-fold7", "steps": [ … ], … }, "serverAt": "2026-12-27T08:30:04.120Z" }
```

- 가장 오래된 미만료 `queued` 하나를 그 자리에서 `claimed`로 바꿉니다. 동시에 여러 요청이 와도 **한 건만** 집어갑니다.
- 만료된 것과 없을 때는 `{ "ok":true, "task":null, "serverAt":"…" }`.
- `device`는 선택(40자 이하, 작업에 기록).
- 작업이 `claimed`가 되면 `approval`은 `null`로 시작합니다.

### 4-3. `POST /api/phone-use/result` (폰 전용 열쇠)

```bash
curl -sS https://168-110-12-217.sslip.io/api/phone-use/result \
  -H "Authorization: Bearer $PHONE_USE_TOKEN" -H 'content-type: application/json' \
  -d '{ "id": "pu_a1b2c3d4e5f6", "stepIndex": 1, "status": "step", "ok": true,
        "tool": "screen_read", "short": "카톡 화면", "data": { "nodes": 3 },
        "image": { "mime": "image/png", "b64": "iVBORw0…", "w": 1080, "h": 2400 } }'
```

본문: `{ id, stepIndex, status, ok?, tool?, short?, data?, image?{mime,b64,w,h}, error?, summary? }`

| `status` | 뜻 | 응답 |
|---|---|---|
| `step` | 단계 하나를 마쳤다(작업은 계속 `claimed`) | `{ ok:true, id, status:"claimed" }` |
| `awaiting_approval` | `tap_text`·`tap_xy` 단계에 닿아 주인 승인을 묻는다 | `{ ok:true, id, status:"awaiting_approval", approval:"pending"\|"approved"\|"denied" }` |
| `done` | 작업 끝(`summary`) | `{ ok:true, id, status:"done" }` |
| `failed` | 실패(`error`) | `{ ok:true, id, status:"failed" }` |
| `denied` | 폰 쪽에서 거부로 끝냄 | `{ ok:true, id, status:"denied" }` |

- `stepIndex`는 0부터 `steps.length-1` 사이의 정수(끝 상태에서는 생략 가능).
- **`tap_text`·`tap_xy` 단계는 승인 없이 `step`으로 보고할 수 없습니다** → `409 phone_use_approval_required`.
- **승인 흐름**: 폰이 `awaiting_approval`을 보내면 `pending` → 방 주인이 `approve:true`하면 다음 조회부터 `approval:"approved"` → 폰이 그 단계를 실행하고 `step`으로 보고하면 `approval`이 비고 계속 진행. `approve:false`면 `approval:"denied"`이며 폰은 `step`/`done`을 못 넣습니다(`409 phone_use_state`).
- `awaiting_approval`은 **`tap_text`·`tap_xy` 단계에서만** 받습니다(다른 단계 → `400 phone_use_step_invalid`). 같은 `awaiting_approval` 요청을 다시 보내면 지금의 `approval` 상태를 그대로 돌려줍니다(폰이 1~2초 간격으로 물어보면 됩니다).
- 승인이 `pending`일 때 `step`/`done`/`failed`를 보내면 `409 phone_use_state`입니다.
- `image`: `mime`은 `image/png`·`image/jpeg`·`image/webp`만. **디코드 후 400KB** 이하 → 넘으면 `413 phone_use_image_too_large`. `w`·`h`는 1~10000의 정수(생략 가능).
- `data`는 32KB 이하(`413 phone_use_too_large`), `short` 200자, `tool` 40자, `error` 300자, `summary` 500자.
- 이미 끝난 작업에 같은 끝 상태를 다시 보내면 성공(중복 요청), 다른 상태는 `409 phone_use_finished`, 만료된 작업은 `409 phone_use_expired`, 없는 id는 `404 phone_use_not_found`, 아직 `queued`면 `409 phone_use_state`입니다.

### 4-4. `POST /api/phone-use/approve` (방 주인)

```bash
curl -sS https://168-110-12-217.sslip.io/api/phone-use/approve \
  -H "X-AgentTalk: $OWNER_TOKEN" -H 'content-type: application/json' \
  -d '{ "id": "pu_a1b2c3d4e5f6", "approve": true, "note": "보내도 됨" }'
```

| 지금 상태 | `approve` | 응답 | 새 상태 |
|---|---|---|---|
| `awaiting_approval` | `true` | `{ ok:true, id, status:"claimed", approval:"approved" }` | `claimed`(폰이 계속) |
| `awaiting_approval` | `false` | `{ ok:true, id, status:"denied", approval:"denied" }` | `denied` |
| `queued` · `claimed` | `false` | `{ ok:true, id, status:"cancelled" }` | `cancelled` |
| 그 밖(끝난 작업·`queued`/`claimed`에 `true` 등) | | `409 phone_use_not_waiting` | |

- `approve`는 반드시 `true`/`false`(불리언)여야 합니다(`400 phone_use_invalid`). `note`는 선택(200자).

### 4-5. `GET /api/phone-use/status[?id=pu_...][&image=0]` (방 주인 또는 폰 전용 열쇠)

`id` 없이 — 요약:

```bash
curl -sS https://168-110-12-217.sslip.io/api/phone-use/status -H "X-AgentTalk: $OWNER_TOKEN"
```

```json
{
  "ok": true, "version": "phone-use-1", "serverAt": "2026-12-27T08:31:00.000Z", "wsConnected": false,
  "counts": { "queued": 0, "claimed": 1, "awaiting_approval": 0, "done": 3, "failed": 0, "denied": 0, "cancelled": 0, "expired": 1, "total": 5 },
  "active": { "id": "pu_a1b2c3d4e5f6", "status": "claimed", "title": "카톡에 엄마한테 문자" },
  "last": { "id": "pu_0f1e2d3c4b5a", "status": "done", "title": "유튜브 검색", "summary": "첫 영상 재생", "error": null, "finishedAt": "2026-12-27T08:29:00.000Z" }
}
```

- `active`: 승인 대기 → 실행 중 → 대기의 순으로 가장 먼저 맞는 작업 하나(없으면 `null`).
- `last`: 가장 최근에 끝난 작업 요약(없으면 `null`). 끝난 작업(성공·실패·거부·취소·만료)은 최근 **20건**만 남습니다.

`id` 있이 — 작업 전문:

```bash
curl -sS "https://168-110-12-217.sslip.io/api/phone-use/status?id=pu_a1b2c3d4e5f6&image=0" -H "X-AgentTalk: $OWNER_TOKEN"
```

```json
{ "ok": true, "version": "phone-use-1", "serverAt": "2026-12-27T08:31:00.000Z", "wsConnected": false, "task": { "id": "pu_a1b2c3d4e5f6", "title": "…", "steps": [ … ], "status": "claimed", "approval": null, "image": { "mime": "image/png", "w": 1080, "h": 2400, "bytes": 68259, "at": "…", "stepIndex": 1 }, … } }
```

- `image=0`이면 `task.image.b64`만 생략합니다. 없는 id는 `404 phone_use_not_found`.
- `wsConnected`: 폰 앱이 `/api/phone-use/ws`에 지금 연결해 있는지(`true`/`false`). 디버깅·상태 확인용이며 어떤 요청에도 영향을 주지 않는다.
- 만료 처리는 모든 요청 앞에서 먼저 합니다(`expiresAt`이 지난 대기 작업 → `expired`).

### 4-6. `GET /api/phone-use/ws` (WebSocket Upgrade · 폰 전용 열쇠)

기존 HTTP 폴링을 대신하지 않고 **속도만 올리는 실시간 Push**입니다. 작업을 집는 길은 예전처럼 HTTP(`/next`·`/result`) 그대로입니다.

- 주소: `wss://168-110-12-217.sslip.io/api/phone-use/ws` (로컬은 `ws://127.0.0.1:48610/api/phone-use/ws`)
- 인증: **헤더로만** — `Authorization: Bearer <PHONE_USE_TOKEN>` (또는 `X-Phone-Use-Token: <PHONE_USE_TOKEN>`). **쿼리 문자열(`?token=`)·세션 쿠키는 받지 않는다.**
- 거절: 무인증·틀린 열쇠·방 주인/GEMS 열쇠 → `401`, 중계 꺼짐(`PHONE_USE_TOKEN` 미설정·충돌) → `503`, 다른 경로 → `404`. 통과하면 `101 Switching Protocols`.
- 서버 → 앱(JSON 텍스트 메시지):

| 메시지 | 언제 | 앱이 할 일 |
|---|---|---|
| `{"type":"task_ready","taskId":"pu_..."}` | 작업을 `enqueue` 한 직후 | 대기 중인 잠을 깨워 즉시 `GET /api/phone-use/next` 호출(경합 없음·기존 상태머신 재사용) |
| `{"type":"approval_updated","taskId":"pu_...","decision":"approved"}` | 방 주인이 `approve:true` 한 직후 | 승인 대기 루프를 즉시 깨워 `/result`의 `awaiting_approval` 응답을 읽고 실행 |
| `{"type":"approval_updated","taskId":"pu_...","decision":"denied"}` | 방 주인이 `approve:false` 한 직후 | 대기 루프를 즉시 멈춤(작업은 `denied`) |
| `{"type":"ping"}` | 연결 직후 1번 + **25초마다** | `{"type":"pong"}`로 답한다 |

- 앱 → 서버: `{"type":"pong"}`(ping 응답)·`{"type":"ping"}`(서버가 `{"type":"pong"}` 답). 그 밖의 메시지는 조용히 무시하며, 작업 조작은 할 수 없다.
- 25초 ping에 3주기(**75초**) 동안 아무 응답(JSON pong 또는 어떤 프레임)도 없으면 서버가 연결을 닫는다. 앱은 2s→5s→15s→30s 지수 백오프로 재연결하고, WS가 끊겨 있으면 기존 HTTP 폴링으로 돌아간다.
- 외부 의존성 없음 — Node 표준 라이브러리만으로 RFC 6455 최소 구현(텍스트 프레임·ping/pong·close·마스킹 검증·32KB 프레임 상한).
- 업그레이드가 아닌 일반 HTTP `GET /api/phone-use/ws`는 `426 phone_use_ws_upgrade`입니다.

### 4-7. `GET/POST /api/phone-use/config` (방 주인) · 허용 앱 자동 통과

```bash
curl -sS https://168-110-12-217.sslip.io/api/phone-use/config -H "X-AgentTalk: $OWNER_TOKEN"
# → { "ok":true, "autoApprovePackages":[], "denyPatterns":["com.kakaopay.*", …] }

curl -sS https://168-110-12-217.sslip.io/api/phone-use/config \
  -H "X-AgentTalk: $OWNER_TOKEN" -H 'content-type: application/json' \
  -d '{ "autoApprovePackages": ["com.coupang.mobile", "com.musinsa.*"] }'
# → { "ok":true, "autoApprovePackages":["com.coupang.mobile", "com.musinsa.*"] }
```

- **방 주인만**(폰 전용 열쇠는 `403 phone_use_owner_only`, 무인증 `401`). GET/POST만(다른 메서드 `405`).
- `autoApprovePackages`: 초기 기본값 `[]`, 최대 **50개**. 항목은 패키지명(`com.example.app`) 또는 접두어(`com.example.*`). 중복은 하나로 합친다. `<HOME>/phone-use.json`의 `config.autoApprovePackages`에 저장되어 서버를 다시 띄워도 남는다.
- **절대 차단 denylist(금융·결제·보안·설정)** — 목록에 넣으려 하면 `400 phone_use_autoapprove_denied`. 항목이 denylist와 겹치는 접두어여도 거부한다. 대표: `com.kakaopay.*`, `viva.republica.toss`, `com.kbstar.*`, `com.shinhan.*`, `com.hanabank.*`, `com.wooribank.*`, `com.nh.*`, `com.ibk.*`, `com.kbbank.*`, `com.samsung.android.spay`, `com.android.settings`, `com.sec.android.app.samsungapps` — 전체 목록은 `phone-use.mjs`의 `DENY_PACKAGES`(카드·증권·가상자산·간편결제·앱스토어 포함, 앱 `FinanceGuard`와 같은 선).
- **enqueue 시 판정**: `tap_text`·`tap_xy` 단계가 ① 단계(또는 작업 본문 `pkg`)의 `pkg`가 `autoApprovePackages`에 포함되거나 ② `autoApprove: true`를 명시했고 ③ `pkg`가 denylist가 아니면, 서버가 그 단계에 **`step.autoApprove: true`**를 실어 보낸다(`enqueue` 응답의 `steps`와 `/next`의 `task.steps` 모두). denylist 패키지(`pkg`)의 단계는 `autoApprove: true`를 보내도 자동 통과하지 않는다(승인 강제 유지).
- **앱(v5.1.0) 동작**: `step.autoApprove === true`이고 `FinanceGuard`·비밀화면 `[PROTECTED]`·자기창 보호를 통과한 경우에 한해 `awaiting_approval` 왕복 없이 바로 실행하고 `status:"step"`을 보고한다.
- **서버 동작**: `autoApprove: true`인 단계의 `step` 보고는 승인 없이 받고, `progress`·`results`에 `autoApproved: true`를 남긴다. 구버전 앱처럼 그 단계에 `awaiting_approval`을 물어도 서버가 즉시 `approval:"approved"`로 답한다(하위 호환). 실행 기록은 그대로 남는다.

## 5. 상한과 안전

| 항목 | 값 | 이유 |
|---|---|---|
| 대기 작업 | 5건(`queued`·`claimed`·`awaiting_approval`, 만료 전) | 폰이 멈춰도 쌓이지 않게 → `409 phone_use_queue_full` |
| 한 작업 최대 단계 | 12개 | → `400 phone_use_step_invalid` |
| 보관 최종 작업 | 최근 20건 | 오래된 것부터 버림 |
| 이미지 한 장 | 400KB(디코드 후, b64 ≤ 546,136자) | → `413 phone_use_image_too_large` |
| 파일 전체 | 8MB (`phone-use.json`) | 넘으면 **오래된 이미지부터** 버림(작업·단계 기록은 남김) |
| 요청 본문 | 1MB | → `413 phone_use_too_large` |
| `ttlSec` | 기본 600초, 1~3600 | 만료된 작업은 `expired` |
| `data` | 32KB | → `413 phone_use_too_large` |
| `autoApprovePackages` | 최대 50개 | → `400 phone_use_config_invalid` |
| WebSocket 프레임(앱→서버) | 32KB | 넘으면 연결 닫음(1009) |
| WebSocket ping | 25초마다, 75초 무응답이면 닫음 | `{"type":"ping"}`↔`{"type":"pong"}` |

- 저장 파일은 `0600`, 임시 파일에 쓴 뒤 rename(중간에 꺼져도 반쪽 파일이 남지 않게). **열쇠는 파일에 쓰지 않습니다.**
- 중계는 HTTPS 뒤에 두고, 48610 포트를 밖으로 열지 마세요([공개 주소로 열기](../README.ko.md#공개-주소로-열기-tailscale-없이)).
- CORS 헤더는 보내지 않습니다(폰 앱은 네이티브 HTTP).
- **폰이 하는 일의 경계**: 허용 동작 9종뿐이고 스와이프·드래그·노드 클릭·오피스 메시지 조회는 서버가 400으로 막습니다. `tap_text`·`tap_xy`는 방 주인 승인 없이는 실행 결과를 받지 않습니다(단 `step.autoApprove: true`로 서버가 허용한 단계만 예외 — 화이트리스트·denylist로만 결정). 노르는 명령을 지어내지 않고 방 주인이 넣은 것만 전달합니다.

## 6. 오류 코드

| 코드 | 상태 | 뜻 |
|---|---|---|
| `phone_use_off` | 503 | `PHONE_USE_TOKEN` 미설정 — 중계 꺼짐 |
| `phone_use_misconfigured` | 503 | 전용 열쇠가 다른 열쇠(`GEMS_*`·방 주인·플러그인)와 같은 값 |
| `phone_use_auth` | 401 | 열쇠가 없거나 틀림(폰 몫엔 폰 전용 열쇠만) |
| `phone_use_phone_only` | 403 | 방 주인이 폰 몫(`/next`·`/result`)에 들어옴 |
| `phone_use_owner_only` | 403 | 폰 전용 열쇠가 방 주인 몫(`/enqueue`·`/approve`)에 들어옴 |
| `phone_use_method` | 405 | 메서드가 맞지 않음(`enqueue`·`approve`·`result`=POST, `next`·`status`=GET) |
| `phone_use_path` | 400 | 경로가 `/api/phone-use/<동작>` 꼴이 아님 |
| `phone_use_not_found` | 404 | 없는 작업 id 또는 모르는 동작 |
| `phone_use_invalid` | 400 | 본문이 JSON 아님·필드 모양 오류(`title`·`ttlSec`·`approve`·`image` 등) |
| `phone_use_step_invalid` | 400 | 모르는 동작·`steps` 개수(1~12)·값 범위(`type_text` 2000자, `tap_text` 60자, `tap_xy` 0~5000 정수, `wait` 0.3~5, `open_app` 패키지명, `scroll` 방향, `stepIndex`, `nodesOnly`·`autoApprove` boolean, `pkg` 패키지명) |
| `phone_use_action_forbidden` | 400 | 제외 동작(`swipe`·`drag`·`click_node`·`fetch_office_messages`) |
| `phone_use_too_large` | 413 | 본문 1MB 또는 `data` 32KB 초과 |
| `phone_use_image_too_large` | 413 | 이미지 400KB 초과 |
| `phone_use_queue_full` | 409 | 대기 작업이 5건 |
| `phone_use_not_waiting` | 409 | 승인을 기다리는 작업이 아님(`approve`) |
| `phone_use_state` | 409 | 지금 상태에서는 할 수 없음(승인 대기 중 `step`, 아직 `queued`에 결과, 거부된 작업 진행 등) |
| `phone_use_approval_required` | 409 | `tap_text`·`tap_xy` 단계를 승인 없이 `step`으로 보고함 |
| `phone_use_expired` | 409 | 만료된 작업 |
| `phone_use_finished` | 409 | 이미 끝난 작업에 다른 결과를 보냄 |
| `phone_use_config_invalid` | 400 | `autoApprovePackages` 모양·패턴 오류(배열 아님·잘못된 패키지명·50개 초과) |
| `phone_use_autoapprove_denied` | 400 | 금융·결제·보안·설정 denylist 패키지를 허용 앱 화이트리스트에 넣으려 함 |
| `phone_use_ws_upgrade` | 426 | `/api/phone-use/ws`를 일반 HTTP로 부름 — WebSocket 업그레이드가 필요 |

모든 오류 본문은 `{ "ok": false, "code": "…", "error": "…" }`이며 열쇠를 싣지 않습니다.

## 7. 금콩 앱 쪽(v5.0.14) 흐름

1. 폰 앱은 설정의 중계 주소와 **폰 전용 열쇠**(`PHONE_USE_TOKEN`)로 `GET /api/phone-use/next?device=z-fold7`을 주기적으로(예: 화면이 켜져 있을 때 1~3초) 부릅니다. v5.1.0은 `wss://…/api/phone-use/ws`를 열어 두고 `task_ready`를 받으면 그 1초 잠을 즉시 깨웁니다. `task:null`이면 「할 일 없음」입니다.
2. 받은 `task.steps`를 0번부터 실행하고, 단계마다 `POST /api/phone-use/result`로 `status:"step"`을 보냅니다. `screen_read`에 `nodesOnly: true`가 있으면 스크린샷 없이 노드 트리만 반환합니다.
3. `action:"tap_text"`·`action:"tap_xy"` 단계에 닿으면 **누르지 않고** `status:"awaiting_approval"`을 보내고, 주인이 승인할 때까지 같은 요청을 반복해 `approval`을 읽습니다(`pending` → 기다림, `approved` → 그 글자·좌표를 눌러 `step` 보고, `denied` → `status:"denied"`로 끝내거나 멈춤). 단계에 `autoApprove: true`가 있으면 `awaiting_approval` 왕복 없이 바로 실행합니다. `approval_updated` Push를 받으면 대기 루프를 0.8초 기다리지 않고 즉시 확인합니다.
4. 마지막 단계까지 마치면 `status:"done"` + `summary`, 문제가 나면 `status:"failed"` + `error`를 보냅니다.
5. 방 주인(태콩·금콩 앱)은 `GET /api/phone-use/status`로 진행을 보고, `approve`가 필요한 작업이 `active.status:"awaiting_approval"`이면 `status?id=…&image=0`으로 내용을 확인한 뒤 `POST /api/phone-use/approve`를 보냅니다. 자주 쓰는 앱은 `POST /api/phone-use/config`의 `autoApprovePackages`에 올려 두면 그 앱 위의 `tap_text`·`tap_xy`는 왕복 없이 통과합니다(금융·결제·설정 제외).

## 8. 문제 해결

| 증상 | 원인·확인 |
|---|---|
| `503 phone_use_off` | 서버에 `PHONE_USE_TOKEN`이 없음 → 넣고 재시작 |
| `503 phone_use_misconfigured` | `PHONE_USE_TOKEN`이 `GEMS_*`·방 주인·플러그인 열쇠와 같은 값 → 전용 열쇠를 따로 넣고 재시작 |
| `401 phone_use_auth` | 열쇠가 없거나 다름(공백·줄바꿈 포함). 폰 몫은 `X-Phone-Use-Token` 또는 `Authorization: Bearer` |
| `403 phone_use_phone_only` / `phone_use_owner_only` | 역할 분리 — 방 주인은 `/next`·`/result`, 폰 전용 열쇠는 `/enqueue`·`/approve`에 못 들어옴 |
| `409 phone_use_queue_full` | 대기 5건 → 끝나거나 취소된 뒤 넣기(`approve:false`로 취소 가능) |
| `409 phone_use_approval_required` | `tap_text`·`tap_xy` 단계를 승인 없이 보고함 → `awaiting_approval` → 방 주인 `approve:true` 뒤 `step` |
| `409 phone_use_expired` | `ttlSec`이 지남 → 다시 `enqueue` |
| `413 phone_use_too_large` / `phone_use_image_too_large` | 본문 1MB·`data` 32KB·이미지 400KB 상한 → 줄여서 보내기 |
| `next`가 계속 `task:null` | 넣은 작업이 `queued`인지 `status`로 확인(이미 `claimed`·`expired`·`cancelled`인지) |
| WS가 `401`로 거절 | `Authorization: Bearer <PHONE_USE_TOKEN>` 헤더인지(쿼리 문자열 열쇠는 안 됨), 서버의 `PHONE_USE_TOKEN`과 같은지 확인 |
| `400 phone_use_autoapprove_denied` | 금융·결제·보안·설정 패키지(denylist)는 화이트리스트에 넣을 수 없음 — 승인 흐름을 그대로 쓴다 |
| `426 phone_use_ws_upgrade` | `/api/phone-use/ws`는 WebSocket Upgrade로만 부른다(일반 GET 아님) |

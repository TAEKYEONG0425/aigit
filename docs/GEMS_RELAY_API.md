# GEMS 현황 중계 API (12-15)

집 PC가 돌리는 **GEMS**의 현황을 오라클 서버(1GB)에 잠깐 담아 두고, **링콩 앱**과 **태콩**이 「보기만」 하게 하는 중계입니다.
판단·검색·주문은 집 PC가 하고, 중계는 **보관·전달만** 합니다. 폰에서 Tailscale을 켤 필요가 없고, 주문 권한이 서버 밖으로 나가지 않습니다.
12-16부터 단일종목 AI 분석 중계(4-3), 12-17부터 **실거래 켜기/끄기** 중계(4-4), 12-20부터 스냅샷 `meta.gateway`(집 PC 원격 제어 게이트웨이 연결·인증 상태, 4-5)가 더해졌습니다 — 조작 길은 전용 열쇠로만 들어오고, 오라클이 스스로 판단하는 길은 없습니다.

- 코드: `gems-relay.mjs`(보관·합치기·점수), `gems-single-review.mjs`(단일종목 중계), `gems-control.mjs`(실거래 켜기/끄기), `gems-gateway.mjs`(게이트웨이 상태 확인·캐시), `server.mjs`(`/api/gems/*` 길)
- 저장: `~/.agenttalk/gems-snapshot.json` · `gems-ai-scores.json` · `gems-scan-days.json`(날짜별 검색 이력) (0600)
- 관련: [GEMS PC와 Android 앱 인수인계](https://github.com/TAEKYEONG0425/gems-quant/blob/main/docs/GEMS_PC_MOBILE_HANDOFF_KO.md)

```
집 PC(GEMS) ──POST /api/gems/snapshot──▶ 오라클(aigit) ◀──GET /api/gems/snapshot── 링콩 앱 · 태콩
                     (열쇠)              보관만(4MB)                (열쇠 또는 방 주인)
```

---

## 1. 켜기 (오라클 서버)

열쇠 하나만 정하면 켜집니다. **열쇠가 없으면 중계는 통째로 꺼져 있고 `/api/gems/*`는 503**을 돌려줍니다(설정을 잊었다고 현황이 인터넷에 열리지 않게).

```bash
# 16자 이상 무작위 — 집 PC와 폰 앱에 같은 값을 넣습니다
export GEMS_RELAY_TOKEN="$(openssl rand -hex 24)"
```

systemd로 돌린다면 유닛의 환경 파일에 넣습니다.

```ini
# /etc/systemd/system/agenttalk.service.d/gems.conf
[Service]
Environment=GEMS_RELAY_TOKEN=여기에_24바이트_16진수
```

```bash
sudo systemctl daemon-reload && sudo systemctl restart agenttalk
```

- 열쇠를 바꾸면 서버와 집 PC·앱의 값을 모두 바꿉니다.
- 켜져 있는지는 `GET /api/gems/sections`(열쇠 필요)로 확인합니다.

## 2. 엔드포인트

| 길 | 하는 일 | 누가 |
|---|---|---|
| `POST /api/gems/snapshot` | 현황 스냅샷을 올린다(섹션 단위 합치기) | 집 PC(열쇠) · 방 주인 |
| `GET /api/gems/snapshot` | 전체 현황 + 섹션별 갱신 시각 + 합의 요약 + `meta.gateway`(4-5) | 링콩 앱 · 태콩(열쇠 또는 방 주인) |
| `GET /api/gems/snapshot/<섹션>` | 섹션 하나만(`?section=<섹션>`도 같음) | 〃 |
| `GET /api/gems/section/<섹션>` | 섹션 하나만 | 〃 |
| `GET /api/gems/sections` | 섹션 목록과 「무엇이 언제 들어왔나」 요약(본문 없음) | 〃 |
| `POST /api/gems/ai-scores` | 3인 합의 점수를 올린다(참가자별 한 표) | 태콩 · GPT · Gemini(열쇠) |
| `GET /api/gems/ai-scores` | 점수와 합의를 읽는다(집 PC가 폴링) | 집 PC · 앱(열쇠) |
| `GET /api/gems/scan-days` | 보관한 거래일 목록(최신 날짜부터, 최근 10일) | 링콩 앱(열쇠 또는 방 주인) |
| `GET /api/gems/scan-log/<날짜>` | 그날 이력의 요약(묶음별 행 수·대조 상태·자료 확인 필요) | 〃 |
| `GET /api/gems/scan-log/<날짜>/<묶음>` | 그날 묶음 하나를 `offset`·`limit`로 나눠 읽는다 | 〃 |
| `POST /api/gems/single-review/<날짜>/<종목>` | 단일종목 AI 분석 요청을 집 PC 게이트웨이로 중계한다 | 링콩 v4.8.6 **전용 열쇠만** |
| `GET /api/gems/single-review/<날짜>/<종목>` | 같은 중계(조회·상태 확인) | 〃 |
| `POST /api/gems/control` | **실거래 켜기 / 끄기**(`{"action":"start"|"stop"}`)를 집 PC 게이트웨이로 중계한다 | 링콩 **전용 열쇠만**(`GEMS_CONTROL_TOKEN`) |
| `GET /api/gems/market-sentiment?symbols=490470` | 미국·한국 공포탐욕, 핵심 지표 4종, 뉴스 톤, 관심종목, 종합 판정(공개 데이터 직접 조회·5분 캐시, 4-6) | 링콩 앱(열쇠 또는 방 주인) |

**인증** — 위 표에서 `GEMS_RELAY_TOKEN`을 쓰는 길은 둘 다 됩니다.

```
Authorization: Bearer <GEMS_RELAY_TOKEN>
X-Gems-Token: <GEMS_RELAY_TOKEN>
X-AgentTalk: <방 주인 열쇠>          # 기존 노르 인증(세션 쿠키도 같음)
```

읽기는 방 주인 인증도 받습니다(노르 화면·태콩이 그대로 쓰게). 쓰기도 방 주인은 됩니다.
틀린 열쇠는 `401`, 열쇠 미설정 서버는 `503 { ok:false, code:'gems_off' }`, 없는 길은 `404`입니다.

**단일종목 분석 중계(`/api/gems/single-review/*`)는 인증이 완전히 분리됩니다**(아래 4-3). 전용 열쇠 `GEMS_SINGLE_REVIEW_TOKEN`만 받고, `GEMS_RELAY_TOKEN`·방 주인 열쇠·세션 쿠키·참가자 토큰으로는 들어올 수 없습니다(401).

**실거래 켜기/끄기(`/api/gems/control`)도 인증이 완전히 분리됩니다**(아래 4-4). 전용 열쇠 `GEMS_CONTROL_TOKEN`만 받고, `GEMS_RELAY_TOKEN`·`GEMS_SINGLE_REVIEW_TOKEN`·방 주인 열쇠·세션 쿠키·참가자 토큰으로는 들어올 수 없습니다(401).

`relayVersion`은 `gems-relay-1` 그대로이고, 새 기능은 `GET /api/gems/sections`·`GET /api/gems/snapshot`의 `meta.features`로 확인합니다(`searchers.closing_scan`·`search_history.session`·`system.system.live_scan`·`system.system.funnel`·`zlib+base64`·`scan-days`·`scan-log`).

## 3. 스냅샷 보내기 (집 PC)

두 모양을 모두 받습니다. **바뀐 섹션만** 보내면 나머지는 그대로 남습니다(섹션 안의 객체는 한 단계 합칩니다. `system.system`의 `live_scan`·`funnel`은 그 안에서 한 단계 더 합칩니다).

```bash
# ① 섹션을 나눠서
curl -sS https://168-110-12-217.sslip.io/api/gems/snapshot \
  -H "Authorization: Bearer $GEMS_RELAY_TOKEN" -H 'content-type: application/json' \
  -d '{
    "source": { "gems": "GEMS", "pc_time": "2026-12-15T02:10:45+09:00", "mode": "READ_ONLY" },
    "sections": {
      "system": { "system": { "live": false, "emergency_stop": false, "session": "장외" },
                  "units": [ { "no": 1, "name": "256", "runner": "승인 확인", "holdings": 0, "filled_week": 0, "pending": 0, "last_decision": "판단 기록 없음" } ],
                  "capital": { "buying_power": 1000000, "loss_limit": null, "cost": 0, "currency": "KRW" } },
      "intraday_candidates": { "candidates": [ { "symbol": "000660", "name": "SK하이닉스", "score": 78, "found_at": "2026-12-15T10:12:30+09:00" } ] },
      "closing_candidates": { "candidates": [ { "symbol": "005930", "name": "삼성전자", "score": 82 } ] }
    }
  }'

# ② 낱개 키로 — units·capital은 system, orders·fills·positions는 account로 묶입니다
curl -sS https://168-110-12-217.sslip.io/api/gems/snapshot \
  -H "Authorization: Bearer $GEMS_RELAY_TOKEN" -H 'content-type: application/json' \
  -d '{ "units": [ { "no": 1, "name": "256" } ], "capital": { "buying_power": 1000000 } }'
```

응답:

```json
{ "ok": true, "relayVersion": "gems-relay-1", "updatedAt": "2026-12-14T17:18:18.225Z",
  "received": ["system", "intraday_candidates", "closing_candidates"], "ignored": [],
  "bytes": 352, "missing": ["search_history", "journal", "performance", "searchers", "account", "connections", "news"] }
```

- `ignored`: 모르는 낱개 키(오타 확인용). `sections` 안에 모르는 이름을 넣으면 `400 gems_section_unknown`으로 거부합니다.
- 보내는 주기: 화면이 살아 있으면 **10~30초에 한 번**, 바뀐 섹션만. 집 PC가 꺼지면 마지막 값이 그대로 남고 `updatedAt`이 늙습니다(앱이 「미수신」으로 표시).

### 섹션과 PC 메뉴

| 섹션 | PC 메뉴 | 담을 것(권장) |
|---|---|---|
| `system` | 운용 현황 | `system`(실거래·긴급정지·세션·운영 시간대·API 예상 비용), `units`(1~6호+공동·미분류: 매수 검색기·선택·공통 실행기·보유·누적 체결·미체결·최근 판단/차단 이유), `capital`(초기 운용 상태·매수 여력·손실한도·누적 비용) |
| `intraday_candidates` | 장중 검색 | `candidates`: 장중 검색기가 잡은 종목·이름·점수·근거·발견 시각(`found_at`) — 종가 검색(`closing_candidates`)과 같은 모양, 3인 합의 점수는 `ai_scores`(아래) 참고 |
| `closing_candidates` | 종가 검색 | `candidates`: 종목·이름·점수·근거, 3인 합의 점수는 `ai_scores`(아래) 참고 |
| `search_history` | 검색 기록 | `rows`: 시각·검색기·조건·결과 수 |
| `journal` | 매매일지 | `entries`: 날짜·종목·매수/매도·수량·가격·손익·메모 |
| `performance` | 수익률 분석 | `summary`·`by_day`·`by_searcher` 등 집계 |
| `searchers` | 검색기 관리 | `list`: 1~6호 검색기 이름·켜짐·마지막 실행·상태 |
| `account` | 계좌·체결 | `account`(계좌 별칭·상태), `orders`, `fills`, `positions` |
| `connections` | 연결 상태 | `brokers`·`sources`: 키움·NXT·뉴스 수집 등 연결 여부와 마지막 성공 |
| `news` | 뉴스·공시 | `articles`: 시각·출처·제목·종목·링크 |

값의 필드 이름은 **GEMS가 정한 그대로** 두세요. 중계는 이름을 바꾸지 않고, 앱은 없는 섹션·빈 값을 「미수신」으로 표시합니다.

## 4. 3인 합의 점수 (GPT · Gemini · 태콩)

참가자마다 **종목·날짜 하나에 한 표**입니다. 같은 참가자가 다시 올리면 덮어씁니다.

```bash
curl -sS https://168-110-12-217.sslip.io/api/gems/ai-scores \
  -H "Authorization: Bearer $GEMS_RELAY_TOKEN" -H 'content-type: application/json' \
  -d '{ "participant_id": "taekong", "model": "pickle",
        "scores": [ { "symbol": "005930", "score": 90, "verdict": "매수",
                      "confidence": 0.8, "basis": ["외인 순매수", "종가 강세"] } ] }'
```

- `participant_id`: `gpt` · `gemini` · `taekong` 처럼 짧은 이름(영문·한글 32자).
- `scores`는 배열, `{ "005930": 74 }` 맵, 또는 한 건(`{ symbol, score }`) 모두 받습니다.
- `date`를 안 보내면 **오늘(KST)** 로 잡습니다. 과거 날짜는 `"2026-12-14"`로 보냅니다.
- `score`는 유한한 숫자(소수 둘째 자리), `confidence`는 0~1(80처럼 보내면 0.8로), `basis`는 문자열 또는 짧은 문자열 배열.

집 PC는 폴링으로 가져갑니다.

```bash
curl -sS "https://168-110-12-217.sslip.io/api/gems/ai-scores?since=2026-12-14T17:00:00Z&symbol=005930" \
  -H "Authorization: Bearer $GEMS_RELAY_TOKEN"
```

```json
{ "ok": true, "count": 3,
  "entries": [ { "participant_id": "taekong", "symbol": "005930", "date": "2026-12-15", "score": 90,
                 "verdict": "매수", "confidence": 0.8, "basis": ["외인 순매수"], "at": "...", "receivedAt": "..." } ],
  "consensus": [ { "symbol": "005930", "date": "2026-12-15", "count": 3, "avg": 82, "min": 74, "max": 90,
                   "members": [ { "participant_id": "gemini", "score": 74, "verdict": null, "confidence": null, "at": "..." } ] } ] }
```

- 필터: `participant_id` · `symbol` · `date` · `since`(ISO 또는 ms) · `limit`(기본 200, 최대 500) · `latest=1`(참가자·종목별 최신 한 줄)
- `consensus=0`으로 합의 계산을 끌 수 있습니다.
- `GET /api/gems/snapshot`의 `ai_scores`에도 합의(최대 50건)가 함께 실려 앱이 한 번에 그립니다.

## 4-1. 새 블록 4개와 압축 (12-15)

집 PC(GEMS)가 종가 · 장중 검색을 더 자세히 중계할 때 쓰는 블록입니다. **섹션을 늘리지 않고** 기존 10섹션 안쪽에 담깁니다. 집 PC 규격은 [gems-quant `docs/GEMS_SEARCH_LOG_KO.md`](https://github.com/TAEKYEONG0425/gems-quant/blob/main/docs/GEMS_SEARCH_LOG_KO.md)와 같습니다.

| 위치 | 담긴 것 |
|---|---|
| `searchers.closing_scan` | `day` · `names` · `close` · `scanned` · `failed` · `coverage` · `overlap` · `shortlist` |
| `search_history.session` | `day` · `names` · `hits` · `news` · `reviews` · `excluded` |
| `system.system.live_scan` | `day` · `rows` · `ttl` · `authority` |
| `system.system.funnel` | `closing_day` · `matched` · `overlap` · `daily_hits` · `recent` · `errors` · `dispatched` · `analysis_limit` · `status` · `updated` · `rejected` |

- `intraday_candidates.candidates` · `closing_candidates.candidates`는 **유효 후보만** 담습니다. 검색 전체 결과는 `searchers.closing_scan`(종가)과 `search_history.session`(장중 누적)에 따로 담기고, 후보 목록과 섞이지 않습니다(섞여 오면 `warnings`의 `gems_candidates_mixed`로 알립니다).
- `system.system`은 한 단계 더 합칩니다. `live_scan`만 올려도 `funnel`·`emergency_stop`이 남고, `funnel` 한 칸만 올려도 나머지 칸과 모르는 하위 필드가 남습니다.

### 압축: `zlib+base64`

큰 목록은 객체 대신 압축해서 올립니다. 서버가 **Base64 디코드 → zlib 해제 → `bytes` 길이 대조 → UTF-8 JSON 파싱**까지 하고 **푼 값만** 보관합니다. 집 PC·앱은 압축을 몰라도 됩니다(`GET` 응답에는 늘 풀린 모양이 실립니다).

```json
{ "encoding": "zlib+base64", "bytes": 41234, "data": "eJyt…" }
```

- 순서: `data`는 **Base64로 먼저** 벗기고 그 결과를 zlib로 풉니다(집 PC `search_history.pack`).
- `bytes`는 **푼 뒤의 길이**입니다. 다르면 받지 않습니다(`gems_block_size_mismatch`).
- 실패는 **그 블록만** 「자료 확인 필요」로 표시합니다. 다른 섹션·그전 값은 그대로 두고, 저장한 스냅샷에도 압축 원문(base64)은 남기지 않습니다.

```json
{ "encoding": "zlib+base64", "bytes": 41234, "data": null,
  "needs_check": true, "code": "gems_block_size_mismatch", "error": "bytes(41234)와 푼 크기(40001)가 다릅니다" }
```

| 코드 | 뜻 |
|---|---|
| `gems_block_encoding_unknown` | `encoding`이 `zlib+base64`가 아님 |
| `gems_block_base64` | `data`가 올바른 Base64가 아님 |
| `gems_block_inflate` | zlib 해제 실패(압축이 아님·손상) |
| `gems_block_size_mismatch` | `bytes`와 푼 크기가 다름(자료가 잘렸거나 틀림) |
| `gems_block_json` | 푼 자료가 JSON이 아님 |
| `gems_block_too_large` | 푼 크기가 섹션 상한(2MB)을 넘음 |
| `gems_block_too_deep` | 푼 자료가 24단계보다 깊음 |
| `gems_block_empty` · `gems_block_size` | `data`가 비었거나 `bytes`가 올바른 정수가 아님 |

값을 바꾸지 않고 **알리기만 하는** 경고도 있습니다(`GET` 응답 `meta.warnings`, `POST` 응답 `warnings`): `gems_block_keys_missing`(빠진 칸) · `gems_block_day_invalid`(거래일이 `YYYY-MM-DD`가 아님) · `gems_block_overlap`(overlap이 숫자 5개 배열이 아님) · `gems_block_close_row` · `gems_block_hits_row` · `gems_block_live_row`(행 칸 수) · `gems_block_ttl` · `gems_block_authority`(읽기 전용 `NONE`이 아님) · `gems_candidates_mixed`.

## 4-2. 날짜별 검색 이력 (조회 전용)

`POST`로 받은 블록에서 **거래일별로** 한 벌씩 보관합니다. 집 PC가 꺼져도 폰에서 지난 거래일을 다시 볼 수 있게 하는 것이 목적이고, **주문·취소·검토 제출로 이어지는 길은 없습니다**(`authority: "NONE"`).

- 보관: 최근 **10일**(`MAX_SCAN_DAYS`), 합계 **12MB**까지. 넘으면 오래된 날짜부터 버립니다.
- 파일: `~/.agenttalk/gems-scan-days.json`(0600, 임시 파일 → rename). 압축 원문·열쇠는 저장하지 않습니다.
- 날짜는 **거래일**입니다. `searchers.closing_scan`은 그날 종가 스캔, `search_history.session`·`live_scan`은 오늘(수신일)이라 서로 다른 날짜에 담길 수 있습니다(거래일과 수신일이 다를 수 있음).

### `GET /api/gems/scan-days`

```json
{ "ok": true, "relayVersion": "gems-relay-1", "authority": "NONE",
  "days": ["2026-12-15", "2026-12-12"], "updatedAt": "2026-12-15T06:36:02.113Z",
  "meta": { "2026-12-12": { "day": "2026-12-12", "updatedAt": "…",
              "groups": { "current": 0, "hits": 0, "close": 542, "news": 0, "reviews": 0, "shortlist": 3 },
              "names": 542, "scanned": 542, "failed": 0, "coverage": 542,
              "overlap": [1162, 147, 99, 1, 0], "authority": "NONE", "status": "종가 대조 완료", "checks": [] } } }
```

### `GET /api/gems/scan-log/<날짜>` — 요약

위 `meta` 한 날짜의 내용에 `checks`(자료 확인 필요 목록)·`funnel`을 더해 줍니다. 모르는 날짜는 `404 gems_day_unknown`, `YYYY-MM-DD`가 아닌 날짜는 `400 gems_day_invalid`입니다.

### `GET /api/gems/scan-log/<날짜>/<묶음>?offset=0&limit=100`

묶음은 `current`(지금 포착) · `hits`(장중 누적) · `close`(종가 스캔) · `news`(6호 단독 뉴스) · `reviews`(개별 의견) · `shortlist`(종가 순위)입니다. `limit` 기본 100·최대 250, 모르는 묶음은 `404 gems_group_unknown`.

```json
{ "ok": true, "relayVersion": "gems-relay-1", "day": "2026-12-12", "group": "close", "authority": "NONE",
  "total": 542, "offset": 0, "limit": 1,
  "items": [[ "005930", 70000, 1000, 123456789, 3, "2026-12-12T15:30:00+09:00", "종가 순위 통과" ]],
  "names": { "005930": "삼성전자" }, "excluded": {},
  "overlap": [1162, 147, 99, 1, 0], "coverage": 542, "failed": 0,
  "updatedAt": "2026-12-15T06:36:02.113Z", "check": null }
```

- `names`·`excluded`는 **이 쪽(items)에 실린 종목만** 추립니다(행 배열은 `[0]`, 객체는 `symbol`·`code`).
- `check`는 그 묶음의 원본 블록이 「자료 확인 필요」인지이고(없으면 `null`), 행을 지어내지 않습니다.
- 모양은 집 PC 사설 게이트웨이(`GET /api/v1/swing/scan-days`, `GET /api/v1/swing/scan-log/<날짜>/<묶음>`, `mobile_gateway/swing_app.py`)와 같습니다. **PC 인증값을 서버에서 요구하지 않습니다**(오라클은 집 PC가 올린 것만 보관).
- 같은 자료를 `GET /api/gems/snapshot`(현재 값)으로도 그대로 볼 수 있습니다.

## 4-3. 단일종목 AI 분석 중계 (12-16 · 링콩 v4.8.6)

링콩 v4.8.5의 「이 종목 AI 분석 요청」을 오라클 서버를 거쳐 집 PC 사설 게이트웨이로 **중계만** 합니다. 오라클은 내용을 보관·해석하지 않고, 열어 주는 길은 아래 한 줄뿐입니다.

```
POST|GET /api/gems/single-review/<날짜>/<종목>
  오라클(aigit) ──▶ POST|GET {GEMS_UPSTREAM_URL}/api/v1/swing/single-review/<날짜>/<종목>
                     Authorization: Bearer <GEMS_UPSTREAM_SINGLE_REVIEW_TOKEN 또는 GEMS_SINGLE_REVIEW_TOKEN>
```

### 환경변수 (오라클 서버)

| 변수 | 필수 | 뜻 |
|---|---|---|
| `GEMS_SINGLE_REVIEW_TOKEN` | 필수 | 링콩 앱과 오라클만 아는 **전용** 열쇠(16자 이상 무작위). 조회용 `GEMS_RELAY_TOKEN`과 반드시 다른 값 |
| `GEMS_UPSTREAM_URL` | 필수 | 집 PC 사설 게이트웨이 주소. `http://` 또는 `https://` 절대 주소만(예: `https://desktop-pe7idh0.taild4f623.ts.net`). 끝 `/` 무시 |
| `GEMS_UPSTREAM_SINGLE_REVIEW_TOKEN` | 선택 | 집 PC에 보내는 업스트림 열쇠. 없으면 `GEMS_SINGLE_REVIEW_TOKEN`을 씁니다 |
| `GEMS_SINGLE_REVIEW_TIMEOUT_MS` | 선택 | 집 PC 응답 시간 초과(기본 15000ms, 50~60000) |

```ini
# /etc/systemd/system/agenttalk.service.d/gems.conf
[Service]
Environment=GEMS_SINGLE_REVIEW_TOKEN=여기에_전용_24바이트_16진수
Environment=GEMS_UPSTREAM_URL=https://desktop-pe7idh0.taild4f623.ts.net
# 집 PC 게이트웨이의 READ_TOKEN과 다르면 PC 쪽 전용 열쇠를 따로 지정
Environment=GEMS_UPSTREAM_SINGLE_REVIEW_TOKEN=집PC에_보낼_전용_열쇠
```

- `GEMS_SINGLE_REVIEW_TOKEN`이 없거나 `GEMS_RELAY_TOKEN`·방 주인 열쇠·플러그인 열쇠와 **같은 값이면 503**(`gems_single_review_off`·`gems_single_review_misconfigured`)으로 꺼집니다(fail-closed).
- `GEMS_UPSTREAM_URL`이 없거나 `http`/`https` 절대 주소가 아니면(사용자·비밀번호 붙은 주소 포함) 503 `gems_upstream_off`입니다.
- 이 설정들은 기존 `GEMS_RELAY_TOKEN` 조회 중계와 서로 영향을 주지 않습니다.

### 인증 (전용) — 링콩 v4.8.6 규격

```
Authorization: Bearer <GEMS_SINGLE_REVIEW_TOKEN>          # 기본
X-Gems-Single-Review-Token: <GEMS_SINGLE_REVIEW_TOKEN>   # fallback
```

- 두 헤더 중 하나만 맞으면 통과합니다(비교는 `timingSafeEqual`).
- `Authorization: Bearer <GEMS_RELAY_TOKEN>`, `X-Gems-Token`, `X-AgentTalk`(방 주인 열쇠), 세션 쿠키, 참가자 토큰, 무인증은 모두 **401 `gems_single_review_auth`**입니다. 이 경로는 아래 일반 GEMS 인증 검사보다 먼저 처리되어 방 주인·세션 예외가 적용되지 않습니다.

### 요청 검증

- `날짜`: 실제 달력의 `YYYY-MM-DD`만(`2026-02-30`·`2026-13-01`·형식 오류는 `400 gems_day_invalid`).
- `종목`: 영숫자 1~20자만(`005930`·`000660`·`AAPL` 등). 점·슬래시·공백·세미콜론 등은 `400 gems_symbol_invalid` — 경로 탐색·인젝션을 막습니다.
- 경로 조각이 정확히 `<날짜>/<종목>` 둘이 아니면 `400`, `GET`/`POST`가 아니면 `405 gems_single_review_method`.
- `POST` 본문은 JSON만, 최대 256KB(`400 gems_invalid`·`413 gems_too_large`). 본문은 뜻을 바꾸지 않고 집 PC로 그대로 전달합니다.
- `GET`의 쿼리 문자열(`?…`)은 그대로 집 PC로 전달합니다.

### 응답과 오류

- 집 PC가 `2xx`로 준 JSON은 상태코드·본문을 그대로 전달합니다.
- 집 PC가 `400·404·409·422` 등 4xx로 뜻을 담아 거부하면 그 상태코드와 JSON을 그대로 전달합니다.
- 집 PC 오류(5xx)·비JSON 응답·연결 끊김은 **502** (`gems_upstream_error`·`gems_upstream_invalid`·`gems_upstream_unreachable`·`gems_upstream_too_large`), 집 PC 인증 실패(401/403)는 **502 `gems_upstream_auth`**, 응답 시간 초과는 **504 `gems_upstream_timeout`**입니다. 오류 본문은 `{ ok:false, code, error }` JSON이며 열쇠·업스트림 주소를 싣지 않습니다.
- 업스트림으로 보내는 요청은 `Authorization: Bearer <업스트림 열쇠>`·`Accept: application/json` 뿐이고, 리다이렉트는 따라가지 않습니다(`redirect: manual`).
- **이 중계는 단일종목 분석 경로 하나만 엽니다.** 주문·계좌 제어·키움 호출 등 다른 집 PC 경로는 절대 중계하지 않습니다.

```bash
curl -sS https://168-110-12-217.sslip.io/api/gems/single-review/2026-12-16/005930 \
  -H "Authorization: Bearer $GEMS_SINGLE_REVIEW_TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "question": "지금 사도 되나" }'
```

## 4-4. 실거래 켜기/끄기 중계 (12-17)

링콩 앱의 **「실거래 켜기 / 끄기」** 를 오라클 서버를 거쳐 집 PC 사설 게이트웨이로 **중계만** 합니다. 오라클은 상태를 보관하지 않고, 집 PC가 켜고 끈 결과를 그대로 돌려줍니다.
길은 **아래 하나뿐**입니다.

```
POST /api/gems/control   { "action": "start" | "stop" }
  오라클(aigit) ──▶ POST {GEMS_UPSTREAM_URL}/api/v1/swing/control   { "action": "start" | "stop" }
                     Authorization: Bearer <GEMS_UPSTREAM_CONTROL_TOKEN 또는 GEMS_CONTROL_TOKEN>
```

### 환경변수 (오라클 서버)

| 변수 | 필수 | 뜻 |
|---|---|---|
| `GEMS_CONTROL_TOKEN` | 필수 | 오라클과 링콩 앱만 아는 **전용** 열쇠(16자 이상 무작위). `GEMS_RELAY_TOKEN`·`GEMS_SINGLE_REVIEW_TOKEN`과 반드시 다른 값 |
| `GEMS_UPSTREAM_URL` | 필수 | 집 PC 사설 게이트웨이 주소(단일종목 분석 중계와 같은 값). `http://` 또는 `https://` 절대 주소만 |
| `GEMS_UPSTREAM_CONTROL_TOKEN` | 선택 | 집 PC에 보내는 업스트림 열쇠. 없으면 `GEMS_CONTROL_TOKEN`을 씁니다 |
| `GEMS_CONTROL_TIMEOUT_MS` | 선택 | 집 PC 응답 시간 초과(기본 15000ms, 50~60000) |

```ini
# /etc/systemd/system/agenttalk.service.d/gems.conf
[Service]
Environment=GEMS_CONTROL_TOKEN=여기에_전용_24바이트_16진수
Environment=GEMS_UPSTREAM_URL=https://desktop-pe7idh0.taild4f623.ts.net
Environment=GEMS_UPSTREAM_CONTROL_TOKEN=집PC에_보낼_전용_열쇠
```

- `GEMS_CONTROL_TOKEN`이 없거나 `GEMS_RELAY_TOKEN`·`GEMS_SINGLE_REVIEW_TOKEN`·방 주인 열쇠·플러그인 열쇠와 **같은 값이면 503**(`gems_control_off`·`gems_control_misconfigured`)으로 꺼집니다(fail-closed).
- `GEMS_UPSTREAM_URL`이 없거나 `http`/`https` 절대 주소가 아니면(사용자·비밀번호 붙은 주소 포함) 503 `gems_upstream_off`입니다.
- 이 설정들은 기존 `GEMS_RELAY_TOKEN` 조회 중계·단일종목 분석 중계와 서로 영향을 주지 않습니다.

### 인증 (전용)

```
Authorization: Bearer <GEMS_CONTROL_TOKEN>          # 기본
X-Gems-Control-Token: <GEMS_CONTROL_TOKEN>         # fallback
```

- 두 헤더 중 하나만 맞으면 통과합니다(비교는 `timingSafeEqual`).
- `Authorization: Bearer <GEMS_RELAY_TOKEN>`, `Bearer <GEMS_SINGLE_REVIEW_TOKEN>`, `X-Gems-Token`, `X-AgentTalk`(방 주인 열쇠), 세션 쿠키, 참가자 토큰, 무인증은 모두 **401 `gems_control_auth`**입니다. 이 경로는 일반 GEMS 인증 검사보다 먼저 처리되어 방 주인·세션 예외가 적용되지 않습니다.

### 요청

```bash
curl -sS https://168-110-12-217.sslip.io/api/gems/control \
  -H "Authorization: Bearer $GEMS_CONTROL_TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "action": "start" }'
```

```json
{ "ok": true, "controlVersion": "gems-control-1", "action": "start", "live": true }
```

- 메서드는 **`POST`만**입니다. `GET`·`PUT`·`PATCH`·`DELETE`는 `405 gems_control_method`(인증을 통과한 뒤에 검사).
- 본문은 JSON 한 개, **최대 4KB**(`413 gems_control_too_large`). JSON이 아니면 `400 gems_invalid`.
- `action`은 **`"start"` 또는 `"stop"`뿐**입니다(앞뒤 공백만 허용). `START`·`trade`·`buy`·`sell`·`withdraw`·빈 값·숫자·객체는 `400 gems_action_invalid`이고 **집 PC를 부르지 않습니다**.
- 집 PC로 넘기는 본문은 `{"action":"start"|"stop"}` **하나뿐**입니다. 같이 보낸 다른 필드(종목·수량·계좌 등)는 집 PC로 가지 않습니다.
- 경로가 `/api/gems/control` 하나가 아니면 `400 gems_control_path`입니다.

### 응답과 오류

- 집 PC가 `2xx`로 준 JSON은 상태코드·본문을 그대로 전달합니다.
- 집 PC가 `400·404·409·422` 등 4xx로 뜻을 담아 거부하면(예: 장중이 아니라 409) 그 상태코드와 JSON을 그대로 전달합니다.
- 집 PC 오류(5xx)·비JSON 응답·연결 끊김은 **502** (`gems_upstream_error`·`gems_upstream_invalid`·`gems_upstream_unreachable`·`gems_upstream_too_large`), 집 PC 인증 실패(401/403)는 **502 `gems_upstream_auth`**, 시간 초과는 **504 `gems_upstream_timeout`**입니다. 오류 본문은 `{ ok:false, code, error }` JSON이며 열쇠·업스트림 주소를 싣지 않습니다.
- 업스트림 요청은 `Authorization: Bearer <업스트림 열쇠>`·`Accept: application/json`·`Content-Type: application/json`이고, 리다이렉트는 따라가지 않습니다(`redirect: manual`).
- **이 중계가 여는 집 PC 길은 `/api/v1/swing/control` 하나뿐입니다.** 주문·계좌 제어·출금·키움 호출 등 다른 제어 경로는 절대 중계하지 않습니다.

| 코드 | 상태 | 뜻 |
|---|---|---|
| `gems_control_off` | 503 | `GEMS_CONTROL_TOKEN` 미설정 |
| `gems_control_misconfigured` | 503 | 전용 열쇠가 다른 열쇠와 같은 값(미분리) |
| `gems_upstream_off` | 503 | `GEMS_UPSTREAM_URL` 미설정 또는 형식 오류 |
| `gems_control_auth` | 401 | 전용 열쇠가 아님(다른 열쇠·무인증) |
| `gems_control_method` | 405 | `POST`가 아님 |
| `gems_control_path` | 400 | 경로가 `/api/gems/control`이 아님 |
| `gems_invalid` | 400 | 본문이 JSON이 아님 |
| `gems_action_invalid` | 400 | `action`이 `start`/`stop`이 아님 |
| `gems_control_too_large` | 413 | 본문이 4KB를 넘음 |
| `gems_upstream_*` / `gems_upstream_timeout` | 502 / 504 | 집 PC 오류·연결 실패 / 시간 초과 |

## 4-5. 게이트웨이 상태 `meta.gateway` (12-20 · 링콩 v4.9.4)

`GET /api/gems/snapshot`(전체 스냅샷)의 `meta.gateway`에 **집 PC 원격 제어 게이트웨이**(`GEMS_UPSTREAM_URL`)의 도달·인증 상태를 싣습니다. 링콩 v4.9.4가 「GEMS 원격 연결 상태」에서 자료 조회 연결(PC → 오라클 업로드)과 따로 표시하는 값입니다.

```json
"meta": {
  "gateway": {
    "reachable": true, "auth_ok": true,
    "code": null, "error": null,
    "checkedAt": "2026-12-20T03:40:00.000Z", "lastOkAt": "2026-12-20T03:40:00.000Z"
  }
}
```

- 상태 확인은 집 PC의 `POST /api/v1/swing/control`에 **`start`/`stop`이 아닌 확인용 동작**(`{"action":"__gateway_probe__"}`) 하나를 `Authorization: Bearer <업스트림 열쇠>`로 보내는 방식입니다. 집 PC는 인증이 틀리면 `401`, 인증이 통과하고 동작이 `start`/`stop`이 아니면 `400 INVALID_ACTION`을 돌려주므로 — **실제 켜기/끄기는 보내지 않고** 도달·인증만 가릅니다.
- 짧은 **시간 초과(기본 2000ms, `GEMS_GATEWAY_TIMEOUT_MS`)** 와 **캐시(기본 20초, `GEMS_GATEWAY_CACHE_MS`)** 를 써서 스냅샷 응답을 늦추지 않습니다. 같은 순간 여러 요청이 와도 왕복은 한 번입니다. `GEMS_GATEWAY_CACHE_MS=0`이면 캐시하지 않습니다.
- `POST /api/gems/control`의 실제 결과도 바로 반영합니다(성공 → 정상·`lastOkAt` 갱신, 업스트림 401/403 → `auth_ok:false`, 시간 초과·연결 실패 → `reachable:false`).
- 확인에 실패해도 스냅샷은 **200**이며 기존 섹션 본문은 그대로입니다. 열쇠와 `GEMS_UPSTREAM_URL`은 응답·로그에 싣지 않습니다.

| 필드 | 값 | 뜻 |
|---|---|---|
| `reachable` | `true` \| `false` \| `null` | 집 PC 게이트웨이에 닿았는가. `false` = 연결 실패·시간 초과·미설정 |
| `auth_ok` | `true` \| `false` \| `null` | 업스트림 열쇠 인증이 통과했는가. `null` = 확인 못 함(도달 불가·5xx·미설정) |
| `code` | 문자열 \| `null` | 정상이면 `null`. `unconfigured`(주소 미설정) · `gems_upstream_unreachable` · `gems_upstream_timeout` · `gems_upstream_auth` · `gems_upstream_error` · `gems_upstream_not_found` · `gems_upstream_method` · `gems_upstream_redirect` |
| `error` | 문자열 \| `null` | 사람이 읽는 실패 사유(열쇠·주소 없음) |
| `checkedAt` | ISO8601 \| `null` | 이 상태를 마지막으로 확인한 시각(캐시면 그 확인 시각) |
| `lastOkAt` | ISO8601 \| `null` | 마지막으로 「닿았고 인증도 통과」했던 시각(이후 실패가 와도 유지) |

| 코드 | `reachable` | `auth_ok` | 뜻 |
|---|---|---|---|
| (정상) | `true` | `true` | 2xx 또는 400 `INVALID_ACTION` — 닿았고 인증 통과 |
| `gems_upstream_auth` | `true` | `false` | 집 PC가 401/403/407 — 업스트림 열쇠 확인 |
| `gems_upstream_unreachable` | `false` | `null` | 연결 실패 |
| `gems_upstream_timeout` | `false` | `null` | 짧은 시간 초과 안에 응답 없음 |
| `gems_upstream_error` | `true` | `null` | 집 PC 5xx·408·429 등 |
| `unconfigured` | `false` | `null` | `GEMS_UPSTREAM_URL` 미설정 또는 형식 오류 |

## 4-6. 시장 심리 `GET /api/gems/market-sentiment` (12-25 · 금콩 앱)

금콩 앱의 **시장 심리·공포탐욕 대시보드**용입니다. 집 PC(GEMS)가 꺼져 있어도 동작하도록 서버가 공개 시장 데이터를 직접 조회합니다(집 PC 경유 없음 · 주문·계좌 길 없음).

- 코드: `gems-market-sentiment.mjs` · 시험: `test/gems-market-sentiment.test.mjs` · 라이브 확인: `node scripts/check-market-sentiment.mjs`
- 인증: 기존 GEMS 중계와 같습니다(`GEMS_RELAY_TOKEN` Bearer/`X-Gems-Token` 또는 방 주인). 열쇠가 없으면 `503 gems_off`.
- 쿼리: `?symbols=490470`(기본 490470 세미파이브) — 쉼표 구분, 최대 10개. 6자리 숫자는 네이버증권(국내), 그 밖은 Yahoo 기호(`AAPL`·`^GSPC` 등).
- 메서드·경로 오류: `405 gems_sentiment_method` · `400 gems_sentiment_path`
- 캐시: **5분**(`cacheTtlSec: 300`). symbols 조합별 응답을 캐시하고 시장 지표(공통)와 종목별 자료는 따로 캐시합니다. 같은 조합이 겹쳐 오면 외부 왕복은 한 벌만 합니다.
- 자료원: CNN Fear & Greed(미국) · Yahoo Finance chart(VIX `^VIX`·코스피 `^KS11`·원달러 `KRW=X`) · 네이버증권(국내 종목 시세·일별 종가, 실패 시 Yahoo `.KS/.KQ`) · Google News RSS(코스피 증시 헤드라인 키워드 톤)
- **부분 실패에도 200**: 실패한 자리만 `자료 없음`/`확인 불가`/`데이터 없음`으로 표시하고 나머지를 그대로 내립니다. CNN이 실패하면 VIX 기반 대체 추정으로 내려가고, VIX도 실패하면 점수 자리는 `score: 50 · rating: "unknown" · label: "자료 없음"`입니다. 자료가 절반도 없으면 점수가 높아도 `verdict.action`을 `buy`로 단정하지 않습니다.

응답(귤콩 프론트엔드 고정 계약):

```json
{
  "ok": true,
  "updatedAt": "2026-12-25T02:46:40.717Z",
  "fearGreed": {
    "us": { "score": 54.3, "label": "중립", "rating": "neutral", "source": "CNN Fear & Greed" },
    "kr": { "score": 58.6, "label": "탐욕", "rating": "greed", "source": "KOSPI·USD/KRW·VIX 합성" }
  },
  "verdict": { "score": 60.6, "action": "watch", "label": "관망", "reason": "미국 54.3(중립), 한국 58.6(탐욕), ..." },
  "indicators": [
    { "key": "vix", "label": "VIX 공포지수", "value": "14.82", "signal": "good", "note": "낮은 변동성 — 시장 안정" },
    { "key": "usdkrw", "label": "원달러 환율", "value": "1333.02원", "signal": "neutral", "note": "20일 -0.8% — 보합권" },
    { "key": "ma_trend", "label": "KOSPI 이평 추세", "value": "20일선 위·혼조", "signal": "neutral", "note": "코스피 5246.43 · ..." },
    { "key": "rsi", "label": "KOSPI RSI(14)", "value": "50.6", "signal": "neutral", "note": "중립 구간(30~70)" }
  ],
  "news": { "tone": "positive", "toneLabel": "긍정적", "summary": "헤드라인 10건 — ...", "items": [{ "title": "...", "url": "...", "tone": "positive" }] },
  "watchlist": [
    { "symbol": "490470", "name": "세미파이브", "price": 16070, "changePct": -0.19, "rsi14": 56.3, "maStatus": "정배열 (20일선 위)", "signal": "good" }
  ],
  "cacheTtlSec": 300
}
```

- `indicators[].signal`·`watchlist[].signal`은 `good|neutral|caution`. 종목 자료를 못 읽었을 때만 `watchlist[].signal = "unknown"`(같은 줄 `maStatus: "데이터 없음"`).
- `verdict.action`은 `buy|watch|caution` — 가중 점수(미국 25%·한국 25%·VIX 15%·환율 10%·코스피 이평 15%·코스피 RSI 10%, 빠진 자료는 재정규화)로 65 이상 `buy`, 40 이상 `watch`, 그 아래 `caution`.
- 한국 합성 점수: 코스피 20·60일선 추세 45% + 원달러 20일 변동(원화 약세일수록 낮음) 25% + VIX 수준 30%.
- `news`의 `tone`은 제목 키워드 사전 기반의 거친 판정입니다(정확한 감성 분석 아님). 뉴스 조회가 실패하면 `tone: "neutral"`, `items: []`.
- 시험용 환경변수(평소에는 비워 둠): `GEMS_SENTIMENT_CNN_URL` · `GEMS_SENTIMENT_YAHOO_BASE` · `GEMS_SENTIMENT_NAVER_QUOTE_BASE` · `GEMS_SENTIMENT_NAVER_HISTORY_URL` · `GEMS_SENTIMENT_NEWS_URL` · `GEMS_SENTIMENT_TIMEOUT_MS`

## 5. 상한과 안전

| 항목 | 값 | 이유 |
|---|---|---|
| 스냅샷 전체 | 4MB | 오라클 1GB에서 메모리·디스크 보호 |
| 섹션 하나 | 2MB | 한 섹션이 나머지를 밀어내지 않게 |
| AI 점수 본문 | 256KB, 보관 2,000건 | 오래된 것부터 버림 |
| 중첩 깊이 | 24단계 | 순환·과도한 중첩 거부 |
| 압축 블록(zlib+base64) | 푼 크기 섹션 상한(2MB), zlib이 먼저 끊음 | 압축 폭탄이 메모리를 밀어내지 않게 |
| 날짜별 검색 이력 | 10일 · 12MB | 오라클 1GB의 디스크·메모리 보호 |

- 상한을 넘으면 `413`(`gems_too_large`·`gems_section_too_large`·`gems_too_deep`)이고 **그전 값은 그대로** 둡니다.
- `__proto__`·`constructor`·`prototype` 키는 버립니다.
- 저장 파일은 `0600`, 임시 파일에 쓴 뒤 rename(중간에 꺼져도 반쪽 파일이 남지 않게). **열쇠는 파일에 쓰지 않습니다.**
- 중계는 HTTPS 뒤에 두고, 48610 포트를 밖으로 열지 마세요([공개 주소로 열기](../README.ko.md#공개-주소로-열기-tailscale-없이)).
- **올리지 말 것**: 계좌번호·API 키·토큰·주민번호·비밀번호. 중계는 그것을 걸러 내지 않습니다. 계좌는 `"****1234"` 같은 별칭으로.
- CORS 헤더는 보내지 않습니다(링콩 앱·집 PC는 네이티브 HTTP). 브라우저 페이지에서 부르려면 같은 출처 프록시가 필요합니다.
- 중계는 **보관·전달만** 합니다. 조작 길은 **실거래 켜기/끄기(`POST /api/gems/control`) 하나**뿐이고(4-4), 주문·출금·계좌 제어·키움 호출 길은 없습니다(그런 길을 만들지 않는 것이 이 설계의 약속입니다).

## 6. 링콩 앱 쪽

1. 설정에서 **오라클 주소**(기본 `https://168-110-12-217.sslip.io`)와 **중계 열쇠**(`GEMS_RELAY_TOKEN`)를 받습니다.
2. `GET /api/gems/snapshot`을 15~30초에 한 번 부릅니다. `ETag`·스트리밍은 없으니 화면이 꺼져 있으면 부르지 않습니다.
3. `meta.missing`에 있는 섹션과 `updatedAt`이 오래된 섹션은 **「아직 안 들어옴 · 마지막 수신 …」**으로 표시합니다(0이나 빈 표로 지어내지 않기).
4. `source.mode`가 `READ_ONLY`인지 확인하고, 조작 버튼은 두지 않습니다.
5. 새 블록(`searchers.closing_scan`·`search_history.session`·`system.system.live_scan`·`system.system.funnel`)은 `meta.features`에 있는지 보고 그리고, `needs_check`인 블록은 **「자료 확인 필요」**로 표시합니다(`meta.warnings`에 이유가 있습니다).
6. 날짜별 이력은 `GET /api/gems/scan-days` → `GET /api/gems/scan-log/<날짜>/<묶음>`로 읽고, `authority`가 `"NONE"`인지 확인합니다. 과거 기록은 항상 조회 전용입니다.
7. **실거래 켜기/끄기**는 `POST /api/gems/control`에 `{"action":"start"|"stop"}`을 `GEMS_CONTROL_TOKEN`(Bearer 또는 `X-Gems-Control-Token`)으로 보내고, 응답 상태코드를 그대로 화면에 반영합니다(2xx = 반영됨, 4xx = 집 PC가 거부, 502/503/504 = 중계·집 PC 연결 문제). 켜짐 상태는 `GET /api/gems/snapshot`의 `system.system.live`로 확인합니다.
8. **원격 제어 게이트웨이 연결 상태**는 `GET /api/gems/snapshot`의 `meta.gateway`로 읽습니다(4-5). `reachable:false`면 앱은 실거래를 `꺼짐`으로 지어내지 않고 「연결 끊김 · 상태 확인 필요」로 표시합니다. `null`은 미확인입니다.

## 7. 문제 해결

| 증상 | 원인·확인 |
|---|---|
| `503 gems_off` | 서버에 `GEMS_RELAY_TOKEN`이 없음 → 넣고 재시작 |
| `401` | 집 PC·앱의 열쇠가 서버와 다름(공백·줄바꿈 포함) |
| `403 허용되지 않은 주소` | `config.json`의 `hosts`에 그 호스트가 없음 |
| `413` | 4MB·2MB 상한 → 섹션을 줄이거나 나눠 보내기 |
| `updatedAt`이 안 움직임 | 집 PC가 꺼졌거나 POST가 실패(집 PC 로그 확인) |
| 블록에 `needs_check: true` | 압축을 풀지 못함 → `code`·`error` 확인(`gems_block_*`), 집 PC가 올린 `data`·`bytes`를 다시 보기 |
| `404 gems_day_unknown` | 그 날짜를 아직 안 받았거나 10일이 지나 버림 → `GET /api/gems/scan-days`로 보관한 날짜 확인 |
| `404 gems_group_unknown` | 묶음 이름은 `current`·`hits`·`close`·`news`·`reviews`·`shortlist`만 |
| `503 gems_single_review_off` / `gems_single_review_misconfigured` | `GEMS_SINGLE_REVIEW_TOKEN` 미설정 또는 다른 열쇠와 같은 값 → 전용 열쇠를 따로 넣고 재시작 |
| `503 gems_upstream_off` | `GEMS_UPSTREAM_URL` 미설정 또는 `http`/`https` 주소가 아님 |
| `401 gems_single_review_auth` | 단일종목 중계는 전용 열쇠만 받음 — `GEMS_RELAY_TOKEN`·방 주인 열쇠로는 못 들어옴 |
| `502 gems_upstream_*` / `504 gems_upstream_timeout` | 집 PC 게이트웨이가 꺼졌거나 오류·시간 초과 → PC 게이트웨이와 `GEMS_UPSTREAM_SINGLE_REVIEW_TOKEN` 확인 |
| `503 gems_control_off` / `gems_control_misconfigured` | `GEMS_CONTROL_TOKEN` 미설정 또는 다른 열쇠와 같은 값 → 전용 열쇠를 따로 넣고 재시작 |
| `401 gems_control_auth` | 실거래 제어는 전용 열쇠만 받음 — `GEMS_RELAY_TOKEN`·단일종목 열쇠·방 주인 열쇠로는 못 들어옴 |
| `400 gems_action_invalid` | `action`은 `start`·`stop`만(대소문자 구분). 다른 값은 집 PC로 가지 않음 |
| `meta.gateway.reachable:false` (`unconfigured`) | 오라클에 `GEMS_UPSTREAM_URL`이 없음 → 주소를 넣고 재시작 |
| `meta.gateway.auth_ok:false` (`gems_upstream_auth`) | 업스트림 열쇠가 집 PC와 다름 → `GEMS_UPSTREAM_CONTROL_TOKEN` 또는 `GEMS_CONTROL_TOKEN` 확인 |

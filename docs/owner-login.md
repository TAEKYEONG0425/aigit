# 방 주인 로그인 · QR 로그인 (12-09)

Tailscale 없이 **공개 HTTPS 주소**(예: 오라클 클라우드 + Caddy/nginx 리버스 프록시)로 이 PC의 대화방 화면(`ui-chat.html`)에 들어오는 길.

관련 코드: `owner-login.mjs`(비밀번호·세션·QR 챌린지 저장소), `owner-auth-web.mjs`(로그인 화면·승인 화면·`/api/auth/*`), `server.mjs`(호스트 검사·인증 게이트), `ui-chat.html`(설정 → 방 주인 로그인).

---

## 1. 무엇이 바뀌나

- 지금까지 서버는 `127.0.0.1:48610`(과 Tailscale serve 주소)에서만 열렸고, 브라우저는 `?k=` 열쇠 링크로 들어왔습니다.
- 이제 공개 도메인으로 들어와도 아래일 때만 열립니다.
  1. 유효한 방 주인 인증이 있을 때 — `X-AgentTalk` / `X-Mailbox-Key` 헤더(48자 hex) 또는 로그인 세션 쿠키 `ag_owner_s`
  2. 로그인·QR·인증 주소(`/login`, `/login/approve`, `/api/auth/*`)일 때
- 그 밖의 미인증 요청은 그대로 막습니다. 브라우저로 `/`에 들어오면 대화방 화면 대신 `/login`으로 보냅니다.
- `127.0.0.1`·`localhost`·Tailscale serve 주소는 예전과 똑같이 동작합니다(하위 호환).

## 2. 쓰는 법 (방 주인)

1. 이 PC에서 에이지트 화면 → 설정(톱니) → **방 주인 로그인** → **정하기**에서 비밀번호(8자 이상)를 정합니다.
2. 공개 주소(예: `https://aigit.example.com`)를 엽니다 → 로그인 화면이 나옵니다.
3. 그 컴퓨터에서 처음이면 **비밀번호로 로그인**합니다(30일 동안 기억). 이미 로그인해 둔 기기가 있으면 QR로 들어옵니다.
4. **다른 컴퓨터**는 QR만 찍으면 됩니다.
   - 다른 컴퓨터 브라우저에 QR이 보임 → 이미 로그인해 둔 **휴대폰이나 집 PC 카메라**로 스캔 → 열린 화면에서 **승인** → 다른 컴퓨터가 자동으로 로그인됩니다.
   - QR은 **3분 만료·1회용**입니다.
   - 승인 화면에 그 기기(브라우저·IP·시각)가 표시됩니다. 방 주인이 맞을 때만 승인하세요.
   - 스캔한 기기가 아직 로그인 전이면 그 화면에서 비밀번호를 한 번 물어봅니다(승인한 기기도 함께 로그인됩니다).
5. 설정 → **모두 로그아웃**으로 모든 기기의 세션을 끊을 수 있습니다.

> 비밀번호를 정하기 전에는 QR이 만들어지지 않습니다. 로컬 화면·`?k=` 링크·열쇠 헤더는 그대로 쓸 수 있습니다.

## 3. 리버스 프록시

서버는 `127.0.0.1:48610`에만 열립니다. 방화벽에서 48610을 밖으로 열지 말고, 프록시만 443을 받게 하세요.

**Caddy**

```
aigit.example.com {
    reverse_proxy 127.0.0.1:48610
}
```

Caddy는 `Host`·`X-Forwarded-Proto`·`X-Forwarded-Host`를 그대로 넘깁니다. 인증서도 자동입니다.

**nginx**

```nginx
server {
    listen 443 ssl http2;
    server_name aigit.example.com;
    ssl_certificate     /etc/letsencrypt/live/aigit.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/aigit.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:48610;
        proxy_http_version 1.1;
        proxy_set_header Host              $http_host;   # ★ 127.0.0.1로 바꾸지 말 것
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $http_host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    }
}
```

- `Host`를 `$proxy_host`(기본값, `127.0.0.1:48610`)로 바꾸면 서버가 그 요청을 「로컬 접속」으로 보고, 브라우저가 보내는 `Origin`(공개 도메인)과 어긋나 쿠키 로그인 POST가 403이 됩니다. 반드시 `$http_host`로 넘기세요.
- 웹 연결(Tailscale Funnel)의 손님 화면은 포트 48630에서 따로 돕니다. 같은 서버에서 손님 화면까지 열려면 서브도메인을 따로 두는 편이 안전합니다(손님 화면은 자기 로그인·경로를 가집니다).

## 4. 공개 호스트 고정(선택)

리버스 프록시를 여러 도메인에 물려 두었다면, 받을 호스트를 못 박아 두세요.

- `~/.agenttalk/config.json`: `{ "hosts": ["aigit.example.com"] }`
- 또는 환경 변수: `AGENTTALK_PUBLIC_HOSTS=aigit.example.com`

정해 두면 그 호스트가 아닌 요청은 403입니다(로컬 `127.0.0.1`은 늘 그대로).

## 5. 안전

| 무엇 | 어떻게 |
|---|---|
| 비밀번호 | scrypt(salt 16B, key 32B) **해시만** `~/.agenttalk/owner-login.json`(0600). 평문·복호화 가능한 값 없음 |
| 세션 | 32바이트 난수 쿠키 `ag_owner_s`, 저장은 **sha256 해시만**. `HttpOnly; Secure; SameSite=Lax; Max-Age=30일`, 기기 10대까지 |
| QR | 3분 만료·**1회용**(승인 즉시 챌린지 삭제). 링크에 32바이트 비밀 조각, 승인은 세션 쿠키나 비밀번호가 있어야만 |
| 비밀번호 대입 | IP당 10분에 10번까지, 틀리면 0.7초 늦게 응답 |
| CSRF | 세션 쿠키로 인증한 POST는 같은 출처(`Origin`)만 받음(+ SameSite=Lax) |
| 하위 호환 | `?k=` 열쇠 링크, `X-AgentTalk`, `X-Mailbox-Key`는 그대로 |

- `SameSite=Lax`인 이유: QR 링크는 카메라 앱에서 열리는 **다른 사이트발 최상위 이동**입니다. `Strict`면 로그인해 둔 폰의 쿠키가 실리지 않아 매번 비밀번호를 물어야 합니다.
- 로그인 쿠키는 `Secure`라 **HTTPS에서만** 저장됩니다. 평문 HTTP로 열면 로그인 화면에 경고가 나오고, 로그인이 유지되지 않습니다.
- QR 챌린지는 메모리에만 둡니다(서버를 다시 띄우면 진행 중이던 QR은 무효 — 새로 만들면 됩니다).

## 6. API

| method | path | 인증 | 하는 일 |
|---|---|---|---|
| GET | `/login` | 없음 | 로그인 화면(비밀번호 + QR). 이미 로그인했으면 `/`로 |
| POST | `/login` | 비밀번호 | `pass`, `next` → 세션 쿠키, `next`로 303 |
| GET | `/login/approve?id=&s=` | 비밀 조각 | QR 승인 화면(로그인된 기기면 「승인」만, 아니면 비밀번호 확인) |
| POST | `/login/approve` | 세션 쿠키 또는 비밀번호 | `id`, `s`, `act=yes|no`, (`pass`) |
| POST | `/api/auth/qr` | 없음(비밀번호가 정해져 있어야) | QR 챌린지 `{id, secret, url, svg, ttl}` |
| GET | `/api/auth/qr?id=&s=` | 비밀 조각 | 승인 확인 → 승인됐으면 `{ok:true}` + 세션 쿠키(1회용) |
| GET | `/api/auth/status` | 방 주인 | `{hasPass, sessions, via, host}` |
| POST | `/api/auth/password` | 방 주인 | `{pass}` — 정하기·바꾸기(8자 이상) |
| POST | `/api/auth/logout` | 방 주인 | `{all}` — 이 기기/모든 기기 로그아웃 |

오류는 `{ "error": "사람이 읽는 설명" }` + 400/401/403/409/410/429.

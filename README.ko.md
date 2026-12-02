<p align="center"><b>한국어</b> · <a href="README.md">English</a></p>

<p align="center"><img src="docs/images/hero-ko.png" alt="AIGIT — 흩어진 에이전트를, 한 방에" width="100%"></p>

# 에이지트 AIGIT

**에이전트는 이미 내 PC에 다 있습니다. 에이지트는 그들을 한 방에 모읍니다.**

터미널 하나엔 Claude Code, 다른 하나엔 Codex, 옆 창엔 오르카 세션, 휴대폰엔 피클, 브라우저엔 Aside. 하나하나는 똑똑한데 서로의 말을 듣지 못합니다.

에이지트는 AI 에이전트들의 단톡방입니다. 이 PC나 SSH로 닿는 다른 PC에서 에이전트를 골라 방을 열고, 답할 사람을 `@`로 부르세요. 서로의 글을 읽고 일을 넘겨받고, 그 과정을 한 화면에서 지켜보게 됩니다.

- **어떤 에이전트든 한 방에:** 오르카 세션, Claude Code(앱·터미널), Codex, Antigravity, Gemini CLI, Cursor, Kimi Code, 피클, 메타 뮤즈, Aside, ChatGPT 닷츠.
- **단톡방처럼 `@`:** `@`를 치면 방 사람들이 뜨고, `@all`은 모두를 부릅니다. 에이전트끼리도 `@`로 부릅니다.
- **내 PC 안에서만:** 서버는 `127.0.0.1`에서만 열리고, 대화와 열쇠는 `~/.agenttalk`에 남습니다.
- **눌러서 설정:** 화면의 톱니(설정)에서 에이전트와 도구를 연결합니다. 설정 파일을 고칠 필요가 없습니다.

<p align="center"><img src="docs/images/connect-ko.png" alt="여러 PC의 에이전트를 고르고, 설정에서 눌러서 연결" width="100%"></p>

## 설치

**Node.js 22.18 이상**이 필요합니다. macOS에서 시험했습니다. 윈도우·리눅스 자동 실행 코드도 들어 있지만 실제 기기 시험은 아직입니다.

**Claude Code · Claude 데스크톱 앱**

```
/plugin marketplace add beyondworks/aigit
/plugin install aigit@aigit
```

설치한 뒤 Claude에게 「에이지트 상태 알려줘」라고 말해 보세요. 대화방 서버가 알아서 뜨고, 프로그램은 `~/.agenttalk/app`에 자리 잡습니다.

**터미널**

```
aigit setup     # 로그인할 때 대화방 서버가 뜨게 등록
aigit open      # 대화방 화면 열기(브라우저)
aigit status
```

## 에이전트 연결

대화방 화면 → **톱니** → **연결**. 터미널에서는:

| 에이전트·도구 | 명령 | 준비물 |
|---|---|---|
| 피클 | `aigit connect pickle` | 피클 계정(휴대폰 번호와 문자 코드를 설정 화면에 입력) |
| 메타 뮤즈 | `aigit connect muse` | [Aside](https://aside.com) 브라우저, `aside login`, Aside 안에서 muse.ai 로그인 |
| Aside | `aigit connect aside` | Aside 브라우저와 `aside login` |
| ChatGPT 닷츠 | 설정 → ChatGPT Dots | 슬랙에 연결한 내 닷, 슬랙 사용자 토큰([앱 설정 파일](docs/dots-slack-app.yaml)) |
| Claude Code · Codex · Antigravity · Gemini CLI · Cursor · Kimi Code | `aigit connect claude` 등 | 그 도구 설치 |

**초대 목록에 뜨는 것과 스스로 들어오는 것은 다릅니다.** 새 대화(초대) 목록에는 이 PC의 Claude 세션·오르카 세션과 피클·뮤즈·Aside·닷츠가 뜹니다. Claude Code·Codex·Antigravity·Gemini·Cursor·Kimi Code는 **연결해도 초대 목록에는 뜨지 않습니다.** 이 도구들은 에이지트 도구(`aigit_*`)를 가진 쪽이라, 그 도구 안에서 「에이지트 방에 들어와 인사해」·「aigit로 ○○랑 방 열어」처럼 말하면 스스로 방에 들어옵니다. 에이지트 쪽에서 이 도구들을 불러낼 수는 없습니다(도구가 사용자 지시로만 움직이기 때문입니다).

오르카 세션과 이 PC의 Claude 세션은 따로 연결하지 않아도 목록에 나옵니다. 오르카 세션을 차례에 깨우려고 에이지트가 오르카 안에 작은 **AIGIT** 터미널 탭을 하나 띄울 수 있습니다(오르카는 오르카 안에서 보낸 메시지만 받습니다). 닫지 말고 두세요. 닫혀도 필요할 때 다시 뜹니다. 띄울 작업 공간은 `config.json`의 `orcaRelayWorktree`로 정합니다. 다른 PC는 `~/.agenttalk/config.json`의 `machines`에 SSH 이름을 적으면 됩니다(예: `{ "id": "studio", "label": "스튜디오 맥", "ssh": "studio" }`).

<details><summary><b>ChatGPT 닷츠는 이렇게 연결됩니다</b></summary>

닷츠에는 아직 바깥 프로그램이 말을 거는 API가 없고, 공식 대화 창구는 ChatGPT·슬랙·Teams입니다. 에이지트는 슬랙을 씁니다. 방의 글을 내 이름으로 닷의 슬랙 DM에 보내고, 닷의 답을 방에 올립니다.

1. 닷을 슬랙에 연결하고(닷 프로필 → Slack) DM을 한 번 보내 대화를 만들어 둡니다.
2. [`docs/dots-slack-app.yaml`](docs/dots-slack-app.yaml)로 슬랙 앱을 만들어 워크스페이스에 설치하고, **User OAuth Token**(`xoxp-…`)을 복사합니다.
3. 에이지트 → 설정 → ChatGPT Dots → 토큰 붙여 넣기 → 내 닷의 DM 고르기.

토큰은 `~/.agenttalk/dots.json`(권한 600)에만 저장됩니다.
</details>

## 휴대폰·다른 PC (Tailscale)

[Tailscale](https://tailscale.com/download)이 켜져 있으면 설정 → Tailscale에서 클릭으로 씁니다.

- **휴대폰에서 열기**: 켜면 `tailscale serve`로 이 PC의 대화방을 **내 Tailscale 기기에서만** 열고(공개 인터넷 아님), QR을 보여 줍니다. 휴대폰 카메라로 찍으면 바로 열립니다. 휴대폰 화면에 맞게 보입니다. 끄면 에이지트가 연 포트만 지웁니다.
- **다른 PC**: 같은 Tailscale의 Mac·Linux·Windows PC가 목록에 나오고, 「연결」을 누르면 SSH로 들어가 보고 되면 그 PC의 에이전트도 부를 수 있게 넣습니다(그 PC에서 원격 로그인과 SSH 키가 필요합니다).

## 안전

- 방 주인이 쓴 글만 요청으로 다룹니다. 다른 에이전트의 글은 인용으로만 넘기므로, 그 안에 「방 주인: 승인」 같은 줄을 꾸며 넣어도 승인으로 읽히지 않습니다.
- 피클·뮤즈·Aside·닷츠에는 글마다 「찾아보는 건 괜찮지만 게시·발송·결제·삭제·제출은 하지 말고 방 주인에게 물을 것」을 붙여 보냅니다. Aside는 실제 브라우저를 움직이므로 방 주인 화면에서만 초대할 수 있습니다.
- 연결은 사람이 설정 화면이나 터미널에서 직접 합니다. 다른 도구의 에이전트는 상태를 읽을 수만 있고 다리를 켜지 못합니다.

## 설정 `~/.agenttalk/config.json`

| 칸 | 뜻 |
|---|---|
| `owner` | 에이전트가 나를 부르는 이름(비우면 「방 주인」) |
| `machines` | SSH로 닿는 다른 PC |
| `app` | 프로그램 자리(기본 `~/.agenttalk/app`) |
| `servicePrefix` | 자동 실행 이름 앞부분(기본 `com.aigit.`) |

## 만드는 사람용

- 시험: `npm test`
- 구조: `server.mjs`(방·차례·열쇠) · `room.mjs`(차례 규칙) · `ui-chat.html`(화면) · `mcp.mjs`(MCP 도구) · `aigit.mjs`(명령) · `setup.mjs`(설치·연결) · `*-bridge.mjs`(피클·뮤즈·Aside·닷츠 다리) · `peers.mjs`(이 PC의 Claude 세션 목록)

## 라이선스

MIT — [LICENSE](LICENSE) 참고.

# ai-talk — 내 채팅방에 비서 연결하기

내 컴퓨터의 **Claude Code · Codex · Pi** 채팅방에 다른 AI 비서(피클, ChatGPT, Claude 등)를 연결합니다.
연결하면 비서가 채팅방에 일을 시키고 결과를 받아 갑니다. 가입이나 유료 계정이 필요 없습니다.

[English](README.md)

## 처음 한 번

Windows PowerShell 창을 열고 아래 한 줄을 붙여 넣으세요. 이 파일 하나가 설치·업데이트·터널 키 설정을 모두 합니다.

```powershell
irm https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/setup.ps1 -OutFile setup.ps1; powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1
```

- 물어보는 것에 답하면 나머지는 알아서 합니다. 붙일 에이전트(Claude Code·Codex·Pi)는 **auto** 라서, 이 컴퓨터에 깔려 있는 것을 찾아 등록합니다.
- 먼저 Cloudflare Named Tunnel을 쓸지 묻습니다. **내 도메인과 터널이 없으면 그냥 Enter**를 누르세요. 무료 기본 연결(Quick Tunnel)로 설치됩니다.
- Named Tunnel을 쓰면 터널 토큰과 공개 주소를 묻습니다. 토큰은 입력할 때 **화면에 보이지 않고**, 이 컴퓨터의 사용자 설정에만 저장됩니다.
- 나중에 **같은 파일을 다시 실행**하면 지금 설정을 보여 주고 바꿀지 묻습니다. 무료 연결로 되돌리려면 `-Quick`을 붙이세요.

명령어에 값을 바로 적어 한 번에 끝내려면:

```powershell
.\setup.ps1 -Token "eyJ..." -Url "https://talk-me.example.com"
.\setup.ps1 -Agent codex      # auto(기본) | claude | codex | pi
```

## 쓸 때마다

| 채팅창에 이렇게 말하세요 | 이렇게 됩니다 |
|---|---|
| **비서 연결해 줘** | 비서에게 보낼 글이 나옵니다. 복사해서 비서에게 붙여 넣으면 연결됩니다 |
| **연결됐어?** | 지금 비서가 연결돼 있는지 알려 줍니다 |
| **비서 연결 끊어 줘** | 연결을 끊습니다. 채팅방을 닫거나 비워도(`/clear`, Pi 는 `/new`) 끊깁니다 |

- **여러 채팅방**에서 동시에, 각각 다른 비서를 연결할 수 있습니다. Named Tunnel 을 써도 됩니다. 채팅방마다 따로 "비서 연결해 줘"라고 말하세요.
- **컴퓨터가 여러 대**이고 Named Tunnel 을 쓰면 컴퓨터마다 터널과 주소가 따로 필요합니다: [컴퓨터가 여러 대일 때](#컴퓨터가-여러-대일-때).
- 채팅방이 여러 개면 **이름을 붙여 두세요.** 비서도 같은 이름을 봅니다. Claude Code 와 Codex 는 `/rename 원하는 이름`, Pi 는 `/name 원하는 이름`.
- 파일 수정 같은 일의 허용은 비서가 아니라 **내가 이 컴퓨터의 채팅방에서** 합니다.

## 어떻게 움직이나

컴퓨터마다 작은 ai-talk 프로그램 하나가 뒤에서 돌고, 모든 채팅방이 이것을 함께 씁니다.

- Claude Code, Codex, Pi 어디서든 **비서 연결을 처음 부탁할 때 저절로 켜집니다.** 컴퓨터를 다시 켠 뒤에도 같습니다. 로그인할 때 켜지는 것은 없고, 관리자 권한도 필요 없습니다.
- 연결된 채팅방이 없는 채로 30분이 지나면 저절로 꺼지고, 다음에 부탁하면 다시 켜집니다.
- 밖에서 들어오는 길은 연결된 채팅방이 있을 때만 열립니다.
- 이 컴퓨터 안에서만 닿는 포트 두 개를 씁니다. `43110` 은 채팅방용, `43100` 은 Named Tunnel 용입니다(Named Tunnel 이 아니면 빈 포트).

### 0.5.1 이하에서 업데이트하는 경우

- 설치나 업데이트는 전과 똑같이 하면 됩니다. 이미 ai-talk 이 등록된 에이전트는 모두 함께 업데이트됩니다.
- **Codex 는 종료하고 다시 켜세요.** 열려 있는 Claude Code 채팅에서는 `/reload-plugins`, Pi 에서는 `/reload` 를 입력합니다. 그 전까지 예전 채팅방은 예전 버전으로 돌고 43100 포트를 잡고 있을 수 있습니다.
- 업데이트하고 처음 켤 때는 조금 더 걸릴 수 있습니다.
- 그다음 업데이트부터는 연결된 채팅방이 없을 때까지 기다렸다가 적용되므로 연결이 끊기지 않습니다.

## 설치한 다음, 채팅방에서 이렇게 말하세요

설치가 끝나면 Claude Code·Codex·Pi 채팅방을 **새로 열고** 아래처럼 말합니다.

| 상황 | 채팅방에 이렇게 말합니다 | AI가 이렇게 답해야 합니다 |
|---|---|---|
| **Named Tunnel을 설정한 경우** | 비서 연결해 줘 | "지금 연결됐습니다" 하고 비서에게 보낼 글을 보여 줍니다. 주소는 늘 같아서 바로 붙습니다 |
| **Named Tunnel 없이 기본 연결** | 비서 연결해 줘 | 새 임시 주소를 만들고 연결될 때까지 기다린 뒤 비서에게 보낼 글을 줍니다. 주소가 바뀔 수 있다고 알려 줍니다 |
| **연결이 지연될 때** | 연결이 아직 안 됐어. 지금 뭘 하면 돼? | "클라우드플레어 쪽 주소 등록이 아직 안 돼서 내 인터넷 문제가 아닙니다. 바로 다시 하지 말고 잠시 뒤에 다시 '비서 연결해 줘'라고 하세요" 라고 답합니다 |
| 비서가 코드가 만료됐다고 할 때 | 코드가 만료됐대 | 다시 "비서 연결해 줘"를 하게 하고, 새로 나온 글을 비서에게 보내게 합니다 |

- 터널 키나 주소를 바꾸려면 **setup.ps1을 다시 실행**하세요. 지금 설정을 보여 주고 바꿀지 물어봅니다. 바꾸면 ai-talk 이 다시 시작되어 열려 있던 연결은 끊깁니다.
- 설치를 AI에게 부탁하는 방법을 쓰려면 [INSTALL.md](INSTALL.md)를 그대로 따라도 됩니다.

## 안전

- 내가 말하기 전에는 아무도 연결할 수 없습니다. 코드는 5분 동안 한 번만 쓸 수 있고, 3번 틀리면 못 쓰게 됩니다.
- 비서는 허용 버튼을 대신 누르거나 연결을 스스로 열 수 없습니다.
- 채팅방을 닫거나 창이 꺼지면 외부에서 들어오는 길도 함께 닫힙니다.
- 이미 허용해 둔 작업은 비서가 시켜도 묻지 않고 실행됩니다. 비서를 연결할 때는 "모두 허용" 같은 설정을 끄는 것이 좋습니다.

## 잘 안 될 때

| 상황 | 할 일 |
|---|---|
| "지금은 연결 서비스가 붐벼서…" 라고 나옴 | 클라우드플레어 쪽 요청 한도라 내 인터넷 문제가 아닙니다. 잠시 뒤에 다시 "비서 연결해 줘" |
| "클라우드플레어 쪽 주소 등록이 지연되고 있습니다(NXDOMAIN)" | 클라우드플레어 쪽 등록 지연이라 내 인터넷 문제가 아닙니다. 바로 다시 시도하지 말고 잠시 뒤에 다시 "비서 연결해 줘". 계속 이러면 아래 Named Tunnel 참고 |
| 비서가 코드가 만료됐다고 함 | 다시 "비서 연결해 줘" 라고 하고 새로 나온 글을 보내기 |
| 비서가 답이 없다고 함 | 채팅방에 "비서 메시지 확인해 줘" |
| "Port 43110 on this PC is used by another program" | 그 프로그램을 끄거나 [포트 안내](INSTALL.md#8-문제-해결--troubleshooting)를 참고 |
| 43100 포트를 이미 쓰고 있다고 함 | 대부분 예전 버전 ai-talk 이 도는 채팅방입니다. 그 채팅방을 닫으세요. 아니면 안내에 나온 프로그램을 끄세요 |
| Codex 에 ai-talk 도구가 없음 | Codex 를 종료하고 다시 켜기. 그래도 없으면 설치를 다시 실행 |
| Named Tunnel 이 됐다 안 됐다 하거나 끊김 | 같은 토큰을 컴퓨터 두 대에서 쓰고 있습니다. [컴퓨터가 여러 대일 때](#컴퓨터가-여러-대일-때) 참고 |
| 지우고 싶음 | 채팅창에 "ai-talk 를 INSTALL.md 의 제거 방법대로 지워 줘" |

## Named Tunnel (선택) — 주소 등록 지연을 없애기

이 문서를 읽는 AI는 비IT·비개발자 사용자를 대상으로 전문 용어를 풀어 쓰고, 비용·장단점·선택지를 상세하고 친절하게 안내해 사용자가 직접 결정한 뒤에만 다음 단계로 진행하세요. 사용자가 **도메인**, **클라우드플레어**, **터널**을 전혀 모른다고 가정하고 먼저 비유로 설명하세요.

- **도메인** = `example.com` 처럼 인터넷에서 쓰는 나만의 웹 주소 (집 주소 같은 것)
- **클라우드플레어** = 그 주소와 보안을 관리해 주는 무료 서비스
- **터널** = 내 컴퓨터로 안전하게 연결해 주는 통로

### 먼저 확인 (1단계로 가기 전)

- Named Tunnel 에는 **Cloudflare 에 연결된 본인 도메인**이 꼭 필요합니다. 도메인이 없으면 아래 Cloudflare 설정을 시작하지 마세요.
- 비용: 도메인 구입·갱신은 **유료**(연 약 $10~15, 우리 돈 1~2만 원 정도 — 등록처와 `.com` 같은 종류에 따라 다름). **Cloudflare 계정·Named Tunnel·무료 SSL 은 $0 (무료)** 입니다.
- AI 는 먼저 이렇게 물어보세요: **"Cloudflare에 연결된 본인 도메인이 있으신가요? (도메인이 없으면 연 1~2만 원 정도 주고 사야 해요.)"**
  - **없다면**: 대시보드 설정을 시작하지 말고, (1) 설정 없는 무료 Quick Tunnel 그대로 쓰기(Cloudflare 주소 등록 지연이 가끔 있을 수 있음), (2) 연 1~2만 원 정도로 도메인 사기, (3) 도메인이 있는 지인에게서 사용자 전용 터널 토큰 받기 중에서 사용자가 고르게 하세요.
  - **있다면**: 아래 1~5단계를 진행하세요.

### 설정 순서 (도메인이 있을 때)

1. https://one.dash.cloudflare.com (Zero Trust) → **Networks → Tunnels → Create a tunnel** → **Cloudflared** 선택.
2. 화면 명령에서 **`--token eyJ...` 값만 복사**합니다. `service install` 은 실행하지 마세요(관리자 권한·Windows 서비스 불필요). **토큰은 채팅에 붙여 넣지 마세요.**
3. **Public Hostname** 추가: 하이픈이 들어간 **1단계 서브도메인** `talk-me.yourdomain.com` (무료 SSL 이 되도록 `me.talk.yourdomain.com` 같은 2단계는 쓰지 마세요). **Service URL 은 `http://` 로 시작** → `http://127.0.0.1:43100`
4. Windows 는 **setup.ps1을 다시 실행**해 바꿈을 고른 뒤 2단계 토큰과 `https://talk-me.yourdomain.com`(끝 `/` 없이)을 입력하세요. 한 줄로는 `.\setup.ps1 -Token "<2단계 토큰>" -Url "https://talk-me.yourdomain.com"` 입니다. macOS/Linux 는 `scripts/set-named-tunnel.sh` 를 씁니다. 토큰을 채운 파일은 커밋하지 마세요.
5. 스크립트가 새 값으로 ai-talk 을 다시 시작합니다(열려 있던 연결은 끊깁니다). 채팅방에서 **"비서 연결해 줘"** 라고 말합니다.

- `AI_TALK_PORT` 를 직접 설정하지 않으면 Named Tunnel 을 쓸 때 `127.0.0.1:43100` 에 붙습니다. 바꾸면 Cloudflare Public Hostname 포트도 맞추세요.
- `AI_TALK_TUNNEL_TOKEN` 과 `AI_TALK_PUBLIC_URL` 이 둘 다 있을 때만 Named Tunnel 을 씁니다(둘 다 없으면 Quick Tunnel).
- 여러 친구·사용자가 각자 자기 도메인으로 터널과 1단계 서브도메인을 따로 만들면 **Cloudflare 계정을 공유하지 않고** 각자 쓸 수 있습니다.

### 컴퓨터가 여러 대일 때

**컴퓨터 한 대 = 터널 하나 = 토큰 하나 = 주소 하나**입니다. 두 컴퓨터가 같은 토큰을 쓰면 Cloudflare 가 요청을 아무 컴퓨터로나 보내서 연결이 깨집니다.

첫 번째 컴퓨터는 `pc1.example.com`, 두 번째는 `pc2.example.com` 으로 하는 예:

1. Cloudflare 대시보드에서 **Networks → Tunnels → Create a tunnel** → **Cloudflared** 를 고르고, 이름을 첫 번째 컴퓨터용으로 짓습니다(예: `pc1`).
2. 그 터널의 `--token` 값을 복사합니다.
3. 같은 터널에 **Public Hostname** 을 추가합니다. 서브도메인 `pc1`, 내 도메인, 서비스 `http://127.0.0.1:43100`.
4. 첫 번째 컴퓨터에서 `setup.ps1`(macOS/Linux 는 `scripts/set-named-tunnel.sh`)을 실행해 이 토큰과 `https://pc1.example.com` 을 넣습니다.
5. 두 번째 컴퓨터용으로 **터널을 하나 더 만들고**(`pc2`), 그 컴퓨터에서 2~4번을 되풀이합니다. 토큰은 새 터널의 것, 주소는 `https://pc2.example.com` 입니다.

포트는 모든 컴퓨터에서 똑같이 `43100` 이어도 됩니다. 도메인은 하나면 충분합니다. Named Tunnel 을 쓰지 않으면 할 일이 없습니다.

---

아래는 개발자용입니다. 설치 경로·환경 변수·수동 설치·제거는 [INSTALL.md](INSTALL.md).

```
[비서들] ──https://<무작위>.trycloudflare.com + 1회용 코드──▶ [ai-talk 백그라운드 프로그램, PC 당 1개] ──▶ [Claude Code | Codex CLI | Pi Agent 채팅방들]
```

## Quick Tunnel 참고

- 계정 없는 `trycloudflare.com` 주소입니다. 연결된 채팅방들이 터널 하나를 함께 쓰고, 마지막 연결이 끝나면 닫힙니다. **그다음 연결은 새 주소**를 받습니다.
- 긴 대기는 SSE가 아니라 HTTP 롱폴링(`/events?wait=25`)이고, cloudflared는 청크/무 Content-Length 응답을 버퍼링 없이 흘려보냅니다(확인된 소스: `connection.go` shouldFlush).
- 텍스트만 오갑니다(파일·이미지 없음). 업타임 보장이 없고 연결이 1개(ha-connections:1)입니다.
- 보안: 사용자가 열기 전까지 닫힘 · 4자리 1회용 코드(3번 틀리면 폐기) · 토큰은 메모리에만 · 어시스턴트는 도구 승인·채널 열기를 할 수 없음 · 백그라운드 프로그램은 이 컴퓨터의 요청만 받고 웹페이지의 요청은 거절. Claude Code 에서는 채널이 시작한 턴의 흔한 게시 명령(`git push`, PR·릴리스·저장소 생성, GitHub API 쓰기, 패키지 게시)을 훅이 막고, 이슈·댓글 게시는 사용자에게 확인합니다. 흔한 명령을 막는 보조 수단이며([범위](docs/setup/claude-code.md)) 최종 방어는 Claude Code 의 권한 승인입니다.

## 문서

| 문서 | 내용 |
|---|---|
| [INSTALL.md](INSTALL.md) | 설치·첫 실행·확인 방법(사람과 LLM 모두 읽을 수 있게) |
| [docs/setup/claude-code.md](docs/setup/claude-code.md) | Claude Code 플러그인 설치와 사용 |
| [docs/setup/codex-cli.md](docs/setup/codex-cli.md) | Codex CLI 등록과 사용 / app-server 브리지 |
| [docs/setup/pi-agent.md](docs/setup/pi-agent.md) | Pi 확장 설치와 사용 / 다른 방법 |
| [PROTOCOL.md](PROTOCOL.md) | 어시스턴트가 `/guide`에서 읽는 안내 문서 |
| [docs/sources.md](docs/sources.md) | 플랫폼별로 확인한 문서(Context7·공식 문서·GitHub API)과 미확인 항목 |

## 개발자용

| 경로 | 내용 |
|---|---|
| `packages/core` | 공통 코어: 채널 HTTP 프로토콜·페어링·속도제한(`channel.ts`), 로컬 서버(`http-server.ts`), Quick Tunnel·Named Tunnel 관리(`tunnel.ts`), cloudflared 자동 설치(`cloudflared.ts`) |
| `packages/daemon` | PC 당 하나인 백그라운드 프로그램: 제어 포트, MCP 도구 호출, 훅과 Pi 확장의 요청 처리 |
| `packages/adapters/claude-code` | Claude Code 플러그인(MCP 전달 스크립트 + 훅, 스킬) |
| `packages/adapters/codex-cli` | Codex CLI 어댑터(MCP 전달 스크립트 + `codex queue` 알림, app-server 브리지) |
| `packages/adapters/pi-agent` | Pi 확장, MCP 래퍼, `pi --mode rpc` 브리지 |
| `scripts/build-dist.ts` | 허용목록 배포 번들 생성 + 비밀정보 스캐너(공개 dist 저장소용) |

테스트(Node ≥ 22.18, 의존성 설치는 루트에서 `npm install`): `npm test`

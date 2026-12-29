# ai-talk — 내 채팅방에 비서 연결하기

내 컴퓨터의 **Claude Code · Codex · Pi** 채팅방에 다른 AI 비서(피클, ChatGPT, Claude 등)를 연결합니다.
연결하면 비서가 채팅방에 일을 시키고 결과를 받아 갑니다. 가입이나 유료 계정이 필요 없습니다.

[English](README.md)

## 처음 한 번

Claude Code, Codex, Pi 채팅창에 아래 문장을 그대로 붙여 넣으세요.

```
비서 연결해 줘. 연결 기능(ai-talk)이 없으면 https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist 의 INSTALL.md 를 읽고 먼저 설치해 줘. 막히는 작업은 나에게 허용을 요청해 줘.
```

- **Codex 는 먼저** 채팅창에 `/permissions` 를 입력하고 **1. Ask for approval** 을 고르세요. 그래야 설치할 때 막히지 않고 나에게 물어봅니다.
- 실행해도 되는지 물으면 내용을 보고 허용하세요. 직접 입력할 명령어는 AI 가 마지막에 알려 주는 한 가지뿐입니다.

## 쓸 때마다

| 채팅창에 이렇게 말하세요 | 이렇게 됩니다 |
|---|---|
| **비서 연결해 줘** | 비서에게 보낼 글이 나옵니다. 복사해서 비서에게 붙여 넣으면 연결됩니다 |
| **연결됐어?** | 지금 비서가 연결돼 있는지 알려 줍니다 |
| **비서 연결 끊어 줘** | 연결을 끊습니다. 채팅방을 닫아도 끊깁니다 |

- **여러 채팅방**에서 동시에 연결할 수 있습니다. 채팅방마다 따로 "비서 연결해 줘"라고 말하세요.
- 채팅방이 여러 개면 **이름을 붙여 두세요.** 비서도 같은 이름을 봅니다. Claude Code 와 Codex 는 `/rename 원하는 이름`, Pi 는 `/name 원하는 이름`.
- 파일 수정 같은 일의 허용은 비서가 아니라 **내가 이 컴퓨터의 채팅방에서** 합니다.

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
4. `scripts/set-named-tunnel.ps1` (Windows, 또는 PowerShell 에서 `[Environment]::SetEnvironmentVariable(...)`) 또는 `scripts/set-named-tunnel.sh` (macOS/Linux) 맨 위 두 빈 값에 `AI_TALK_TUNNEL_TOKEN`(2단계 토큰)과 `AI_TALK_PUBLIC_URL`(`https://talk-me.yourdomain.com`, 끝 `/` 없이)을 채우고 실행합니다. 값을 채운 사본은 커밋하지 마세요.
5. Claude Code / Codex / Pi 채팅 세션을 새로 켜고 **"비서 연결해 줘"** 라고 말합니다.

- `AI_TALK_PORT` 를 직접 설정하지 않으면 Named Tunnel 을 쓸 때 `127.0.0.1:43100` 에 붙습니다. 바꾸면 Cloudflare Public Hostname 포트도 맞추세요.
- `AI_TALK_TUNNEL_TOKEN` 과 `AI_TALK_PUBLIC_URL` 이 둘 다 있을 때만 Named Tunnel 을 씁니다(둘 다 없으면 Quick Tunnel).
- 여러 친구·사용자가 각자 자기 도메인으로 터널과 1단계 서브도메인을 따로 만들면 **Cloudflare 계정을 공유하지 않고** 각자 쓸 수 있습니다.

---

아래는 개발자용입니다. 설치 경로·환경 변수·수동 설치·제거는 [INSTALL.md](INSTALL.md).

```
[비서] ──https://<무작위>.trycloudflare.com + 1회용 코드──▶ [ai-talk] ──▶ [Claude Code | Codex CLI | Pi Agent]
```

## Quick Tunnel 참고

- 계정 없는 `trycloudflare.com` 주소라 **채널을 열 때마다 주소가 바뀌고, 열려 있는 동안만** 유효합니다.
- 긴 대기는 SSE가 아니라 HTTP 롱폴링(`/events?wait=25`)이고, cloudflared는 청크/무 Content-Length 응답을 버퍼링 없이 흘려보냅니다(확인된 소스: `connection.go` shouldFlush).
- 텍스트만 오갑니다(파일·이미지 없음). 업타임 보장이 없고 연결이 1개(ha-connections:1)입니다.
- 보안: 사용자가 열기 전까지 닫힘 · 4자리 1회용 코드(3번 틀리면 폐기) · 토큰은 메모리에만 · 어시스턴트는 도구 승인·채널 열기를 할 수 없음. Claude Code 에서는 채널이 시작한 턴의 흔한 게시 명령(`git push`, PR·릴리스·저장소 생성, GitHub API 쓰기, 패키지 게시)을 훅이 막고, 이슈·댓글 게시는 사용자에게 확인합니다. 흔한 명령을 막는 보조 수단이며([범위](docs/setup/claude-code.md)) 최종 방어는 Claude Code 의 권한 승인입니다.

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
| `packages/adapters/claude-code` | Claude Code 플러그인(stdio MCP + 훅, 스킬) |
| `packages/adapters/codex-cli` | Codex CLI 어댑터(MCP + `codex queue` 알림, app-server 브리지) |
| `packages/adapters/pi-agent` | Pi 확장, MCP 래퍼, `pi --mode rpc` 브리지 |
| `scripts/build-dist.ts` | 허용목록 배포 번들 생성 + 비밀정보 스캐너(공개 dist 저장소용) |

테스트(Node ≥ 22.18, 의존성 설치는 루트에서 `npm install`): `npm test`

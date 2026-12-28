# ai-talk-to-assistant-mcp

원격 AI 어시스턴트(피클·ChatGPT·Claude 등)가 내 컴퓨터의 CLI 코딩 에이전트 세션 — **Claude Code · Codex CLI · Pi Agent** — 에
지시를 보내고 답을 받게 해 주는 채널입니다. Tailscale 계정이 필요 없고, **Cloudflare Quick Tunnel**을 쓰며
`cloudflared`는 처음 쓸 때 자동으로 내려받습니다(SHA-256 검증).

[English](README.md)

```
[어시스턴트] ──https://<무작위>.trycloudflare.com + 1회용 코드──▶ [ai-talk] ──▶ [Claude Code | Codex CLI | Pi Agent]
```

## 고정 설치 경로 (관리자 권한 불필요)

| OS | 기본 경로 | `bin/` 안의 cloudflared |
|---|---|---|
| macOS / Linux | `~/.ai-talk-to-assistant-mcp/` | `bin/cloudflared` |
| Windows | `%LOCALAPPDATA%\ai-talk-to-assistant-mcp\` | `bin\cloudflared.exe` |

`AI_TALK_HOME` 환경 변수로 기준 폴더를 바꿀 수 있습니다. 설치하면 `app/`(실행 번들)와 `bin/cloudflared(.exe)`가 생깁니다.
`cloudflared` 탐색 순서: `CLOUDFLARED_PATH` → `PATH` → `bin/` 캐시 → GitHub Releases 자동 다운로드(SHA-256 검증 후 `0755`).
`bin/`에는 `AI_TALK_HOME` 기준 `<home>/bin`이 쓰입니다.

## 한 번만 설치

- **macOS / Linux**
  ```sh
  curl -fsSL https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.sh | bash
  ```
- **Windows (PowerShell)**
  ```powershell
  irm https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.ps1 | iex
  ```

공개 배포 저장소는 https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist 이고, 여기에는 실행에 필요한 번들만
`scripts/build-dist.ts` 허용목록으로 골라 올라갑니다(소스 저장소는 비공개). 오프라인/수동 설치, 확인 방법은 [INSTALL.md](INSTALL.md).

## LLM에게 붙여넣는 설치·설정 프롬프트 (한 번에)

터미널을 직접 열지 않아도 됩니다. 사용 중인 **Claude Code · Codex CLI · Pi Agent** 채팅창에 아래 문장을 그대로 붙여넣으세요. (권한 허용 창이 뜨면 확인만 눌러 주시면 됩니다.)

```
https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist 의 INSTALL.md 를 먼저 읽고,
현재 OS에 맞춰 ai-talk를 설치(이미 있으면 유지)해 줘.
그다음 지금 이 세션의 에이전트(Claude Code / Codex CLI / Pi Agent)에 맞는
docs/setup/<claude-code|codex-cli|pi-agent>.md 를 읽고 설정과 동작 확인까지 마쳐 줘.
끝나면 내가 채널을 열 때 쓸 명령 한 줄만 알려 줘.
```

에이전트별 자세한 설정 문서: [Claude Code](docs/setup/claude-code.md) · [Codex CLI](docs/setup/codex-cli.md) · [Pi Agent](docs/setup/pi-agent.md)

## 매번 쓰는 순서

1. 코딩 에이전트 세션에서 채널을 엽니다 — Claude Code는 `/ai-talk:on` (Codex/Pi는 설정 문서의 도구 호출 안내).
   Claude Code 는 아래처럼 시작한 대화형 세션(`-p` 아님)에서만 메시지를 받습니다.
   ```sh
   claude --dangerously-load-development-channels plugin:ai-talk@ai-talk-local
   ```
2. 나온 안내문(주소 + 4자리 코드, 2분·1회용)을 어시스턴트에게 붙여넣습니다.
3. 작업이 끝나면 `/ai-talk:off` 로 닫습니다(어시스턴트에게 연결 해제를 시켜도 됩니다).

## Quick Tunnel 참고

- 계정 없는 `trycloudflare.com` 주소라 **채널을 열 때마다 주소가 바뀌고, 열려 있는 동안만** 유효합니다.
- 긴 대기는 SSE가 아니라 HTTP 롱폴링(`/events?wait=25`)이고, cloudflared는 청크/무 Content-Length 응답을 버퍼링 없이 흘려보냅니다(확인된 소스: `connection.go` shouldFlush).
- 텍스트만 오갑니다(파일·이미지 없음). 업타임 보장이 없고 연결이 1개(ha-connections:1)입니다.
- 보안: 사용자가 열기 전까지 닫힘 · 4자리 1회용 코드(3번 틀리면 폐기) · 토큰은 메모리에만 · 어시스턴트는 도구 승인·채널 열기를 할 수 없음. Claude Code 에서는 채널이 시작한 턴의 흔한 게시 명령(`git push`, PR·릴리스·저장소 생성, GitHub API 쓰기, 패키지 게시)을 훅이 막고, 이슈·댓글 게시는 사용자에게 확인합니다. 흔한 명령을 막는 보조 수단이며([범위](docs/setup/claude-code.md)) 최종 방어는 Claude Code 의 권한 승인입니다.

## 문서

| 문서 | 내용 |
|---|---|
| [INSTALL.md](INSTALL.md) | 설치·첫 실행·확인 방법(사람과 LLM 모두 읽을 수 있게) |
| [docs/setup/claude-code.md](docs/setup/claude-code.md) | Claude Code 플러그인 설치와 사용 (`/ai-talk:on`) |
| [docs/setup/codex-cli.md](docs/setup/codex-cli.md) | Codex CLI `config.toml` MCP 설정 / app-server 브리지 초안 |
| [docs/setup/pi-agent.md](docs/setup/pi-agent.md) | Pi Agent `mcp.json` 설정 / RPC 브리지 초안 |
| [PROTOCOL.md](PROTOCOL.md) | 어시스턴트가 `/guide`에서 읽는 안내 문서 |
| [docs/sources.md](docs/sources.md) | 플랫폼별로 확인한 문서(Context7·공식 문서·GitHub API)과 미확인 항목 |

## 개발자용

| 경로 | 내용 |
|---|---|
| `packages/core` | 공통 코어: 채널 HTTP 프로토콜·페어링·속도제한(`channel.ts`), 로컬 서버(`http-server.ts`), Quick Tunnel 관리(`tunnel.ts`), cloudflared 자동 설치(`cloudflared.ts`) |
| `packages/adapters/claude-code` | Claude Code 플러그인(stdio MCP + `claude/channel`, 훅, 스킬, 세션 힌트) |
| `packages/adapters/codex-cli` | Codex CLI 어댑터 초안(MCP 폴링 래퍼 + app-server 브리지) |
| `packages/adapters/pi-agent` | Pi Agent 어댑터 초안(MCP 래퍼 + `pi --mode rpc` 브리지) |
| `scripts/build-dist.ts` | 허용목록 배포 번들 생성 + 비밀정보 스캐너(공개 dist 저장소용) |

테스트(Node ≥ 22.18, 의존성 설치는 루트에서 `npm install`): `npm test`

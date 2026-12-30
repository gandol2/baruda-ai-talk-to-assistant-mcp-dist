# Setup — Codex CLI

> **상태**: 0.5.1 까지는 Windows 11 + Codex CLI 0.180.0 의 평소 대화 화면에서 등록, 채널 열기 승인, 메시지 자동 수신, 답장을 local 모드로 확인했다. 백그라운드 프로그램 하나를 함께 쓰는 지금 구조의 실제 화면 확인은 따로 적지 않았다.
> macOS/Linux 와 Quick Tunnel 모드는 확인하지 못했다.

`<앱>` = `~/.ai-talk-to-assistant-mcp/app` (Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp\app`)

## 1. 등록 (한 번만)

채팅으로 설치할 때 Codex 가 "네트워크 제한"이나 "권한 요청 자동 거절"이라고 하면 `/permissions` → **1. Ask for approval** 을 고르고 다시 부탁한다(0.180.0 에서 확인).

```powershell
# Windows
bun "$env:LOCALAPPDATA\ai-talk-to-assistant-mcp\app\packages\adapters\register.ts" codex
```
```bash
# macOS / Linux
bun ~/.ai-talk-to-assistant-mcp/app/packages/adapters/register.ts codex
```

끝나면 **Codex 를 종료하고 다시 켠다.** 이 명령이 하는 일은 두 가지다.

1. `codex-cli/src/setup.ts` 로 `~/.codex/config.toml` 에 ai-talk 항목만 넣거나 바꾸고, 이전 파일은 `config.toml.bak-ai-talk` 로 남긴다. Codex 가 새 파일을 읽지 못하면 되돌린다. 0.5.1 이하의 항목(`command = "bun"`)도 새 항목으로 바뀐다. 이것만 빼려면 `setup.ts --remove`.
2. 백그라운드 프로그램을 새 버전으로 맞춘다. 그 뒤에는 비서 연결을 처음 부탁할 때 저절로 켜지고(재부팅 뒤에도 같다), 연결 없이 30분이 지나면 꺼진다.

## 2. 사용

평소처럼 프로젝트 폴더에서 `codex` 를 켜고 입력한다:

```
비서 연결해 줘
```

1. 채널 열기 확인 창이 뜨면 **Allow** 를 고른다.
2. 화면에 나온 상자 안의 글을 비서에게 붙여 넣는다.
3. 어시스턴트가 메시지를 보내면 Codex 가 **스스로** 읽고 처리해 답을 보낸다. 끝낼 때는 `비서 연결 끊어 줘`.

이 PC 에서만 시험하려면 `비서를 이 컴퓨터 안에서만 연결해 줘`.

### 알아 둘 것

- 메시지가 오면 `[ai-talk] 비서가 메시지를 보냈습니다…` 라는 알림이 입력된 것처럼 보이고 새 턴이 시작된다(`codex queue` 사용). 알림에는 원격 글이 들어가지 않고, 내용은 `next_message` 도구로 읽는다.
- Codex 가 일하는 중이면 그 턴이 끝난 뒤 처리한다. Esc 로 턴을 중단한 직후에는 자동으로 시작하지 않을 수 있다. 그때는 `비서 메시지 확인해 줘` 라고 입력한다.
- `codex queue` 가 없는 예전 버전에서는 자동 수신이 안 되며, 채널을 열 때 그렇게 안내한다. `codex update` 로 올린다.
- 채널을 닫거나 새로 연결하면 읽지 않은 메시지는 버려진다.
- Codex 화면을 닫으면 연결도 닫힌다. Codex 0.180 은 화면을 닫은 뒤에도 대화를 1분쯤 뒤에서 유지하므로, ai-talk 이 화면 프로세스를 확인해 먼저 닫는다. 오래된 대화를 이어 연(`codex resume`) 화면이 여러 개 떠 있으면 어느 화면인지 구분하지 못해, 그 화면들이 모두 닫히거나 Codex 가 대화를 내릴 때 닫힌다.
- 파일 수정·명령 실행의 승인은 평소 Codex 설정을 그대로 따르고, 사용자가 이 화면에서 직접 한다. 미리 허용한 실행 규칙이나 MCP 도구는 원격 지시에서도 묻지 않고 실행된다.

### 세션 이름·id

- 프로젝트: Codex 의 작업 폴더 이름(`codex exec -C <폴더>` 포함).
- id: Codex 스레드 id 의 **마지막** 8자리(앞자리는 시각이라 비슷한 시각의 세션끼리 겹친다).
- 이름: `$CODEX_HOME/session_index.jsonl` 의 스레드 이름. 없으면 프로젝트 이름이 보인다. Codex 내부 파일이라 버전에 따라 달라질 수 있다.

## 3. 직접 등록할 때

`setup.ts` 가 넣는 내용이다. `<앱>` 은 실제 경로로 바꾼다. macOS/Linux 의 `command` 는 `/bin/sh` 다.

```toml
# ai-talk — remote assistant channel (append to ~/.codex/config.toml)
[mcp_servers.ai-talk]
command = "C:/Program Files/Git/usr/bin/sh.exe"
args = ["<앱>/packages/adapters/mcp.sh", "codex"]
env_vars = ["AI_TALK_LANG", "AI_TALK_LOCAL", "AI_TALK_PORT", "AI_TALK_MAX_WAIT", "AI_TALK_IDLE_MINUTES", "AI_TALK_TUNNEL_TOKEN", "AI_TALK_PUBLIC_URL", "AI_TALK_CODEX_BINARY", "AI_TALK_UPDATE_CHECK", "AI_TALK_AUTO_UPDATE", "AI_TALK_CLOUDFLARED_BINARY", "AI_TALK_CLOUDFLARED_AUTO_INSTALL", "AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED", "CLOUDFLARED_PATH"]
startup_timeout_sec = 30
tool_timeout_sec = 180

# channel_on asks you every time; the other ai-talk tools run without asking.
[mcp_servers.ai-talk.tools.channel_on]
approval_mode = "prompt"
[mcp_servers.ai-talk.tools.channel_status]
approval_mode = "approve"
[mcp_servers.ai-talk.tools.next_message]
approval_mode = "approve"
[mcp_servers.ai-talk.tools.reply]
approval_mode = "approve"
[mcp_servers.ai-talk.tools.channel_off]
approval_mode = "approve"
```

- `env_vars` 는 이름만 적는 목록이라 토큰 같은 값은 `config.toml` 에 들어가지 않는다. Codex 가 프로그램을 켤 때 이 환경 변수들을 넘겨 준다.
- `CODEX_HOME` 을 기본 폴더가 아닌 곳으로 쓰면 `setup.ts` 가 `env` 에 `AI_TALK_CODEX_HOME`(퍼센트 인코딩한 경로)을 함께 넣는다. `AI_TALK_HOME`·`AI_TALK_CONTROL_PORT` 도 설정돼 있을 때만 넣는다.
- Windows 에 Git Bash 가 없으면 `command` 는 Bun, `args` 는 `--smol <앱>/packages/adapters/mcp.ts codex` 다.
- `AI_TALK_*` 환경 변수는 백그라운드 프로그램이 시작할 때 읽는다. `AI_TALK_CONTROL_PORT` 를 바꾸면 등록을 다시 실행한다.
- `tool_timeout_sec`: 터널 주소가 응답할 때까지 기다린다.
- `channel_on` 만 매번 묻고 나머지 ai-talk 도구는 묻지 않는다.

`codex exec`(비대화형)는 확인 창을 띄울 수 없어 `channel_on` 이 `user cancelled MCP tool call` 로 끝난다.
**사용자가 직접** 그 실행에 한해 허용하려면 명령줄에 붙인다(설정 파일에는 넣지 않는다):

```
codex exec -c 'mcp_servers.ai-talk.tools.channel_on.approval_mode="approve"' "비서 연결해 줘"
```

- 계속 쓰려면 `codex exec` 가 아니라 대화형 세션에서 연다.
- Codex 를 승인 없음(`never`) + 전체 디스크 쓰기 권한으로 실행하면 Codex 가 `prompt` 설정도 자동 승인한다(0.147.0 소스 `codex-mcp/src/mcp/mod.rs`).
- `approvals_reviewer = "auto_review"` 를 쓰면 확인을 사용자가 아니라 자동 검토자가 할 수 있다.

## 문제 해결

| 증상 | 할 일 |
|---|---|
| ai-talk 도구가 없음, MCP 연결 오류 | 등록(1번)을 다시 실행하고 Codex 를 다시 켠다 |
| 43110·43100 포트가 사용 중 | [INSTALL.md 8번](../../INSTALL.md#8-문제-해결--troubleshooting) |

## 다른 방법 — 별도 브리지 화면

평소 화면 대신 전용 화면을 쓰는 방식이다. `config.toml` 을 고치지 않는다. 보통은 위의 방법이면 충분하다.
**사용자가 직접** 터미널(PowerShell, Windows Terminal 등)에서, Codex 가 일할 폴더에서 실행한다:

```
bun --no-env-file --config=<앱>/packages/adapters/codex-cli/bunfig.toml <앱>/packages/adapters/codex-cli/src/bridge-cli.ts
```

브리지는 백그라운드 프로그램을 쓰지 않고 자기 터널을 따로 연다. Named Tunnel 을 쓰면 43100 포트와 토큰이 겹치므로 다른 채팅방의 연결을 끊은 뒤 실행한다.

채널이 열리고 안내문(주소+코드)이 나온다. `code` 는 새 연결 코드, `status` 는 연결 상태, `q` 또는 Ctrl+C 는 채널·터널·app-server 를 모두 닫는다.
표준 입력이 터미널이 아니면 실행되지 않는다(Git Bash 의 mintty 포함될 수 있다).

| 옵션 | 뜻 |
|---|---|
| `--local` | 터널 없이 이 PC 전용(`AI_TALK_LOCAL=1` 과 같다) |
| `--seconds <n>` | 연결 코드 유효 시간 |
| `--cwd <폴더>` | Codex 가 일할 폴더(기본: 현재 폴더) |
| `--sandbox` | `workspace-write`(기본) 또는 `read-only` |
| `--approval` | `on-request`(기본) 또는 `untrusted`(안전한 읽기 명령 외에는 모두 묻는다) |
| `--approval-timeout <초>` | 답이 없으면 거절(기본 120) |
| `--model`, `--resume <thread id>` | 모델 지정, 기존 스레드 이어 쓰기 |

### 승인

- Codex 가 승인을 요청하면 원격 어시스턴트에게는 `approval_needed` 알림만 가고, **브리지 터미널에서 `y` 를 입력해야** 그 한 건이 허용된다.
  채널로 온 메시지는 내용이 무엇이든 승인되지 않는다. "계속 허용" 선택지는 없다.
- `y`/`yes` 가 아닌 입력, 시간 초과, 요청이 필요 없어진 경우는 거절이다.
- 명령과 변경 내용은 줄이지 않고 모두 보여 준다. 제어 문자(ESC 등)는 `\u{1b}` 같은 글자로 바꿔 보여 준다.
- 권한 추가 요청(`permissions`)을 허용하면 그 턴이 끝날 때까지 적용된다.
- 다른 MCP 서버의 승인·입력 요청은 모두 거절한다.

### 브리지가 app-server 에 주는 설정

- `codex mcp list` 에 ai-talk 가 있으면 `-c mcp_servers.<이름>.enabled=false` 로 **그것만** 끈다. 다른 MCP 서버는 그대로 뜬다.
- `approvals_reviewer = "user"`, 작업 폴더 쓰기 샌드박스의 네트워크 차단.
- 그 밖의 설정(실행 규칙 `rules`, hooks, MCP 도구의 `approve` 설정 등)은 사용자의 Codex 설정을 그대로 따른다.
  거기서 미리 허용한 것은 원격 지시에서도 묻지 않고 실행된다.

새 연결이나 채널 닫힘이 생기면 대기 중인 지시를 버리고, 진행 중인 턴을 중단하며, 그 턴의 답과 승인 알림은 보내지 않는다.
같은 Codex 스레드를 이어 쓰므로 이전 대화 내용은 스레드에 남는다.

## 확인한 문서 (2026-12-28, Context7 `/openai/codex` + github.com/openai/codex)

| 주제 | 근거 |
|---|---|
| `codex app-server` 전송 | stdio JSONL, JSON-RPC 2.0 이지만 `"jsonrpc"` 헤더는 생략 |
| 핸드셰이크 | `initialize { clientInfo, capabilities: { experimentalApi: true } }` → 응답 → 알림 `initialized` |
| 스레드 | `thread/start { cwd?, model?, approvalPolicy?, sandbox? }` → `result.thread.id`; `thread/resume { threadId, excludeTurns: true, cwd? }` |
| 턴 | `turn/start { threadId, input: [{ type: "text", text }] }` → `result.turn.id`; `turn/interrupt { threadId, turnId }` |
| 알림 | `turn/started`, `item/started`, `item/completed { threadId, turnId, item, completedAtMs }`, `item/agentMessage/delta`, `turn/completed { threadId, turn: { id, status: completed\|interrupted\|failed, error, items } }`, `thread/name/updated` |
| agentMessage 항목 | `{ type: "agentMessage", id, text, phase: "commentary" \| "partial_answer" \| "final_answer" \| null }` |
| `config.toml` | `command`, `args`, `env`, `env_vars`, `startup_timeout_sec`, `tool_timeout_sec`, `tools.<도구>.approval_mode`(`auto`\|`prompt`\|`writes`\|`approve`) |
| 비대화형 재개 | `codex exec resume [SESSION_ID] [PROMPT]` (`--last`, `--all`, `--json`, `--ephemeral`) — 참고용 |

## 실측 결과 (Windows 11, Codex CLI 0.147.0, Bun 1.3.13)

채팅방마다 서버를 띄우던 0.5.1 이하 구조에서 잰 것이다.

- MCP 서버의 작업 폴더 = Codex 의 작업 폴더. `CODEX_*` 환경 변수와 roots 는 오지 않는다. `initialize` 의 clientInfo 는 `codex-mcp-client`.
- 도구 호출의 `_meta` 에 `threadId` 와 `x-codex-turn-metadata` 가 온다. 스레드 이름은 오지 않는다.
- 위 스니펫을 `-c` 로 준 `codex exec` 에서: 의존성 없는 복사본의 첫 설치, `channel_status`, `channel_on` 취소(기본),
  허용 시 `AI_TALK_LOCAL=1` 의 `channel_on {}` 가 local 주소, `channel_off`. Windows 경로(`/` 구분)도 읽힌다.
- 브리지(local, Windows 가상 터미널): 메시지→답 왕복, 명령 승인 거절과 시간 초과(파일이 만들어지지 않음), 채널의 `y` 는 승인되지 않음,
  승인 질문 중 Ctrl+C 로 약 0.2초에 종료되고 `codex.exe` 와 그 자식 프로세스가 남지 않음.
- app-server: 위 `-c` 로 ai-talk 만 빠지고 다른 MCP 서버는 뜬다. 승인 정책·샌드박스·검토자 값이 지정대로 적용된다.
- 승인 **허용** 경로는 모의 app-server 시험으로만 확인했다(응답 형식은 `generate-json-schema` 기준).

## 확인하지 못한 것

- 대화형 TUI 의 승인 창.
- TUI 에서 이름 붙인 스레드의 이름이 실제 세션에서 표시되는지(파일 형식만 확인, 시험은 만든 파일로 함).
- macOS·Linux.
- 브리지의 `thread/resume`, `thread/name/updated` 실제 수신, 파일 변경 승인의 실제 화면.
- 브리지의 Quick Tunnel 모드, 콘솔 창을 닫았을 때와 브리지를 강제 종료했을 때의 자식 프로세스(`cloudflared` 포함) 정리.

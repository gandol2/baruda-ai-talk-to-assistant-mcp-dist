# Setup — Codex CLI

> **상태**: 방법 A(MCP 폴링)는 Windows 11 + Codex CLI 0.147.0 의 `codex exec` 로 local 모드에서 확인했다.
> 대화형 TUI 의 승인 창은 확인하지 못했다. 방법 B(app-server 브리지)는 실행 진입점이 아직 없다.

## 방법 A — MCP 폴링 래퍼 (기본, `config.toml`)

Codex CLI 의 stdio MCP 서버 설정에 ai-talk 를 추가한다. `<홈>` = `~/.ai-talk-to-assistant-mcp`(Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp`),
`<앱>` = `<홈>/app`.

`~/.codex/config.toml` (`$CODEX_HOME/config.toml`) 끝에 붙인다. 이전 `[mcp_servers.ai-talk]` 항목이 있으면 지우고 바꾼다.
경로의 `<you>` 는 실제 값으로 바꾼다. 스니펫은 `packages/adapters/codex-cli/src/config.ts` 의 `codexMcpConfigSnippet()` 이 만든다:

```toml
# ai-talk — remote assistant channel (append to ~/.codex/config.toml)
[mcp_servers.ai-talk]
command = "bun"
args = ["--no-env-file", "--config=C:/Users/<you>/AppData/Local/ai-talk-to-assistant-mcp/app/packages/adapters/codex-cli/bunfig.toml", "C:/Users/<you>/AppData/Local/ai-talk-to-assistant-mcp/app/packages/adapters/codex-cli/src/launch.ts"]
env_vars = ["AI_TALK_LOCAL", "AI_TALK_LANG", "AI_TALK_PORT", "AI_TALK_MAX_WAIT", "AI_TALK_HOME", "AI_TALK_PROJECT", "AI_TALK_SESSION_NAME", "AI_TALK_CLOUDFLARED_BINARY", "CLOUDFLARED_PATH", "CODEX_HOME"]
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

- **`cwd` 키나 `bun run --cwd` 를 쓰지 않는다.** Codex 는 MCP 서버를 세션의 작업 폴더에서 띄우고, 그 폴더 이름이 프로젝트 이름이 된다.
- `--no-env-file`, `--config=…/bunfig.toml`: 작업 폴더의 `.env`·`bunfig.toml`(preload 포함)이 ai-talk 안에서 읽히지 않게 한다.
- `launch.ts` 는 첫 실행 때 의존성을 설치한다(출력은 stderr).
- `env_vars`: Codex 는 정해진 몇 개의 환경 변수만 MCP 서버에 넘기므로, 여기 없으면 `AI_TALK_LOCAL=1` 같은 설정이 전달되지 않는다.
- `tool_timeout_sec = 180`: `channel_on` 은 공개 주소가 응답할 때까지 기다릴 수 있다.

### 도구 승인

| 도구 | 설정 |
|---|---|
| `channel_status`, `next_message`, `reply`, `channel_off` | `approve` — 묻지 않고 실행 |
| `channel_on` | `prompt` — 매번 사용자 확인(채널 열기는 사용자의 결정) |

`codex exec`(비대화형)는 확인 창을 띄울 수 없어 `channel_on` 이 `user cancelled MCP tool call` 로 끝난다.
**사용자가 직접** 그 실행에 한해 허용하려면 명령줄에 붙인다(설정 파일에는 넣지 않는다):

```
codex exec -c 'mcp_servers.ai-talk.tools.channel_on.approval_mode="approve"' "ai-talk 채널 열어 줘"
```

- `codex exec` 는 실행이 끝나면 MCP 서버도 끝나므로 채널도 닫힌다. 계속 쓰려면 대화형 세션에서 연다.
- Codex 를 승인 없음(`never`) + 전체 디스크 쓰기 권한으로 실행하면 Codex 가 `prompt` 설정도 자동 승인한다(0.147.0 소스 `codex-mcp/src/mcp/mod.rs`).
- `approvals_reviewer = "auto_review"` 를 쓰면 확인을 사용자가 아니라 자동 검토자가 할 수 있다.

사용 흐름(폴링 방식):
1. Codex 세션에서 사용자가 "ai-talk 채널 열어 줘" 라고 요청하면 모델이 `channel_on` 도구를 호출하고, 사용자가 확인 창에서 허용한다.
2. 나온 안내문(주소+4자리 코드)을 어시스턴트에게 붙여넣는다.
3. 어시스턴트의 지시는 `next_message {wait_seconds}` 도구가 당겨(pull) 오고, 답은 `reply` 도구로 보낸다.
   **푸시가 아니라서** 지시가 도착해도 Codex 가 스스로 깨어나지는 않는다(사용자가 "메시지 확인해 줘" 또는 도구 호출 흐름을 이어가야 함).
4. 채널을 닫거나 새로 연결하면 읽지 않은 메시지는 버려진다.

### 세션 이름·id

- 프로젝트: Codex 의 작업 폴더 이름(`codex exec -C <폴더>` 포함). `AI_TALK_PROJECT` 로 바꿀 수 있다.
- id: Codex 스레드 id 의 **마지막** 8자리(앞자리는 시각이라 비슷한 시각의 세션끼리 겹친다).
- 이름: `$CODEX_HOME/session_index.jsonl` 의 스레드 이름. 없으면 프로젝트 이름이 보인다. Codex 내부 파일이라 버전에 따라 달라질 수 있다.

## 방법 B — app-server 푸시 브리지 (초안 코드만 있음)

`packages/adapters/codex-cli/src/bridge.ts` 의 `CodexAppServerBridge` 가 `codex app-server` 자식 프로세스를 띄워 JSON-RPC 로 조종한다.
지시가 오면 `turn/start` 로 사용자 턴을 넣고, `item/agentMessage/delta`·`item/completed`·`turn/completed` 로 최종 답을 모아 `onReply` 로 넘긴다.
실행 진입점(`server.ts` 같은 CLI)은 아직 제공하지 않는다 — PC 에서 `codex app-server` 실측 후 연결할 예정.

## 확인한 문서 (2026-12-28, Context7 `/openai/codex` + github.com/openai/codex)

| 주제 | 근거 |
|---|---|
| `codex app-server` 전송 | stdio JSONL, JSON-RPC 2.0 이지만 `"jsonrpc"` 헤더는 생략 |
| 핸드셰이크 | `initialize { clientInfo, capabilities: { experimentalApi: true } }` → 응답 → 알림 `initialized` |
| 스레드 | `thread/start { cwd?, model?, approvalPolicy?, sandbox? }` → `result.thread.id`; `thread/resume { threadId, excludeTurns: true, cwd? }` |
| 턴 | `turn/start { threadId, input: [{ type: "text", text }] }` → `result.turn.id`; `turn/interrupt { threadId, turnId }` |
| 알림 | `turn/started`, `item/started`, `item/completed { threadId, turnId, item, completedAtMs }`, `item/agentMessage/delta`, `turn/completed { threadId, turn: { id, status: completed\|interrupted\|failed, error, items } }`, `thread/name/updated` |
| agentMessage 항목 | `{ type: "agentMessage", id, text, phase: "commentary" \| "partial_answer" \| "final_answer" \| null }` |
| `config.toml` | `command`, `args`, `env_vars`, `startup_timeout_sec`, `tool_timeout_sec`, `tools.<도구>.approval_mode`(`auto`\|`prompt`\|`writes`\|`approve`) |
| 비대화형 재개 | `codex exec resume [SESSION_ID] [PROMPT]` (`--last`, `--all`, `--json`, `--ephemeral`) — 참고용 |

## 실측 결과 (Windows 11, Codex CLI 0.147.0, Bun 1.3.13)

- MCP 서버의 작업 폴더 = Codex 의 작업 폴더. `CODEX_*` 환경 변수와 roots 는 오지 않는다. `initialize` 의 clientInfo 는 `codex-mcp-client`.
- 도구 호출의 `_meta` 에 `threadId` 와 `x-codex-turn-metadata` 가 온다. 스레드 이름은 오지 않는다.
- 위 스니펫을 `-c` 로 준 `codex exec` 에서: 의존성 없는 복사본의 첫 설치, `channel_status`, `channel_on` 취소(기본),
  허용 시 `AI_TALK_LOCAL=1` 의 `channel_on {}` 가 local 주소, `channel_off`. Windows 경로(`/` 구분)도 읽힌다.

## 확인하지 못한 것

- 대화형 TUI 의 승인 창.
- TUI 에서 이름 붙인 스레드의 이름이 실제 세션에서 표시되는지(파일 형식만 확인, 시험은 만든 파일로 함).
- macOS·Linux.
- `codex app-server` 브리지의 `thread/resume`, `thread/name/updated` 실제 수신.

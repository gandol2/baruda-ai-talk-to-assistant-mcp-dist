# Setup — Codex CLI (초안 / draft)

> **상태**: 초안입니다. 검증된 것은 ① 공통 코어(프로토콜·Quick Tunnel·cloudflared 자동 설치) ② Codex 가 문서로 정의한
> JSON-RPC/TOML 계약 ③ 이 계약을 흉내 낸 모의 `codex app-server`·MCP 테스트입니다.
> **실제 `codex` 바이너리로는 아직 시험하지 않았습니다**(PC 실측 필요). 아래 "확인한 문서 / PC 실측 항목" 참고.

## 방법 A — MCP 폴링 래퍼 (기본, `config.toml`)

Codex CLI 의 stdio MCP 서버 설정에 ai-talk 를 추가한다. `<홈>` = `~/.ai-talk-to-assistant-mcp`(Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp`),
`<앱>` = `<홈>/app`.

`~/.codex/config.toml` (`$CODEX_HOME/config.toml`) 끝에 붙인다 — 스니펫은 `packages/adapters/codex-cli/src/config.ts` 의 `codexMcpConfigSnippet()` 이 만든다:

```toml
# ai-talk — remote assistant channel (append to ~/.codex/config.toml)
[mcp_servers.ai-talk]
command = "bun"
args = ["run", "--cwd", "C:\\Users\\<you>\\AppData\\Local\\ai-talk-to-assistant-mcp\\app\\packages\\adapters\\codex-cli", "--shell=bun", "--silent", "start"]
startup_timeout_sec = 30
```

- 검증한 스키마(`codex-rs/config/src/mcp_types.rs`): `[mcp_servers.<name>]` 의 stdio 키는 `command`, `args`, `env`, `env_vars`, `cwd`, `enabled`, `required`, `enabled_tools`, `startup_timeout_sec`.
- `args` 는 Claude Code 플러그인 `.mcp.json` 과 같은 방식이다(`bun run --cwd <폴더> --shell=bun --silent start` → 첫 실행 때 의존성 설치, 출력은 stderr 로).

사용 흐름(폴링 방식):
1. Codex 세션에서 사용자가 "ai-talk 채널 열어 줘" 라고 요청하면 모델이 `channel_on` 도구를 호출한다.
2. 나온 안내문(주소+4자리 코드)을 어시스턴트에게 붙여넣는다.
3. 어시스턴트의 지시는 `next_message {wait_seconds}` 도구가 당겨(pull) 오고, 답은 `reply` 도구로 보낸다.
   **푸시가 아니라서** 지시가 도착해도 Codex 가 스스로 깨어나지는 않는다(사용자가 "메시지 확인해 줘" 또는 도구 호출 흐름을 이어가야 함).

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
| `config.toml` | `[mcp_servers.<name>]` stdio 키(위 목록) |
| 비대화형 재개 | `codex exec resume [SESSION_ID] [PROMPT]` (`--last`, `--all`, `--json`, `--ephemeral`) — 참고용 |

## PC 에서 실측할 것 (TBD)

- 실제 `codex` 버전에서 `initialize`/`thread/start`/`turn/start` 필드와 응답 모양이 도는지.
- `thread/name/updated` 알림의 실제 필드 이름(현재 브리지는 `threadName`/`name`/`newName` 을 방어적으로 읽는다).
- `codex app-server` 가 서버→클라이언트 요청(승인 등)을 보낼 때 우리의 `-32601` 응답이 터미널 승인 창 흐름을 방해하지 않는지.
- MCP 폴링 래퍼가 Codex 세션 안에서 `channel_on`/`next_message`/`reply` 도구로 보이는지, `bun run --cwd … start` 가 Codex 의 stdio 에서 깨끗하게 동작하는지.
- Windows 경로의 TOML 이스케이프(`\\`)가 실제로 읽히는지.

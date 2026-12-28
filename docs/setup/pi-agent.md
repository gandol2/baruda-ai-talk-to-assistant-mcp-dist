# Setup — Pi Agent (초안 / draft)

> **상태**: 초안입니다. 공통 코어(프로토콜·Quick Tunnel·cloudflared 자동 설치)와 Pi 문서로 확인한 RPC/MCP 계약,
> 그리고 모의 `pi --mode rpc`·MCP 테스트까지만 검증했습니다. **실제 `pi` 바이너리로는 아직 시험하지 않았습니다**(PC 실측 필요).

`<홈>` = `~/.ai-talk-to-assistant-mcp`(Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp`), `<앱>` = `<홈>/app`.

## 방법 A — MCP 래퍼 (`mcp.json`)

Pi 내장 MCP 지원은 `mcp.json` 의 `mcpServers` 모양을 쓴다 — 에이전트 폴더 `~/.pi/agent/mcp.json`, 프로젝트만 `.pi/mcp.json`(`--local`).
`packages/adapters/pi-agent/src/config.ts` 의 `piMcpConfigSnippet()` 이 만드는 값:

```json
{
  "mcpServers": {
    "ai-talk": {
      "command": "bun",
      "args": ["run", "--cwd", "/home/<you>/.ai-talk-to-assistant-mcp/app/packages/adapters/pi-agent", "--shell=bun", "--silent", "start"]
    }
  }
}
```

CLI 로도 추가할 수 있다(문서 확인): `pi mcp add ai-talk -- bun run --cwd <어댑터 폴더> --shell=bun --silent start`
(`--local` 이면 `.pi/mcp.json`). 도구: `channel_on`, `channel_off`, `channel_status`, `next_message`, `reply`(폴링 방식 — 푸시 아님).

## 방법 B — RPC 브리지 (초안 코드)

`packages/adapters/pi-agent/src/rpc-bridge.ts` 의 `PiRpcBridge` 가 장기 실행 `pi --mode rpc` 자식 프로세스를 조종한다:
`{"id", "type": "prompt", "message"}` 로 지시를 넣고, `message_update`(text_delta) · `message_end` · **`agent_settled`** 를 보고
최종 답을 모아 `onReply` 로 넘긴다. 시작 시 `get_state` 로 `sessionId`/`sessionName` 을 읽는다.
실행 진입점은 아직 없다 — PC 에서 `pi --mode rpc` 실측 후 연결할 예정.

## 확인한 문서 (2026-12-28, Context7 `/earendil-works/pi` + docs.earendil.com/pi)

| 주제 | 근거 |
|---|---|
| 시작 | `pi --mode rpc` (stdout 은 JSONL 프로토콜 전용, 진단은 stderr, LF 구분) |
| 명령 | `{ id?, type: "prompt", message, streamingBehavior? }`, `{ type: "get_state" }`, `{ type: "set_session_name", name }` |
| 응답 | `{ id, type: "response", command, success, data }`; prompt 성공 시 `data.disposition: "started" \| "queued" \| "handled"` |
| 상태 | `get_state.data`: `sessionId`, `sessionName?`, `sessionFile`, `isStreaming`, … |
| 이벤트 | `message_update.assistantMessageEvent` (`text_delta {contentIndex, delta}`, `text_end {content}`, …), `message_end {message}`, `agent_end`, **`agent_settled`**(완료 판단 기준) |
| 종료 | stdin 닫기 = 정상 종료 요청, SIGTERM/SIGHUP 도 정상 종료 |
| MCP | `mcp.json` `mcpServers` 의 stdio 모양 `{command, args, env, cwd}`, `pi mcp add <server> [--local] -- <cmd> [args]` |

## PC 에서 실측할 것 (TBD)

- 실제 `pi` 버전에서 `prompt` 응답의 `disposition` 과 `agent_settled` 이벤트가 이 순서/모양으로 오는지, 진행 중(streaming)일 때 `streamingBehavior` 가 필요한지.
- `extension_ui_request`(확장 대화상자)가 뜰 때 무시해도 세션이 멈추지 않는지.
- `pi mcp add` 로 추가한 래퍼에 Pi 모델이 `next_message` 를 실제로 호출하는지, `bun run --cwd … start` 가 Pi 의 MCP stdio 에서 동작하는지.
- `get_state` 의 `sessionName` 변경(사용자가 `/name` 등으로 바꾼 경우)을 채널이 따라가는지.

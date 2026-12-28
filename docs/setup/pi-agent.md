# Setup — Pi Agent (초안 / draft)

> **상태**: 방법 A(MCP 래퍼)는 Windows 11 · **Pi 1.12.0** · Bun 1.3.13 에서 local 모드로 실측했습니다(2026-12-28, 모델은 로컬 모의 서버,
> 빈 `PI_CODING_AGENT_DIR` 라 권한 확장 없음). 방법 B(RPC 브리지)는 초안이며 아래 "PC 에서 실측할 것"이 남아 있습니다.

`<홈>` = `~/.ai-talk-to-assistant-mcp`(Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp`), `<앱>` = `<홈>/app`.

## 방법 A — MCP 래퍼 (`mcp.json`)

Pi 내장 MCP 지원은 `mcp.json` 의 `mcpServers` 모양을 쓴다 — 에이전트 폴더 `~/.pi/agent/mcp.json`, 프로젝트만 `.pi/mcp.json`(`--local`, 프로젝트를 신뢰해야 읽힘).
`packages/adapters/pi-agent/src/config.ts` 의 `piMcpConfigSnippet()` 이 만드는 값:

macOS / Linux:

```json
{
  "mcpServers": {
    "ai-talk": {
      "command": "bun",
      "args": ["run", "--cwd", "/home/<you>/.ai-talk-to-assistant-mcp/app/packages/adapters/pi-agent", "--shell=bun", "--silent", "start"],
      "timeout": 180
    }
  }
}
```

Windows(JSON 안에서는 `\\` 또는 `/` 를 쓴다. `%LOCALAPPDATA%` 는 펼쳐지지 않으므로 실제 경로를 적는다):

```json
{
  "mcpServers": {
    "ai-talk": {
      "command": "bun",
      "args": ["run", "--cwd", "C:/Users/<you>/AppData/Local/ai-talk-to-assistant-mcp/app/packages/adapters/pi-agent", "--shell=bun", "--silent", "start"],
      "timeout": 180
    }
  }
}
```

CLI 로도 추가할 수 있다: `pi mcp add ai-talk -- bun run --cwd <어댑터 폴더> --shell=bun --silent start`
(`--local` 이면 `.pi/mcp.json`). 확인은 `pi mcp list`. 도구: `channel_on`, `channel_off`, `channel_status`, `next_message`, `reply`(폴링 방식 — 푸시 아님).

**`timeout`(초)**: Pi 의 MCP 요청 제한 시간은 기본 60초인데 `channel_on` 은 공개 주소가 응답할 때까지 최대 120초 걸릴 수 있다.
`pi mcp add` 에는 이 옵션이 없으므로 추가한 뒤 `mcp.json` 에 `"timeout": 180` 을 넣는다. 빠뜨려도 서버가 여는 동안 progress 알림을 보내며,
Pi 1.12.0 은 progress 를 받으면 제한 시간을 다시 센다(실측).

### 세션 이름·프로젝트·id

| 값 | 출처 |
|---|---|
| 프로젝트 | `AI_TALK_PROJECT`, 없으면 MCP `roots/list` 의 Pi 세션 작업 폴더 이름(`--cwd` 와 무관). 소문자, 공백·기호는 `-`, 한글은 유지 |
| id | `AI_TALK_SESSION_ID` 의 **끝** 8자리, 없으면 **난수**. Pi 는 MCP 서버에 세션 id 를 주지 않는다(실제 Pi 세션 id 와 다르다) |
| 이름 | `AI_TALK_SESSION_NAME`, 없으면 프로젝트 이름. Pi 의 `/name` 값은 MCP 서버에 오지 않는다 |

실측한 Pi → MCP 서버 전달 내용:

- 작업 폴더: 세션 폴더(`cwd` 설정이나 `bun run --cwd` 로 바뀜).
- 환경 변수: Pi 프로세스의 것을 물려받는다(`PI_CODING_AGENT` 등). `PI_SESSION_ID` 는 Pi 가 셸 도구에만 넣으므로 어댑터는 읽지 않는다(Pi 안에서 띄운 Pi 라면 바깥 세션 값이 된다).
- `initialize`: `clientInfo {name: "pi", version: "1.12.0"}`, `capabilities {roots: {}}`.
- `tools/call` 의 `_meta`: `progressToken` 뿐.

### 알아 둘 것

- 기본 노출 방식이 `codemode` 라 모델은 `tools.mcp__ai_talk__channel_on({})` 처럼 호출한다. 권한 확장이 있으면 `codemode` 와 도구 호출에 각각 승인이 뜰 수 있고,
  `pi -p` 처럼 승인 화면이 없으면 거부된다(이번 실측에는 권한 확장이 없었다). 직접 노출은 서버 항목에 `"exposure": "direct"`.
- `AI_TALK_LOCAL=1`(Pi 를 띄운 환경 또는 `env`)이면 `channel_on {}` 도 터널을 열지 않는다.
- 채널이 닫히거나 새 어시스턴트가 연결되면 읽지 않은 메시지는 버린다. 연결이 없으면 `next_message` 는 이유를 알려 주고 메시지를 돌려주지 않는다.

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
| MCP | `mcp.json` `mcpServers` 의 stdio 모양 `{command, args, env, cwd, timeout}`, `pi mcp add <server> [--local] -- <cmd> [args]` |

## PC 에서 실측할 것 (TBD)

- 실제 `pi` 버전에서 `prompt` 응답의 `disposition` 과 `agent_settled` 이벤트가 이 순서/모양으로 오는지, 진행 중(streaming)일 때 `streamingBehavior` 가 필요한지.
- `extension_ui_request`(확장 대화상자)가 뜰 때 무시해도 세션이 멈추지 않는지.
- (방법 A) 실제 LLM 모델이 `next_message` 를 스스로 알맞게 호출하는지, 권한 확장이 있는 대화형 TUI 의 승인 흐름, Quick Tunnel 모드.
- `get_state` 의 `sessionName` 변경(사용자가 `/name` 등으로 바꾼 경우)을 채널이 따라가는지.

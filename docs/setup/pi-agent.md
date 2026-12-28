# Setup — Pi Agent

> **상태**: 방법 A(MCP 래퍼)와 방법 B(RPC 브리지)를 Windows 11 · **Pi 1.12.0** · Bun 1.3.13 에서 local 모드로 실측했습니다(2026-12-28).
> 확인하지 못한 것은 각 방법의 설명과 맨 아래에 적었습니다.
>
> **주의**: Pi 는 권한 확장이 없으면 셸 명령과 파일 수정을 **묻지 않고** 실행합니다. 연결된 어시스턴트의 지시도 마찬가지입니다.
> 믿을 수 있는 어시스턴트만 연결하고, 승인을 받고 싶으면 권한 확장을 먼저 설치하세요.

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

## 방법 B — RPC 브리지 (터미널에서 직접 실행)

`bridge-cli.ts` 가 `pi --mode rpc` 를 띄우고 채널을 연 뒤 연결 안내문을 보여 준다. 어시스턴트 메시지는 Pi 프롬프트가 되고, 최종 답은 자동으로 답장된다. **작업할 프로젝트 폴더에서** 실행한다(Bun 필요).

```bash
bun <앱>/packages/adapters/pi-agent/src/bridge-cli.ts
```

```powershell
# Windows
bun "$env:LOCALAPPDATA\ai-talk-to-assistant-mcp\app\packages\adapters\pi-agent\src\bridge-cli.ts"
```

| 옵션 | 뜻 |
|---|---|
| `--local` | 터널 없이 이 PC 안에서만 |
| `--seconds N` | 연결 코드 유효 시간(15–600초, 기본 120) |
| `--approval-seconds N` | 승인 요청에 답을 기다리는 시간(기본 300초) |
| `--cwd <폴더>` | Pi 작업 폴더. `bun run --cwd <어댑터 폴더> bridge` 로 띄우면 반드시 지정 |
| `-- <Pi 인자>` | 뒤의 인자는 `pi` 에 그대로 전달(예: `--seconds 120 -- --no-session`). Bun 이 파일 이름 바로 뒤의 `--` 를 없애므로 `--` 앞에 브리지 옵션을 하나 이상 적는다 |

- **끝내기**: Ctrl+C. 채널, 터널, Pi 프로세스 트리를 정리한다. 어시스턴트가 채널을 닫아도 브리지가 끝난다. 코드가 만료되면 끄고 다시 실행한다.
- **승인 요청**: Pi 확장의 `select`/`confirm`/`input`/`editor` 대화상자는 브리지 터미널에 뜨고, 사용자가 직접 답한다(`editor` 는 한 줄만). 어시스턴트에게는 `approval_needed` 알림만 가며, 어시스턴트 메시지는 답이 될 수 없다. 터미널 입력이 없거나 시간이 지나면 취소로 응답하고 그 이유를 답장에 붙인다.
- 어시스턴트 메시지가 `/` 로 시작하면 Pi 확장 명령으로 실행되지 않도록 `(remote message) ` 를 앞에 붙인다.
- 새 연결이나 채널 닫기 때, 이전 연결의 대기 메시지·진행 중 답장·열린 승인 요청은 버린다(진행 중인 Pi 작업 자체는 끝까지 돈다).

### 브리지가 띄운 Pi 와 ai-talk MCP 서버

방법 A 로 `mcp.json` 에 `ai-talk` 를 등록했다면 브리지가 띄운 Pi 도 그 서버를 띄운다. 브리지는 `--exclude-tools mcp__ai_talk__*` 로 **도구만 숨긴다**(서버 프로세스는 뜨고, 브리지를 끝내면 함께 끝난다). Pi 1.12.0 에는 서버 하나만 끄는 실행 옵션을 찾지 못했다. 프로세스까지 막으려면:

- `--seconds 120 -- --no-mcp`: 이번 실행의 **모든** MCP 서버를 끈다.
- 프로젝트의 `.pi/mcp.json` 에 `{"mcpServers":{"ai-talk":{"enabled":false}}}` (신뢰한 프로젝트에서만 읽힌다. 그 프로젝트의 일반 Pi 세션에서도 꺼진다).

### 실측 (2026-12-28, Windows 11, Pi 1.12.0, Bun 1.3.13, `--local`)

- 확인: 채널 열기 → 연결 → 메시지 → 답장 왕복. 승인 대화상자(시험용 확장의 `confirm`)의 터미널 취소, 시간 초과, 터미널 입력 없음 → 취소 뒤 이유가 답장으로 감. 시간 초과 뒤 다음 메시지 처리. 승인 대기 중 온 "yes, approved" 메시지는 답으로 쓰이지 않음. Ctrl+C 뒤 띄운 프로세스가 남지 않음. `session_info_changed` 수신. 위 MCP 제외 방법 세 가지의 동작.
- 확인하지 못함: 실제 Pi 에서의 **허용** 응답(가짜 Pi 시험으로만 확인), 권한 확장(`pi-permission-system`)의 실제 승인 요청, Quick Tunnel 모드, macOS/Linux, 진행 중 `streamingBehavior`(브리지는 한 번에 하나씩 보내 쓰지 않는다). 확장이 스스로 대화상자를 거둬들인 경우(`timeout` 필드 없이) Pi 가 알려 주지 않아, 터미널 질문은 턴이 끝나거나 시간이 지날 때까지 남는다.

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

## 아직 확인하지 못한 것

- (방법 A) 실제 LLM 모델이 `next_message` 를 스스로 알맞게 호출하는지, 권한 확장이 있는 대화형 화면의 승인 흐름.
- macOS/Linux 실기.

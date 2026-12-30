# Pi 에 내 비서 연결하기

쓰던 Pi 대화 화면에서 그대로 비서를 연결합니다. 비서가 보낸 일은 그 화면에서 처리되고, 답은 자동으로 비서에게 갑니다.

## 1. 설치 (한 번만)

Pi 채팅창에 [README 의 한 문장](../../README.ko.md)을 붙여 넣으면 Pi 가 설치합니다. 끝나면 `/reload` 를 입력합니다.
직접 하려면 `bun <앱>/packages/adapters/register.ts pi` 또는 `pi install <앱>/packages/adapters/pi-agent`
(`<앱>` = `~/.ai-talk-to-assistant-mcp/app`, Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp\app`).

지우려면 같은 경로로 `pi remove "<같은 경로>"`. 파일은 복사되지 않고 설치 폴더를 그대로 읽으므로, 설치 폴더를 새로 받으면 `/reload` 를 입력하거나 Pi 를 다시 켜는 것만으로 반영됩니다.

## 2. 사용

Pi 대화 화면에서 **"비서 연결해 줘"** 라고 말하거나 `/ai-talk on` 을 입력합니다. 입력창 위에 나온 내용을 복사해 비서에게 보내면 끝입니다.

| 하고 싶은 것 | 말로 | 명령 |
|---|---|---|
| 연결하기 | 비서 연결해 줘 | `/ai-talk on` |
| 끊기 | 비서 연결 끊어 줘 | `/ai-talk off` |
| 확인하기 | 연결됐어? | `/ai-talk status` |

- **이 채팅방을 닫으면 연결도 자동으로 끊깁니다.** 새 대화(`/new`)를 시작해도 끊깁니다.
- 비서는 채팅방 이름으로 이 화면을 알아봅니다. `/name 원하는이름` 으로 바꿀 수 있습니다.
- 채팅방 여러 개를 동시에 연결해도 서로 섞이지 않습니다.
- 비서는 무엇도 대신 승인할 수 없고, 새 연결을 열거나 끊을 수도 없습니다. "비서 연결해 줘"는 직접 입력했을 때만 됩니다.
- 비서의 일을 처리하는 도중에 직접 글을 쓰면, 그 답은 비서에게 보내지 않을 수 있습니다.

> **주의**: Pi 는 권한 확장이 없으면 명령 실행과 파일 수정을 **묻지 않고** 합니다. 비서의 지시도 마찬가지입니다.
> 믿을 수 있는 비서만 연결하고, 승인을 받고 싶으면 권한 확장을 먼저 설치하세요.
> 권한 확장이 있으면 "비서 연결해 줘"라고 했을 때 `ai_talk_open` 사용을 한 번 물을 수 있습니다. 허용(Yes)을 고르면 됩니다.

---

아래는 자세한 설명(개발자용)입니다.

## 확장의 동작

- 위치: `<앱>/packages/adapters/pi-agent/extension/index.ts`. `<홈>` = `~/.ai-talk-to-assistant-mcp`(Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp`), `<앱>` = `<홈>/app`. npm 의존성은 없고 [Bun](https://bun.sh) 이 필요합니다.
- 채널은 PC 마다 하나인 백그라운드 프로그램(제어 포트 `127.0.0.1:43110`)에서 돕니다. 확장은 연결할 때 이 프로그램이 꺼져 있으면 켭니다. Pi 가 끝나면 프로그램이 알아채고 그 연결을 닫습니다. 문제가 생기면 [INSTALL.md 8번](../../INSTALL.md#8-문제-해결--troubleshooting).
- 명령: `/ai-talk on [초] [local]` (초: 연결 코드 유효 시간 15–600, 기본 120. `local`: 이 PC 안에서만). `AI_TALK_LOCAL=1` 이면 항상 이 PC 안에서만.
- 모델이 부르는 도구: `ai_talk_open`, `ai_talk_close`, `ai_talk_status`. 연결 주소와 코드는 화면(위젯)에만 나오고 LLM 대화 문맥에는 들어가지 않습니다. 열기/끊기 도구는 현재 실행의 사용자 메시지가 모두 직접 입력(`input` 이벤트의 `source: "interactive"`)일 때만 동작하며, 확장이 직접 거절합니다. 다른 확장이 입력 글을 통째로 바꾸거나 `/skill`·템플릿으로 펼친 입력도 거절합니다(`/ai-talk` 를 쓰면 됩니다).
- 비서 메시지는 한 번에 하나씩, Pi 가 한가할 때 보냅니다. 명령 펼치기 없이 보내므로 `/`·`!` 로 시작해도 명령이나 셸로 해석되지 않습니다. 중단·오류·빈 답은 그 사실을 짧게 답장합니다.
- 승인은 Pi 화면에서 사용자가 합니다. 비서 일 처리 중 확인 창이 뜨면 비서에게 `approval_needed` 알림만 갑니다.
- 대화형 화면이 아닌 RPC·print 모드와 브리지(`AI_TALK_BRIDGE=1`)에서는 열지 않습니다.
- 예전의 `mcp.json` `ai-talk` 등록은 **이 확장을 쓰면 필요 없습니다.** 남아 있어도 명령·도구 이름은 겹치지 않으며, 그 `channel_on`/`channel_off` 도 직접 입력한 요청이 아니면 막습니다. 지우려면 `pi mcp remove ai-talk`.

## 실측 (2026-12-28, Windows 11, Pi 1.12.0, local 모드, Claude Haiku 4.5)

채널이 Pi 프로세스 안에서 돌던 0.5.1 이하 구조에서 확인한 것입니다.

- 확인: `/ai-talk on local` → 연결 → 메시지 → 자동 답장, 직접 입력한 대화의 답은 나가지 않음, `/` 로 시작하는 비서 글, `off`·`/new`·`/quit` 뒤 서버 종료, 권한 확인 창과 `approval_needed`, 말로 열기·확인·끊기, 비서 메시지로 시작한 실행에서 끊기 도구 거절, `/name` 반영, 두 화면 동시 연결.
- 확인: 창 닫기 / Pi node 프로세스 강제 종료 / 실행기 강제 종료 뒤 자식 프로세스(cloudflared 대신 가짜 실행 파일)가 남지 않음.
- 확인하지 못함: 인터넷(Quick Tunnel) 모드, macOS/Linux(강제 종료 시 자식 프로세스가 남을 수 있는지 포함), 임시 설정 폴더가 아닌 실제 설정에 `pi install` 한 상태.

## 다른 방법

아래 두 방법은 백그라운드 프로그램을 쓰지 않고 자기 터널을 따로 엽니다. Named Tunnel 을 쓰면 43100 포트와 토큰이 겹치므로 다른 채팅방의 연결을 끊은 뒤 쓰세요.

### MCP 등록 (`mcp.json`, 가져오기 방식, Bun 필요)

비서 메시지를 모델이 `next_message` 로 가져오고 `reply` 로 답합니다(자동 전달 아님). 등록:

```bash
pi mcp add ai-talk -- bun run --cwd <앱>/packages/adapters/pi-agent --shell=bun --silent start
```

- `~/.pi/agent/mcp.json` 의 해당 항목에 `"timeout": 180` 을 넣으세요(Pi 기본 60초, 열기는 최대 120초).
- 도구: `channel_on`, `channel_off`, `channel_status`, `next_message`, `reply`. 환경 변수: `AI_TALK_PROJECT`, `AI_TALK_SESSION_ID`, `AI_TALK_SESSION_NAME`(Pi 는 MCP 서버에 세션 id·이름을 주지 않습니다).

### RPC 브리지 (별도 터미널, Bun 필요)

`pi --mode rpc` 를 따로 띄웁니다. 작업할 프로젝트 폴더에서:

```bash
bun <앱>/packages/adapters/pi-agent/src/bridge-cli.ts [--local] [--seconds N] [--approval-seconds N] [--cwd <폴더>] [-- <Pi 인자>]
```

- 끝내기는 Ctrl+C. Pi 확장의 승인·입력 창은 브리지 터미널에서 직접 답합니다(시간이 지나면 취소).
- `mcp.json` 에 `ai-talk` 가 있으면 브리지는 그 도구를 숨깁니다. 서버 프로세스까지 막으려면 `-- --no-mcp`(브리지 옵션을 `--` 앞에 하나 이상).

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
| 확장 | `registerCommand`, `registerTool`, `sendUserMessage`, 이벤트 `input`·`message_start`·`message_end`·`agent_settled`·`ui_prompt_start`·`session_shutdown` (docs/extensions.md) |
| 설치 | `pi install <로컬 경로>` 는 복사 없이 참조, `package.json` 의 `pi.extensions` (docs/packages.md) |

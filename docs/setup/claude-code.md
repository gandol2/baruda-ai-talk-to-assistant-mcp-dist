# Setup — Claude Code

> **상태**: 0.5.1 까지는 Windows 11 + Claude Code 2.1.358 의 평소 `claude` 화면에서 연결, 자동 수신, 답장, 동시 연결 2개, 종료 후 정리를 확인했다(이 컴퓨터 안 연결로 시험). 백그라운드 프로그램 하나를 함께 쓰는 지금 구조의 실제 화면 확인은 따로 적지 않았다.
> macOS/Linux 는 확인하지 못했다. 깨우기에 쓰는 `asyncRewake` 훅이 쉬고 있는 채팅을 깨우는 것은 공식 문서에 적혀 있지 않고 실제로 확인한 동작이다.

`<앱>` = `~/.ai-talk-to-assistant-mcp/app` (Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp\app`)

## 1. 등록 (한 번만)

```sh
bun <앱>/packages/adapters/register.ts claude
```
열려 있는 채팅에서는 `/reload-plugins` 를 입력하면 바로 쓸 수 있다. 직접 하려면 `claude plugin marketplace add "<앱>"` 다음 `claude plugin install ai-talk@ai-talk-local`.

## 2. 사용

| 말 | 명령 | 하는 일 |
|---|---|---|
| 비서 연결해 줘 | `/ai-talk:on` | 비서에게 보낼 글을 보여 준다(코드 5분·1회용). `/ai-talk:on local` 은 이 컴퓨터 안에서만, `/ai-talk:on 600` 은 유효 시간(초, 15–600) |
| 연결됐어? | `/ai-talk:status` | 연결 여부 |
| 비서 연결 끊어 줘 | `/ai-talk:off` | 연결 끊기 |

말로 열 때는 Claude Code 가 도구 실행을 한 번 묻는다. 메시지가 오면 채팅방이 스스로 읽고 처리해 답을 보낸다.
채팅방을 닫거나 `/clear` 로 비우면 연결이 끊긴다. 여러 채팅방을 동시에 연결할 수 있다.
채팅방 이름은 `/rename 원하는 이름` 으로 바꾸고, 비서는 `/session` 으로 바뀐 이름을 읽는다.

## 3. 동작

- MCP 서버: 채팅방마다 작은 전달 스크립트 `packages/adapters/mcp.sh`(sh + curl)가 뜨고, 도구 호출을 PC 마다 하나인 백그라운드 프로그램(`127.0.0.1:43110`, `AI_TALK_CONTROL_PORT` 로 변경)에 넘긴다. 프로그램이 꺼져 있으면 첫 도구 호출 때 켠다. Windows 에 Git Bash 가 없으면 `mcp.ts` 를 Bun 으로 띄운다. 도구 `channel_on`, `channel_off`, `channel_status`, `next_message`, `reply`.
- 훅은 `hooks/run.sh`(sh + curl)가 이 프로그램에 전한다. Windows 에 Git Bash 가 없으면 등록할 때 `hooks.bun.json` 으로 바꿔 Bun 으로 `hooks/run.ts` 를 실행한다.
- 프로그램이 꺼져 있으면 훅은 아무 일도 하지 않는다. ai-talk 도구를 부르기 직전의 `guard` 만 프로그램을 켜고, 다른 명령의 검사는 `guard.ts` 가 직접 한다.
- `start`(`SessionStart`): 프로그램이 켜져 있으면 새 버전을 알린다. `end`(`SessionEnd`): 그 채팅방의 연결을 닫는다.
- `wait`(`PostToolUse`·`Stop`, `asyncRewake`): 채널이 열려 있을 때만 뒤에서 기다리다가 메시지가 오면 턴을 시작한다. 알림에는 원격 글이 들어가지 않고, 글은 `next_message` 로 읽는다. 채널이 닫히거나 Claude Code 가 끝나면 함께 끝난다.
- `ask`(`PermissionRequest`): 사용자의 허용을 기다리는 중임을 비서에게 알린다. **허용·거부는 하지 않는다.**
- `guard`(`PreToolUse`): 아래 참고. `next_message`·`reply`·`channel_status`·`channel_off` 는 묻지 않게 하고, `channel_on` 은 묻게 둔다.
- MCP 호출에는 어느 채팅방인지가 없어서, `guard` 훅이 호출 직전에 채팅방을 알려 준다. 훅이 알리지 않은 호출은 거절한다. 훅은 `<홈>/runtime/control.header` 의 키로 자신을 증명한다.
- 세션 기록(transcript)의 `custom-title`·`ai-title`·`origin.kind` 를 읽는다. 문서화되지 않은 내부 형식이라 Claude Code 가 바꾸면 이름이나 가드 판정이 달라질 수 있다.
- Claude Code 의 채널 기능(research preview)과 개발용 시작 옵션은 쓰지 않는다. `claude -p` 는 지원하지 않는다.

### 가드 훅이 막는 범위

`Bash`·`PowerShell`·`Monitor` 도구 호출 중 **비서가 시작한 턴**(ai-talk 알림이 깨웠거나 비서 메시지를 읽은 뒤)만 검사한다.

| 판정 | 대상 |
|---|---|
| 거부 | `git push`·`send-pack`(따옴표·이스케이프·변수·alias 로 바꿔 쓴 것, `bash -c`·`pwsh -Command`·`eval`·`iex`·`cmd /c` 안 포함), `gh pr create/merge`, `gh release create`, `gh repo create/sync`, `gh gist create`, `gh api` 쓰기(GET 이 아닌 `-X`/`--method`, 또는 method 없이 `-f`/`-F`/`--input`), `curl`·`wget`·`Invoke-RestMethod`·`Invoke-WebRequest` 로 `api.github.com` 에 쓰기, `hub`·`glab` 의 push·PR·MR 생성, `npm`·`pnpm`·`yarn`·`bun publish`, `channel_on` |
| 확인(`ask`) | `gh issue create/comment/close` 등 이슈·댓글 게시, `gh pr comment/review/close/edit`, `gh release upload`, `gh workflow run` 등. 변수·디코딩 때문에 정적으로 알 수 없는 git/gh 실행 |
| 통과 | 그 밖의 명령. heredoc 본문·따옴표 안의 글·주석·`echo`/`grep` 인자·커밋 메시지에 "git push" 가 있어도 막지 않는다(본문을 `bash <<EOF` 처럼 셸이 실행하면 검사) |

누가 시작한 턴인지 알 수 없으면(세션 기록을 못 읽음) 거부 대상만 `ask` 로 묻고 나머지는 통과한다.

**한계**: 훅은 흔한 명령을 막는 보조 수단이고 최종 방어는 Claude Code 의 권한 승인이다. 스크립트 파일 안의 명령(`bash x.sh`, `npm run …`, `make`), 다른 언어 코드의 게시(흔적이 있을 때만 `ask`), `api.github.com` 이외의 API·GitHub MCP 도구 호출, 미리 만들어 둔 git alias 는 보지 못한다. bypass 모드에서는 권한 승인이 없으므로 채널을 쓸 때는 권한 확인을 켜 두기를 권한다.

## 문제 해결

| 증상 | 할 일 |
|---|---|
| "비서 연결해 줘"를 못 알아들음 | `/reload-plugins` 입력 또는 Claude Code 다시 시작. `claude plugin list` 에 `ai-talk` 가 있는지 확인 |
| 메시지가 와도 조용함 | "비서 메시지 확인해 줘". 훅을 끈 설정(`disableAllHooks`)이면 ai-talk 을 쓸 수 없다 |
| MCP 서버에 연결하지 못함 | `register.ts claude` 를 다시 실행하고 `/reload-plugins`. 다른 프로그램이 43110 을 쓰면 [INSTALL.md 8번](../../INSTALL.md#8-문제-해결--troubleshooting) |
| 코드 만료 | 다시 "비서 연결해 줘"(주소는 그대로) |
| 연결 실패 | 도구 결과의 자세한 이유 확인. 이 컴퓨터 안에서만 시험하려면 `/ai-talk:on local` |

확인한 문서(2026-12-28): https://code.claude.com/docs/en/hooks.md (`asyncRewake`, `PreToolUse` 판정), https://code.claude.com/docs/en/plugins/cli-reference.md (`/reload-plugins`), https://code.claude.com/docs/en/plugin-marketplaces.md.

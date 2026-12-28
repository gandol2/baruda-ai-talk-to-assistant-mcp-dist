# Setup — Claude Code

Claude Code **2.1.234 이상** + [Bun](https://bun.sh). `ai-talk` 는 Claude Code 의 채널(research preview)을 쓴다.

## 1. 플러그인 설치

`<홈>` = `~/.ai-talk-to-assistant-mcp` (macOS/Linux) 또는 `%LOCALAPPDATA%\ai-talk-to-assistant-mcp` (Windows, PowerShell).
`<앱>` = `<홈>/app`.

```sh
claude plugin validate "<앱>"                      # 선택: 마켓플레이스/플러그인 JSON 점검
claude plugin marketplace add "<앱>"               # 로컬 폴더를 마켓플레이스로 등록
claude plugin install ai-talk@ai-talk-local        # 설치(범위를 물으면 사용자 전체 선택)
```
- 마켓플레이스 이름: `ai-talk-local` (`<앱>/.claude-plugin/marketplace.json`)
- 플러그인 이름: `ai-talk` (`<앱>/packages/adapters/claude-code/.claude-plugin/plugin.json`)
- 위 CLI 문법은 공식 문서에서 확인했다: `claude plugin validate ./my-marketplace`, `claude plugin marketplace add ./my-marketplace`, `claude plugin install <plugin>@<marketplace>`.

## 2. 채널을 켠 채로 세션 시작

research preview 동안 만든 채널은 허용 목록에 없어서 개발 플래그로 시작한다:

```sh
claude --dangerously-load-development-channels plugin:ai-talk@ai-talk-local
```
처음 한 번 나오는 확인 창에서 허용하면 된다(폴더 신뢰 → 이 플러그인 사용).

## 3. 세션에서 채널 열기

| 명령 | 하는 일 |
|---|---|
| `/ai-talk:on` | 채널을 열고 주소 + 4자리 코드(2분·1회용) 안내문을 보여 준다 |
| `/ai-talk:on local` | 터널 없이 이 PC 에서만(`http://127.0.0.1:<포트>/…`) |
| `/ai-talk:on 300` | 코드 유효 시간(초, 15–600) |
| `/ai-talk:status` | 열림/주소/연결 여부 |
| `/ai-talk:off` | 채널 닫기(토큰 폐기, 터널 종료) |

화면에 나온 안내문을 그대로 어시스턴트에게 붙여넣으면 어시스턴트가 `/guide` 를 읽고 연결한다.
첫 연결 때 `cloudflared` 가 없으면 자동으로 내려받는다(몇 초 걸림, `<홈>/bin/` 에 캐시).

## 4. 도구·훅·동작

- MCP 서버: `packages/adapters/claude-code/server.ts` (stdio, 서버 이름 `ai-talk`) — 도구 `reply`, `channel_on`, `channel_off`, `channel_status`
- `claude/channel` 알림: `notifications/claude/channel {content, meta}` (meta 키는 `message_id`, `user`, `ts`, `kind`, `event`)
- 승인 알림: `notifications/claude/channel/permission_request` 를 받아 `approval_needed` 로만 내보낸다 — **승인/거부 응답(`notifications/claude/channel/permission`)은 절대 보내지 않는다**
- 훅: `hooks/guard.ts` — 채널이 시작한 턴에서 `git push`·`gh pr create/merge`·채널 열기를 거부(`hookSpecificOutput.permissionDecision: "deny"`), 사용자 턴은 건드리지 않음. `channel_on`/`channel_status` 호출 직전 현재 세션 ID 를 `session-hint` 파일에 기록(`/resume` 로 바꾼 세션 이름을 따라가기 위해). 문서화되지 않은 내부 형식(transcript 의 `custom-title`, `origin.kind`)을 읽는다 — 원본 `claude-talk-to-assistant-mcp` 와 같음.
- `/session` 으로 어시스턴트가 현재 세션 이름을 다시 읽을 수 있다(`{"name","id","project","agent"}`).

## 5. 확인한 문서 / PC 에서 확인할 것

확인(2026-12-28, Context7 `/websites/code_claude_en_plugins`, `/anthropics/claude-plugins-official` + 공식 문서):
- https://code.claude.com/docs/en/channels-reference.md — capability 선언, 알림 형식, `permission_request` 필드, 개발 채널 플래그
- https://code.claude.com/docs/en/hooks.md — PreToolUse 입력 필드와 `hookSpecificOutput.permissionDecision`
- https://code.claude.com/docs/en/plugin-marketplaces.md · `plugins/install.md` — `claude plugin …` 명령
- https://code.claude.com/docs/en/plugins/manifest-reference.md — `hooks.json` 의 `{"hooks": {…}}` 형식

실제 PC 에서 확인할 것: 실제 `claude` 세션에서 `/ai-talk:on` → 실제 `cloudflared` 주소로 어시스턴트 연결(이 작업 환경에서는 공개 trycloudflare 주소로의 외부 접속이 막혀 있었다), 승인 알림이 터미널 승인 창과 함께 동작하는지, `/resume` 후 세션 이름 추종.

## 문제 해결

| 증상 | 할 일 |
|---|---|
| `/ai-talk:on` 이 없다고 나옴 | 개발 채널 플래그로 세션을 시작했는지, 플러그인 설치 범위가 사용자 전체인지 확인 |
| `Could not open the channel` | 네트워크·방화벽 확인. `AI_TALK_LOCAL=1` 또는 `/ai-talk:on local` 로 이 PC 에서만 열어 시험. stderr 의 `cloudflared:` 줄 확인 |
| 코드 만료 | `/ai-talk:on` 으로 새 코드 발급(주소 유지) |

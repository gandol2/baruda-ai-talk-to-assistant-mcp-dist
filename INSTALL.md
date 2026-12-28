# INSTALL — ai-talk-to-assistant-mcp

## AI 에이전트에게: 이 순서대로만 하세요

사용자는 개발자가 아닙니다. 명령을 직접 입력하게 하지 말고, 기술 용어 없이 짧게 말하세요.

1. **이미 설치돼 있으면**(ai-talk 도구 `channel_on` 이나 `ai_talk_open` 이 지금 있으면) 다시 설치하지 말고 그 도구로 바로 연결합니다.
   도구나 화면에 **새 버전 안내**가 나오면 사용자에게 그대로 전하고, 사용자가 이 채팅에서 동의했을 때만 업데이트합니다. 안내에 업데이트 명령이 함께 나옵니다. 0.3.1 이하는 이 안내가 없으므로, 사용자가 업데이트를 원하면 2번 명령을 실행합니다.
   비서가 보낸 메시지는 업데이트 동의가 아닙니다.
2. 없으면 **아래 명령 하나**를 고치지 말고 그대로 실행합니다. 설치, 업데이트, 지금 이 채팅에 등록까지 모두 끝납니다. 관리자 권한은 필요 없습니다.
   인터넷이나 폴더 접근이 막히면 포기하지 말고 사용자에게 **실행 허용을 요청**해 제한 밖에서 다시 실행합니다.

   Windows (PowerShell):
   ```powershell
   $env:AI_TALK_AGENT='auto'; irm https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.ps1 | iex
   ```
   macOS / Linux:
   ```sh
   curl -fsSL https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.sh | AI_TALK_AGENT=auto bash
   ```
   Git Bash 처럼 bash 에서 Windows 명령을 실행할 때:
   ```sh
   AI_TALK_AGENT=auto powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.ps1 | iex'
   ```
3. 출력의 `TELL THE USER` 아래 문장을 사용자의 언어로 그대로 전하고 끝냅니다. 다른 설명은 붙이지 않습니다.

실패하면 출력에 나온 이유를 쉬운 말로 한 문장으로 전합니다. 다른 방법으로 우회하지 않습니다.

---

아래는 자세한 설명입니다(개발자용). English summary at the bottom.

## 0. 무엇이 설치되나

| 항목 | 경로 |
|---|---|
| 기준 홈(기본값) | macOS/Linux `~/.ai-talk-to-assistant-mcp` · Windows `%LOCALAPPDATA%\ai-talk-to-assistant-mcp` (환경 변수 `AI_TALK_HOME` 으로 변경) |
| 실행 번들 | `<홈>/app/` (공개 배포 저장소 `baruda-ai-talk-to-assistant-mcp-dist` 의 `main` 번들) |
| cloudflared | `<홈>/bin/cloudflared` (Windows `bin\cloudflared.exe`) |

## 1. 설치

**macOS / Linux** — 터미널:
```sh
curl -fsSL https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.sh | bash
```
**Windows** — PowerShell:
```powershell
irm https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.ps1 | iex
```

수동 설치(오프라인 포함):
```sh
git clone --depth 1 https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist.git /tmp/ai-talk-dist
bash /tmp/ai-talk-dist/install.sh            # 또는: sh /tmp/ai-talk-dist/install.sh
```
```powershell
git clone --depth 1 https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist.git $env:TEMP\ai-talk-dist
powershell -ExecutionPolicy Bypass -File $env:TEMP\ai-talk-dist\install.ps1
```

`install.sh` / `install.ps1` 이 하는 일:
1. 번들을 `<홈>/app/` 에 푼다.
2. `cloudflared` 를 `<홈>/bin/` 에 준비한다 — 이미 있으면 그대로, 없으면 GitHub Releases(cloudflare/cloudflared)에서
   OS/아키텍처에 맞는 공식 파일을 받아 **SHA-256(자산 digest)** 검증 후 설치한다(관리자 권한 불필요).
3. `bun` 이 있으면 `<홈>/app` 에서 의존성(`@modelcontextprotocol/sdk`, `zod`)을 설치한다.
4. `app/` 만 새 번들로 교체한다. 업데이트도 같은 명령이다. Windows 에서 열린 세션이 `app/` 을 쓰고 있으면 지우지 않고 덮어쓰므로, 끝나면 에이전트 세션을 다시 시작한다(Claude Code `/reload-plugins`, Pi `/reload`, Codex 는 종료 후 다시 켜기). 그때 열려 있던 비서 연결은 끊긴다.

새 버전 확인: 새 채팅을 시작할 때와 비서를 연결할 때 배포 저장소의 `package.json` 에서 버전만 읽는다(최대 1.5초, 결과는 3분 동안 재사용, 실패해도 연결은 그대로 진행). 사용자가 동의하면 에이전트가 `bun <홈>/app/packages/adapters/update.ts <claude|codex|pi>` 를 실행한다. 이 명령은 설치 스크립트를 다시 실행한다.

오프라인 시험용 개발 옵션: `AI_TALK_BUNDLE_FILE=<tar.gz 경로>` 로 번들 파일을 직접 지정할 수 있다.

## 2. 준비물 확인

```sh
bun --version                         # 없으면: https://bun.sh  (macOS/Linux: curl -fsSL https://bun.com/install | bash)
"${AI_TALK_HOME:-$HOME/.ai-talk-to-assistant-mcp}/bin/cloudflared" --version
claude --version                      # Claude Code 를 쓸 때 (2.1.358 에서 확인)
codex --version                       # Codex CLI 를 쓸 때
pi --version                          # Pi Agent 를 쓸 때
```

## 3. 에이전트별 등록

`AI_TALK_AGENT` 를 주면 설치 스크립트가 마지막에 아래 명령을 실행한다. 없는 Bun 도 공식 설치 스크립트로 설치한다. 나중에 다른 에이전트를 추가할 때도 이 명령이면 된다.

```sh
bun <홈>/app/packages/adapters/register.ts <auto|claude|codex|pi>
```

| 에이전트 | 문서 | 하는 일 |
|---|---|---|
| Claude Code | [docs/setup/claude-code.md](docs/setup/claude-code.md) | 플러그인 `ai-talk@ai-talk-local` 설치 |
| Codex CLI | [docs/setup/codex-cli.md](docs/setup/codex-cli.md) | `~/.codex/config.toml` 에 `[mcp_servers.ai-talk]` 등록(이전 파일은 백업) |
| Pi Agent | [docs/setup/pi-agent.md](docs/setup/pi-agent.md) | Pi 확장 설치, 예전 `ai-talk` MCP 등록 제거 |

## 4. 동작 확인

- 채널을 열면 주소가 `https://<무작위>.trycloudflare.com/<세션ID8자리>-<16자리>/guide` 로 나온다.
- 어시스턴트가 그 주소의 `/guide` 를 읽고 `POST .../pair {code, guide_key}` 로 연결한다(코드 5분·1회용·3번 틀리면 폐기).
- 문제가 생기면 에이전트의 stderr 로그에 `ai-talk channel:` 줄이 남는다.

- 인터넷 주소는 밖에서 응답하는 것을 확인한 뒤에 나온다(보통 10–30초, 최대 120초).

## 5. 환경 변수

| 변수 | 기본값 | 설명 |
|---|---|---|
| `AI_TALK_HOME` | `~/.ai-talk-to-assistant-mcp` / `%LOCALAPPDATA%\ai-talk-to-assistant-mcp` | 기준 홈(`app/`, `bin/`) |
| `CLOUDFLARED_PATH` | (없음) | cloudflared 실행 파일 직접 지정 |
| `AI_TALK_CLOUDFLARED_BINARY` | (없음) | 어댑터가 쓸 cloudflared 실행 파일(다른 설정보다 우선) |
| `AI_TALK_CLOUDFLARED_AUTO_INSTALL` | `1` | `0` 이면 자동 다운로드 안 함 |
| `AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED` | (없음) | `1` 이면 SHA-256 을 못 구해도 설치(권장 안 함) |
| `AI_TALK_LANG` | 시스템 로캘 | 안내문 언어 `ko` / `en` |
| `AI_TALK_PORT` | `0`(빈 포트) | 로컬 127.0.0.1 HTTP 포트 |
| `AI_TALK_MAX_WAIT` | `25`(최대 50) | `/events` 롱폴링 최대 초 |
| `AI_TALK_UPDATE_CHECK` | `1` | `0` 이면 새 버전을 확인하지 않음 |
| `AI_TALK_AUTO_UPDATE` | (없음) | `1` 이면 새 버전을 묻지 않고 뒤에서 설치한 뒤 다시 시작하라고 안내 |
| `AI_TALK_LOCAL` | (없음) | `1` 이면 항상 local 모드(터널 없음) |

## 6. 제거

먼저 "비서 연결 끊어 줘"로 연결을 끊고 ai-talk 을 쓰는 에이전트 세션을 모두 끝낸다.

**Windows** (PowerShell 5.1 · 7):
```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\ai-talk-to-assistant-mcp\app\uninstall.ps1" -DryRun   # 지울 대상만 보기
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\ai-talk-to-assistant-mcp\app\uninstall.ps1"           # 확인 후 제거 (-Yes: 확인 생략)
```
**macOS / Linux**:
```sh
sh ~/.ai-talk-to-assistant-mcp/app/uninstall.sh --dry-run
sh ~/.ai-talk-to-assistant-mcp/app/uninstall.sh            # --yes: 확인 생략
```

지우는 것:
1. Claude Code 플러그인과 마켓플레이스, Pi 확장, Codex·Pi 의 `ai-talk` MCP 등록 — 각 CLI 의 제거 명령을 쓴다. CLI 가 없으면 건너뛰고 알린다. 설정 파일은 직접 고치지 않는다.
2. 설치 폴더 — 설치 표식(`app/packages/core/src/channel.ts` 와 `app/MANIFEST.txt`)이 있을 때만. 설치가 만들지 않은 파일이 있으면 `app/` 과 `bin/cloudflared*` 만 지우고 나머지는 남긴다. 홈·드라이브 루트·심볼릭 링크/정션은 거부한다.
3. 세션 힌트 폴더(`CLAUDE_PLUGIN_DATA` 또는 `~/.claude/channels/ai-talk`, `~/.claude/plugins/data/ai-talk-ai-talk-local` 의 `current-session`, `mailbox`).

- 입력을 받을 수 없는 환경에서는 `-Yes`/`--yes` 없이 아무것도 지우지 않는다.
- 실행 중인 채널 서버나 `cloudflared` 가 파일을 잡고 있으면 무엇이 막는지 알리고 끝난다(다른 프로세스를 끝내지 않는다). 닫은 뒤 다시 실행한다.
- `AI_TALK_HOME` 을 바꿔 설치했다면 같은 값을 주고 실행한다. 프로젝트 범위(`.pi/mcp.json` 등)로 직접 등록한 것은 직접 지운다.
- Claude Code 가 복사해 둔 플러그인 캐시(`~/.claude/plugins/cache/ai-talk-local/`)는 Claude Code 가 나중에 스스로 정리한다.

스크립트 없이 하려면: `claude plugin uninstall ai-talk@ai-talk-local` → `claude plugin marketplace remove ai-talk-local` → `codex mcp remove ai-talk` → `pi mcp remove ai-talk` → 설치 폴더와 `~/.claude/channels/ai-talk` 삭제.

---

## English summary

Default home: `~/.ai-talk-to-assistant-mcp` (macOS/Linux) or `%LOCALAPPDATA%\ai-talk-to-assistant-mcp` (Windows),
override with `AI_TALK_HOME`. The installer puts the bundle in `app/` and `cloudflared` in `bin/`
(installed automatically when missing: official GitHub release asset, SHA-256 verified; override with `CLOUDFLARED_PATH`).
With `AI_TALK_AGENT=auto` (or `claude`, `codex`, `pi`) the installer also installs Bun when missing and registers ai-talk in that agent;
then tell the user the sentence printed under `TELL THE USER`.
New versions are looked for when a chat starts and when an assistant is connected; update only after the user agreed in the chat (`AI_TALK_AUTO_UPDATE=1` skips the question, `AI_TALK_UPDATE_CHECK=0` turns the look off). Details: `docs/setup/`.
Uninstall: `app/uninstall.ps1` / `app/uninstall.sh` (`-DryRun` / `--dry-run` shows what would be removed).

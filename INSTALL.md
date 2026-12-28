# INSTALL — ai-talk-to-assistant-mcp

설치·첫 실행 안내입니다. 사람이 읽어도 되고, **LLM 에이전트가 이 문서를 읽고 그대로 실행해도 되게** 적었습니다.
(English summary at the bottom.)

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
4. `app/` 만 새 번들로 교체한다. 업데이트도 같은 명령이다. Windows 에서 열린 세션이 `app/` 을 쓰고 있으면 지우지 않고 덮어쓰므로, 끝나면 에이전트 세션을 다시 시작한다.

오프라인 시험용 개발 옵션: `AI_TALK_BUNDLE_FILE=<tar.gz 경로>` 로 번들 파일을 직접 지정할 수 있다.

## 2. 준비물 확인

```sh
bun --version                         # 없으면: https://bun.sh  (macOS/Linux: curl -fsSL https://bun.com/install | bash)
"${AI_TALK_HOME:-$HOME/.ai-talk-to-assistant-mcp}/bin/cloudflared" --version
claude --version                      # Claude Code 를 쓸 때 (2.1.234 이상)
codex --version                       # Codex CLI 를 쓸 때
pi --version                          # Pi Agent 를 쓸 때
```

## 3. 에이전트별 설정

| 에이전트 | 문서 | 한 줄 요약 |
|---|---|---|
| Claude Code | [docs/setup/claude-code.md](docs/setup/claude-code.md) | `claude plugin marketplace add <홈>/app` → `claude plugin install ai-talk@ai-talk-local` → 개발 채널 플래그로 시작 → `/ai-talk:on` |
| Codex CLI | [docs/setup/codex-cli.md](docs/setup/codex-cli.md) | `~/.codex/config.toml` 에 `[mcp_servers.ai-talk]` 추가. 도구 승인 설정과 `tool_timeout_sec` 포함 |
| Pi Agent | [docs/setup/pi-agent.md](docs/setup/pi-agent.md) | `~/.pi/agent/mcp.json` 에 `ai-talk` 항목 추가 또는 `pi mcp add` 후 `"timeout": 180` 추가 |

## 4. 동작 확인

- 채널을 열면 주소가 `https://<무작위>.trycloudflare.com/<세션ID8자리>-<16자리>/guide` 로 나온다.
- 어시스턴트가 그 주소의 `/guide` 를 읽고 `POST .../pair {code, guide_key}` 로 연결한다(코드 2분·1회용·3번 틀리면 폐기).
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
| `AI_TALK_LOCAL` | (없음) | `1` 이면 항상 local 모드(터널 없음) |

## 6. 제거

먼저 채널을 닫고(`/ai-talk:off`) ai-talk 을 쓰는 에이전트 세션을 모두 끝낸다.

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
1. Claude Code 플러그인과 마켓플레이스, Codex·Pi 의 `ai-talk` MCP 등록 — 각 CLI 의 제거 명령을 쓴다. CLI 가 없으면 건너뛰고 알린다. 설정 파일은 직접 고치지 않는다.
2. 설치 폴더 — 설치 표식(`app/packages/core/src/channel.ts` 와 `app/MANIFEST.txt`)이 있을 때만. 설치가 만들지 않은 파일이 있으면 `app/` 과 `bin/cloudflared*` 만 지우고 나머지는 남긴다. 홈·드라이브 루트·심볼릭 링크/정션은 거부한다.
3. 세션 힌트 폴더(`CLAUDE_PLUGIN_DATA` 또는 `~/.claude/channels/ai-talk`, `~/.claude/plugins/data/ai-talk-ai-talk-local` 의 `current-session`).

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
Then follow `docs/setup/claude-code.md`, `docs/setup/codex-cli.md` or `docs/setup/pi-agent.md`.
Uninstall: `app/uninstall.ps1` / `app/uninstall.sh` (`-DryRun` / `--dry-run` shows what would be removed).

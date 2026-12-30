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
| 실행 중 쓰는 파일 | `<홈>/runtime/` — `control.header`(이 PC 안에서만 쓰는 비밀 키, 공유 금지), `daemon.pid`(프로그램이 켜져 있다는 표시), `mcp-*.init`·`mcp-*.tools`(도구 목록), `daemon.log`, `cloudflared.json` |

**구조**: PC 마다 백그라운드 프로그램 하나(`packages/daemon`)가 모든 Claude Code·Codex·Pi 채팅방을 맡는다. Claude Code 와 Codex 는 채팅방마다 아주 작은 전달 스크립트(`packages/adapters/mcp.sh`, sh + curl)만 띄우고, 이것이 도구 호출을 프로그램에 넘긴다. Windows 에 Git Bash 가 없으면 같은 일을 하는 `mcp.ts` 를 Bun 으로 띄우므로 **채팅방마다 Bun 이 하나씩** 생긴다.
- 제어 포트 `127.0.0.1:43110`: 채팅방과 이 프로그램이 이야기하는 곳. 터널에 연결되지 않으며, 웹페이지의 요청은 거절한다.
- 공개 포트 `127.0.0.1:43100`(Named Tunnel) 또는 빈 포트(Quick Tunnel): 채팅방이 연결돼 있을 때만 열린다. 여러 채팅방이 포트와 cloudflared 하나를 함께 쓰고, 주소 뒤의 경로로 구분한다.
- 세 에이전트 모두 비서 연결을 처음 부탁할 때 프로그램을 켠다(재부팅 뒤에도 같다). 로그인 시 자동 시작은 없고 관리자 권한도 필요 없다.
- 연결된 채팅방이 없는 채로 30분(`AI_TALK_IDLE_MINUTES`)이 지나면 스스로 꺼진다.
- 채팅방을 닫거나 비우면(Claude Code `/clear`, Pi `/new`) 그 채팅방의 연결만 끊긴다.
- 직접 다루기: `bun <홈>/app/packages/daemon/src/start.ts`(켜기) · `--stop`(끄기) · `--restart`(다시 시작, 연결이 끊김) · `--refresh`(연결된 채팅방이 없을 때 다시 시작).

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
3. `app/` 만 새 번들로 교체한다. 업데이트도 같은 명령이다. Windows 에서 `app/` 을 쓰는 프로그램이 있으면 지우지 않고 덮어쓴다. 받아야 할 npm 패키지는 없고 [Bun](https://bun.sh) 만 있으면 된다.

업데이트한 뒤:
- `register.ts` 는 이미 등록된 다른 에이전트도 함께 새로 고친다. 백그라운드 프로그램은 연결된 채팅방이 없을 때 새 버전으로 바뀐다.
- 0.5.1 이하에서 올리면 **Codex 는 종료 후 다시 켜야** 한다. 열린 Claude Code 채팅은 `/reload-plugins`, Pi 는 `/reload`. 그 전의 채팅방은 예전 서버로 돌며 43100 포트를 잡고 있을 수 있다. 처음 켤 때는 조금 더 걸릴 수 있다.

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
| Claude Code | [docs/setup/claude-code.md](docs/setup/claude-code.md) | 플러그인 `ai-talk@ai-talk-local` 설치. Windows 에 Git Bash 가 없으면 Bun 으로 도는 훅을 쓴다 |
| Codex CLI | [docs/setup/codex-cli.md](docs/setup/codex-cli.md) | `~/.codex/config.toml` 에 `[mcp_servers.ai-talk]` 등록(이전 파일은 백업) |
| Pi Agent | [docs/setup/pi-agent.md](docs/setup/pi-agent.md) | Pi 확장 설치, 예전 `ai-talk` MCP 등록 제거 |

## 4. 동작 확인

- 채널을 열면 주소가 `https://<무작위>.trycloudflare.com/<세션ID8자리>-<16자리>/guide` 로 나온다.
- 어시스턴트가 그 주소의 `/guide` 를 읽고 `POST .../pair {code, guide_key}` 로 연결한다(코드 5분·1회용·3번 틀리면 폐기).
- 문제가 생기면 `<홈>/runtime/daemon.log` 를 본다.

- 인터넷 주소는 밖에서 응답하는 것을 확인한 뒤에 나온다(보통 10–30초, 최대 120초).
- Quick Tunnel 주소가 등록되기까지 Cloudflare 쪽 지연(`NXDOMAIN`)이 잦으면 아래 Named Tunnel 을 쓰면 주소가 미리 등록되어 이 지연이 없다.

## 5. Named Tunnel (선택) — Cloudflare 주소 등록 지연 없애기

이 문서를 읽는 AI는 비IT·비개발자 사용자를 대상으로 전문 용어를 풀어 쓰고, 비용·장단점·선택지를 상세하고 친절하게 안내해 사용자가 직접 결정한 뒤에만 다음 단계로 진행하세요.

### 먼저 확인 (1단계로 가기 전)

사용자가 **도메인(domain)**, **클라우드플레어(Cloudflare)**, **터널(tunnel)** 을 전혀 모른다고 가정하고, 쉬운 비유로 먼저 설명하세요.

- **도메인** = `example.com` 처럼 인터넷에서 쓰는 나만의 웹 주소 (집 주소 같은 것)
- **클라우드플레어** = 그 주소와 보안을 관리해 주는 무료 서비스
- **터널** = 내 컴퓨터로 안전하게 연결해 주는 통로 (Cloudflare 가 이 통로를 열어 줌)

- Named Tunnel 에는 **Cloudflare 에 연결된 본인 도메인**이 꼭 필요합니다. 도메인이 없으면 아래 Cloudflare 설정을 시작하지 마세요.
- 비용:
  - 도메인 구입·갱신: **유료** — 연 약 $10~15 (우리 돈 1~2만 원 정도, 등록처와 `.com` 같은 종류에 따라 다름)
  - Cloudflare 계정·Named Tunnel·무료 SSL 인증서: **$0 (무료)**
- AI 는 사용자에게 먼저 이렇게 물어보세요: **"Cloudflare에 연결된 본인 도메인이 있으신가요? (도메인이 없으면 연 1~2만 원 정도 주고 사야 해요.)"**
  - **없다면**: 대시보드 설정을 시작하지 말고, 다음 중에서 사용자가 고르게 하세요 — (1) 설정 없는 무료 Quick Tunnel 그대로 쓰기(Cloudflare 주소 등록 지연이 가끔 있을 수 있음), (2) 연 1~2만 원 정도로 도메인 사기, (3) 도메인이 있는 지인에게서 사용자 전용 터널 토큰 받기.
  - **있다면**: 아래 1~5단계를 진행하세요.

### 설정 순서 (도메인이 있을 때)

1. https://one.dash.cloudflare.com (Zero Trust) → **Networks → Tunnels → Create a tunnel** → **Cloudflared** 선택.
2. 터널을 만든 뒤 화면의 명령에서 **`--token eyJ...` 값만 복사**합니다. `service install` 은 실행하지 마세요(관리자 권한이나 Windows 서비스가 필요 없습니다). **토큰은 채팅에 붙여 넣지 마세요.**
3. **Public Hostname** 을 추가합니다.
   - 서브도메인은 **하이픈이 들어간 1단계 서브도메인**을 씁니다. 예: `talk-me.yourdomain.com` (Cloudflare 무료 SSL 이 되도록 `me.talk.yourdomain.com` 같은 2단계는 쓰지 마세요.)
   - **Service URL 은 반드시 `http://` 로 시작**: `http://127.0.0.1:43100`
4. 저장소의 스크립트 **맨 위 두 빈 값**을 채워 실행합니다.
   - `AI_TALK_TUNNEL_TOKEN` = 2단계에서 복사한 토큰(`eyJ...`)
   - `AI_TALK_PUBLIC_URL` = 3단계 주소(`https://talk-me.yourdomain.com`, 끝에 `/` 없이, `https://` 로 시작)
   - Windows: `scripts/set-named-tunnel.ps1` 실행 (또는 PowerShell 에서 `[Environment]::SetEnvironmentVariable(...)` 로 사용자 환경 변수 설정)
   - macOS/Linux: `scripts/set-named-tunnel.sh` 실행
   - 값을 채운 스크립트 사본은 커밋하지 마세요(저장소 스크립트는 빈 값으로 둡니다).
5. 스크립트가 새 값으로 백그라운드 프로그램을 다시 시작합니다(열려 있던 연결은 끊깁니다). 채팅에 **"비서 연결해 줘"** 라고 말합니다. 환경 변수를 직접 설정했다면 새 터미널에서 `bun <홈>/app/packages/daemon/src/start.ts --restart` 를 실행합니다.

- `AI_TALK_PORT` 를 직접 설정하지 않으면 Named Tunnel 을 쓸 때 ai-talk 이 `127.0.0.1:43100` 에 붙습니다. 포트를 바꾸면 Cloudflare Public Hostname 의 Service URL 포트도 같이 바꾸세요.
- `AI_TALK_TUNNEL_TOKEN` 과 `AI_TALK_PUBLIC_URL` 이 둘 다 있을 때만 Named Tunnel 을 쓰고, 둘 다 없으면 지금처럼 Quick Tunnel 입니다. 한쪽만 있거나 주소가 `https://` 가 아니면 연결을 열 때 설정 오류로 알려 줍니다.
- 여러 친구·사용자가 각자 자기 도메인으로 터널과 1단계 서브도메인을 따로 만들면 **Cloudflare 계정을 서로 공유하지 않고** 각자 쓸 수 있습니다.

### 컴퓨터가 여러 대일 때

**컴퓨터 한 대 = 터널 하나 = 토큰 하나 = 주소 하나.** 두 컴퓨터가 같은 토큰을 쓰면 Cloudflare 가 요청을 아무 컴퓨터로나 보내서 연결이 깨진다.

1. 대시보드 **Networks → Tunnels → Create a tunnel** → **Cloudflared**. 이름은 첫 번째 컴퓨터용으로(예: `pc1`).
2. 그 터널의 `--token` 값을 복사한다.
3. 같은 터널에 **Public Hostname** 을 추가한다: 서브도메인 `pc1`, 내 도메인, Service `http://127.0.0.1:43100` → `https://pc1.example.com`.
4. 첫 번째 컴퓨터에서 `setup.ps1` 또는 `scripts/set-named-tunnel.*` 로 이 토큰과 주소를 저장한다.
5. 두 번째 컴퓨터용으로 **터널을 새로 만들고**(예: `pc2`), 그 컴퓨터에서 2~4번을 새 토큰과 `https://pc2.example.com` 으로 되풀이한다.

도메인은 하나면 되고, 포트는 모든 컴퓨터가 `43100` 이어도 된다. 한 컴퓨터의 여러 채팅방은 터널 하나로 충분하다.

## 6. 환경 변수

백그라운드 프로그램이 **시작할 때** 읽는다. 값을 바꾸면 새 터미널에서 `bun <홈>/app/packages/daemon/src/start.ts --restart` 를 실행한다(연결이 끊긴다).

| 변수 | 기본값 | 설명 |
|---|---|---|
| `AI_TALK_HOME` | `~/.ai-talk-to-assistant-mcp` / `%LOCALAPPDATA%\ai-talk-to-assistant-mcp` | 기준 홈(`app/`, `bin/`) |
| `CLOUDFLARED_PATH` | (없음) | cloudflared 실행 파일 직접 지정 |
| `AI_TALK_CLOUDFLARED_BINARY` | (없음) | 어댑터가 쓸 cloudflared 실행 파일(다른 설정보다 우선) |
| `AI_TALK_CLOUDFLARED_AUTO_INSTALL` | `1` | `0` 이면 자동 다운로드 안 함 |
| `AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED` | (없음) | `1` 이면 SHA-256 을 못 구해도 설치(권장 안 함) |
| `AI_TALK_LANG` | 시스템 로캘 | 안내문 언어 `ko` / `en` |
| `AI_TALK_TUNNEL_TOKEN` | (없음) | Cloudflare Named Tunnel 토큰. `AI_TALK_PUBLIC_URL` 과 둘 다 있으면 Quick Tunnel 대신 Named Tunnel 을 씀 |
| `AI_TALK_PUBLIC_URL` | (없음) | Named Tunnel 공개 주소(`https://…`). Cloudflare Public Hostname 이 `http://127.0.0.1:43100` 을 가리켜야 함 |
| `AI_TALK_PORT` | `0`(빈 포트), Named Tunnel 사용 시 `43100` | 로컬 127.0.0.1 HTTP 포트 (직접 지정하면 그 값을 씀) |
| `AI_TALK_CONTROL_PORT` | `43110` | 채팅방이 백그라운드 프로그램을 찾는 포트. 바꾸면 모든 에이전트를 다시 켜고, Codex 는 `register.ts codex` 를 다시 실행 |
| `AI_TALK_IDLE_MINUTES` | `30` | 연결된 채팅방이 없을 때 백그라운드 프로그램이 스스로 꺼지기까지의 시간(분) |
| `AI_TALK_MAX_WAIT` | `25`(최대 50) | `/events` 롱폴링 최대 초 |
| `AI_TALK_UPDATE_CHECK` | `1` | `0` 이면 새 버전을 확인하지 않음 |
| `AI_TALK_AUTO_UPDATE` | (없음) | `1` 이면 새 버전을 묻지 않고 뒤에서 설치한 뒤 다시 시작하라고 안내 |
| `AI_TALK_LOCAL` | (없음) | `1` 이면 항상 local 모드(터널 없음) |

## 7. 제거

ai-talk 을 쓰는 에이전트 세션을 모두 끝낸다. 제거 스크립트는 먼저 백그라운드 프로그램을 끄므로 열려 있던 연결은 끊긴다.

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
2. 설치 폴더 — 설치 표식(`app/packages/core/src/channel.ts` 와 `app/MANIFEST.txt`)이 있을 때만. 설치가 만들지 않은 파일이 있으면 `app/`, `runtime/`, `bin/cloudflared*` 만 지우고 나머지는 남긴다. 홈·드라이브 루트·심볼릭 링크/정션은 거부한다.
3. 예전 버전의 세션 힌트 폴더(`CLAUDE_PLUGIN_DATA` 또는 `~/.claude/channels/ai-talk`, `~/.claude/plugins/data/ai-talk-ai-talk-local` 의 `current-session`, `mailbox`).

- 입력을 받을 수 없는 환경에서는 `-Yes`/`--yes` 없이 아무것도 지우지 않는다.
- 다른 프로그램(예전 버전의 채널 서버, 브리지 등)이 파일을 잡고 있으면 무엇이 막는지 알리고 끝난다(다른 프로세스를 끝내지 않는다). 닫은 뒤 다시 실행한다.
- `AI_TALK_HOME` 을 바꿔 설치했다면 같은 값을 주고 실행한다. 프로젝트 범위(`.pi/mcp.json` 등)로 직접 등록한 것은 직접 지운다.
- Claude Code 가 복사해 둔 플러그인 캐시(`~/.claude/plugins/cache/ai-talk-local/`)는 Claude Code 가 나중에 스스로 정리한다.

스크립트 없이 하려면: `bun <홈>/app/packages/daemon/src/start.ts --stop` → `claude plugin uninstall ai-talk@ai-talk-local` → `claude plugin marketplace remove ai-talk-local` → `codex mcp remove ai-talk` → `pi mcp remove ai-talk` → 설치 폴더와 `~/.claude/channels/ai-talk` 삭제.

## 8. 문제 해결 / Troubleshooting

| 증상 / Symptom | 할 일 / What to do |
|---|---|
| `Port 43110 on this PC is used by another program` | 그 프로그램을 끈다. 끌 수 없으면 사용자 환경 변수 `AI_TALK_CONTROL_PORT` 에 빈 포트를 넣고, 새 터미널에서 `register.ts` 를 쓰는 에이전트마다 다시 실행한 뒤 에이전트를 모두 다시 켠다 / Close that program, or set the user variable `AI_TALK_CONTROL_PORT` to a free port, run `register.ts` again for each agent from a new terminal, then reopen the agents |
| 43100 포트가 사용 중 / Port 43100 is taken | 예전 버전 ai-talk 이 도는 채팅방이면 닫는다. 다른 프로그램이면 그것을 끄거나 `AI_TALK_PORT` 와 Cloudflare Public Hostname 포트를 함께 바꾼다 / Close chats that still run an older ai-talk; otherwise close that program, or change `AI_TALK_PORT` and the Public Hostname port together |
| Codex 에 도구가 없거나 연결 오류 / Codex has no ai-talk tools | `register.ts codex` 를 다시 실행하고 Codex 를 다시 켠다 / Run `register.ts codex` again and reopen Codex |
| Named Tunnel 이 됐다 안 됐다 함 / drops or works only sometimes | 다른 컴퓨터가 같은 토큰을 쓰는지 확인한다(5번 "컴퓨터가 여러 대일 때") / Check that no other computer uses the same token |

---

## English summary

Default home: `~/.ai-talk-to-assistant-mcp` (macOS/Linux) or `%LOCALAPPDATA%\ai-talk-to-assistant-mcp` (Windows),
override with `AI_TALK_HOME`. The installer puts the bundle in `app/` and `cloudflared` in `bin/`
(installed automatically when missing: official GitHub release asset, SHA-256 verified; override with `CLOUDFLARED_PATH`).
With `AI_TALK_AGENT=auto` (or `claude`, `codex`, `pi`) the installer also installs Bun when missing and registers ai-talk in that agent;
then tell the user the sentence printed under `TELL THE USER`. Agents that already have ai-talk are updated as well.
One background program per PC serves all chats (control port `127.0.0.1:43110`, Named Tunnel port `43100`). The first request to connect an assistant starts it, in any of the three agents, also after a reboot; nothing starts at login. It exits after 30 minutes without a connected chat (`AI_TALK_IDLE_MINUTES`). Claude Code and Codex run a tiny relay per chat (sh + curl); on Windows without Git Bash that relay is a Bun process per chat. By hand: `bun <home>/app/packages/daemon/src/start.ts` with `--stop`, `--restart` or `--refresh` (restart once no chat is connected). Settings are read when it starts. After updating from 0.5.1 or earlier, close Codex and open it again.
Several PCs: one tunnel, token and hostname per PC (`pc1.example.com`, `pc2.example.com`); the same token on two PCs breaks connections.
New versions are looked for when a chat starts and when an assistant is connected; update only after the user agreed in the chat (`AI_TALK_AUTO_UPDATE=1` skips the question, `AI_TALK_UPDATE_CHECK=0` turns the look off). Details: `docs/setup/`.
Uninstall: `app/uninstall.ps1` / `app/uninstall.sh` (`-DryRun` / `--dry-run` shows what would be removed). It stops the background program first.
Optional Named Tunnel (needs your own domain connected to Cloudflare; Cloudflare account, Named Tunnel and SSL are free, the domain costs ~$10–15/yr): fill `AI_TALK_TUNNEL_TOKEN` and `AI_TALK_PUBLIC_URL` at the top of `scripts/set-named-tunnel.ps1` / `.sh` and run it (Cloudflare Public Hostname -> `http://127.0.0.1:43100`). See section 5 above.

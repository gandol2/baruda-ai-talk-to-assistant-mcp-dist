# ai-talk-to-assistant-mcp

Let a remote AI assistant (Pickle, ChatGPT, Claude, …) send instructions into a local CLI coding
agent session — **Claude Code**, **Codex CLI** or **Pi Agent** — and read its answers.
No Tailscale account: the channel uses **Cloudflare Quick Tunnel** (`cloudflared` is downloaded
automatically on first use, SHA-256 verified).

한국어 안내: **[README.ko.md](README.ko.md)**

```
[assistant] ──https://<random>.trycloudflare.com + one-time code──▶ [ai-talk] ──▶ [Claude Code | Codex CLI | Pi Agent]
```

## Install (one time)

Default home, no admin rights: `~/.ai-talk-to-assistant-mcp/` (macOS/Linux) ·
`%LOCALAPPDATA%\ai-talk-to-assistant-mcp\` (Windows). Override with `AI_TALK_HOME`.
This creates `app/` (the bundle) and `bin/cloudflared(.exe)`.

- **macOS / Linux**
  ```sh
  curl -fsSL https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.sh | bash
  ```
- **Windows (PowerShell)**
  ```powershell
  irm https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/install.ps1 | iex
  ```

Claude Code plugin from the marketplace (2.1.275 or later, one step; type it inside Claude Code):

```
/plugin install ai-talk --marketplace gandol2/baruda-ai-talk-to-assistant-mcp-dist
```

That marketplace is registered as `ai-talk-local`, so the start command under "Daily use" is the same.

Manual install and details: [INSTALL.md](INSTALL.md). Public distribution repo:
https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist (source repo is private; the dist repo holds the runnable bundle only).

## Setup prompt for your LLM (paste once — no manual terminal needed)

Paste this directly into your **Claude Code**, **Codex CLI**, or **Pi Agent** session and approve the commands it asks to run:

```
Read INSTALL.md from https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist first,
and install ai-talk for my OS (skip install if already present).
Then read the matching guide in docs/setup/<claude-code|codex-cli|pi-agent>.md for this agent,
complete the setup and basic check, and give me just the one command to open the channel.
```

## Daily use

1. In the coding agent session, open the channel (Claude Code: `/ai-talk:on`). Claude Code only receives messages
   in an interactive session (not `-p`) started like this:
   ```sh
   claude --dangerously-load-development-channels plugin:ai-talk@ai-talk-local
   ```
2. Paste the invite (address + 4-digit code, 2 minutes, single use) to your assistant.
3. Work; the assistant talks to the session. Close with `/ai-talk:off` (or ask the assistant to disconnect).

Per-agent guides: [Claude Code](docs/setup/claude-code.md) · [Codex CLI](docs/setup/codex-cli.md) · [Pi Agent](docs/setup/pi-agent.md)

## Quick Tunnel notes

- Account-less `trycloudflare.com` URL; **changes every time the channel is opened** and works only while open.
- `cloudflared` is resolved as `CLOUDFLARED_PATH` → `PATH` → `~/.ai-talk-to-assistant-mcp/bin/` → auto-download
  from GitHub Releases (verified against the asset's SHA-256 digest).
- Text only (no files/images). Long polling (`/events?wait=25`), not SSE. No uptime guarantee; single edge connection.
- Security: closed until the user opens it; 4-digit single-use code (3 wrong tries void it); session token in memory only;
  the assistant cannot approve tools or open the channel. On Claude Code a hook also blocks common publishing commands
  (`git push`, PR/release/repo creation, GitHub API writes, package publish) in channel-started turns and asks you before
  issue/comment posts. It only catches common commands ([scope](docs/setup/claude-code.md)); the final defence is Claude Code's permission approval.

## More

- [INSTALL.md](INSTALL.md) — install & first run (LLM-readable)
- [PROTOCOL.md](PROTOCOL.md) — what the assistant reads at `/guide`
- [docs/sources.md](docs/sources.md) — documentation checked (Context7 + official docs)
- [LICENSE](LICENSE) · [NOTICE](NOTICE)

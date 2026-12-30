# Sources checked (2026-12-28)

Context7 was reachable in the build environment. Docs were pulled through
`GET https://context7.com/api/v1/search?query=…` and `GET https://context7.com/api/v2/context?libraryId=…&query=…&type=txt`,
and official pages / the GitHub Releases API were fetched directly.

| Platform | Context7 library | Official source | What was verified |
|---|---|---|---|
| Cloudflare cloudflared | `/cloudflare/cloudflared` | github.com/cloudflare/cloudflared (`cmd/cloudflared/tunnel/cmd.go`, `quick_tunnel.go`, `connection.go`), GitHub Releases API | Quick Tunnel command `cloudflared tunnel --url http://127.0.0.1:<port>`; `--no-autoupdate`; URL printed on stderr as "Your quick Tunnel has been created! Visit it at …" followed by `https://<host>.trycloudflare.com`; a new subdomain every run; single connection (`ha-connections:1`); streaming responses (chunked / no Content-Length) flush immediately (`shouldFlush`). Release assets (tag 2026.12.2): `cloudflared-linux-amd64`, `cloudflared-linux-arm64`, `cloudflared-windows-amd64.exe`, `cloudflared-darwin-amd64.tgz`, `cloudflared-darwin-arm64.tgz`; no windows-arm64 asset. |
| Claude Code channels/plugins | `/websites/code_claude_en_plugins`, `/anthropics/claude-plugins-official` | code.claude.com/docs/en/channels-reference.md, hooks.md, plugin-marketplaces.md, plugins/install.md, plugins/manifest-reference.md | `capabilities.experimental['claude/channel'] = {}`; `notifications/claude/channel {content, meta}` with identifier-only meta keys; `notifications/claude/channel/permission_request {request_id, tool_name, description, input_preview}`; verdict method `notifications/claude/channel/permission` (never sent by ai-talk); dev flag `claude --dangerously-load-development-channels plugin:<name>@<marketplace>`; `claude plugin validate`, `claude plugin marketplace add ./path`, `claude plugin install <plugin>@<marketplace>`; `hooks.json` `{"hooks": {…}}`; PreToolUse output `hookSpecificOutput.permissionDecision`; hook stdin `session_id`, `transcript_path`, `tool_name`, `tool_input`. Transcript `custom-title` and `origin.kind` are **undocumented internals** (kept from claude-talk-to-assistant-mcp). |
| Codex CLI | `/openai/codex` | github.com/openai/codex `codex-rs/app-server/README.md`, `app-server-protocol/src/protocol/v2/*.rs`, `config/src/mcp_types.rs`, `exec/src/cli.rs` | `codex app-server`: JSON-RPC 2.0 over stdio JSONL without the `jsonrpc` field; `initialize {clientInfo, capabilities:{experimentalApi:true}}` → `initialized`; `thread/start {cwd?, model?, approvalPolicy?, sandbox?}` → `result.thread.id`; `thread/resume {threadId, excludeTurns:true, cwd?}`; `turn/start {threadId, input:[{type:"text", text}]}`; `turn/interrupt {threadId, turnId}`; notifications `turn/started`, `item/started`, `item/completed {threadId, turnId, item, completedAtMs}`, `item/agentMessage/delta`, `turn/completed {threadId, turn}`, `thread/name/updated` (field names of this one **not verified** — parsed defensively); `ThreadItem` agentMessage `{type:"agentMessage", id, text, phase}`; `[mcp_servers.<name>]` HTTP keys `url, http_headers, startup_timeout_sec, tool_timeout_sec, tools.<tool>.approval_mode` (checked again 2026-12-31; unknown keys are refused); `codex exec resume [SESSION_ID] [PROMPT]` (`--last`, `--all`, `--json`, `--ephemeral`). |
| Pi Agent | `/earendil-works/pi` | docs.earendil.com/pi (RPC mode, CLI integration), github.com/earendil-works/pi `packages/coding-agent/docs/{rpc-commands,json,mcp,cli}.md` | `pi --mode rpc` JSONL; prompt command `{id, type:"prompt", message, streamingBehavior?}` → response `{id, type:"response", command, success, data:{disposition}}`; `get_state` → `{sessionId, sessionName?, sessionFile, …}`; `set_session_name`; events `message_update` (`assistantMessageEvent.text_delta{delta}` / `text_end{content}`), `message_end {message}` (authoritative), `agent_end`, `agent_settled`; shutdown by closing stdin or SIGTERM; `mcp.json` `mcpServers` stdio shape `{command, args, env, cwd}`; `pi mcp add <server> [--local] -- <command> [args]`. |

## Checksum finding (cloudflared)

- Each GitHub release asset carries `digest: "sha256:<hex>"` in the Releases API metadata. For
  `cloudflared-linux-amd64` and `cloudflared-darwin-arm64.tgz` the digest matched the downloaded bytes
  (linux-amd64 `758796d8…`, darwin-arm64 `9a01239d…`).
- The "SHA256 Checksums" block in the release **notes body** was stale for `cloudflared-darwin-arm64.tgz`
  (body listed `fc141a98…` while the actual asset is `9a01239d…`). ai-talk therefore verifies against the
  API asset `digest` first and only falls back to the release-notes block; with neither, installation is refused
  unless `AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED=1`.
- Live check in the Linux build workspace: `ensureCloudflared()` downloaded cloudflared 2026.12.2 (40,733,367 bytes),
  verified the digest, chmod 0755, and `--version` printed `cloudflared version 2026.12.2 (built 2026-12-17-17:19 UTC)`.
  Real `cloudflared tunnel --url …` printed a `https://…trycloudflare.com` URL that `QuickTunnel` parsed, and `stop()`
  made cloudflared log "Initiating graceful shutdown due to signal terminated". Reaching that public URL from inside the
  sandbox failed (outbound edge connection) — needs verification on the user's PC.

## Not verified live (needs the user's PC)

- `cloudflared`: real end-to-end reachability of the public trycloudflare URL from the internet; Windows `taskkill` fallback.
- `claude`: real Claude Code session with `/ai-talk:on`, dev-channel consent dialog, permission notifications, `/resume` session hint.
- `codex`: real `codex app-server` handshake/turn flow and `[mcp_servers.ai-talk]` in `~/.codex/config.toml`.
- `pi`: real `pi --mode rpc` prompt/`agent_settled` flow and `mcp.json` registration.

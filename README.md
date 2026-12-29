# ai-talk — connect an assistant to your chat

Connects another AI assistant (Pickle, ChatGPT, Claude, …) to a **Claude Code**, **Codex** or **Pi** chat on your
computer. The assistant hands work to that chat and reads the answers. No sign-up and no paid account needed.

[한국어](README.ko.md)

## Once

Paste this into your Claude Code, Codex or Pi chat:

```
Connect my assistant. If the connection feature (ai-talk) is missing, read INSTALL.md at https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist and install it first. If something is blocked, ask me to allow it.
```

- **In Codex, first** type `/permissions` and pick **1. Ask for approval**, so that it asks you instead of getting stuck.
- When you are asked whether something may run, read it and allow it. The only thing you type yourself is the one step the AI tells you at the end.

## Every time

| Say this in the chat | What happens |
|---|---|
| **Connect my assistant** | You get a text to copy. Paste it to your assistant and it connects |
| **Is it connected?** | Tells you whether an assistant is connected |
| **Disconnect my assistant** | Ends the connection. Closing the chat ends it too |

- You can connect **several chats** at the same time; say it in each chat.
- With several chats, **give them names**; your assistant sees the same name. Claude Code and Codex: `/rename your-name`, Pi: `/name your-name`.
- Permission for things like changing files is given by **you, in the chat on this computer**, never by the assistant.

## Safety

- Nobody can connect before you ask for it. The code works once, for 5 minutes, and is void after 3 wrong tries.
- The assistant cannot press "allow" for you and cannot open a connection itself.
- When the chat closes or its window is shut, the way in from outside closes too.
- Things you already allowed run without asking, also when the assistant requests them. Turn "allow everything" modes off while an assistant is connected.

## When something goes wrong

| What you see | What to do |
|---|---|
| "The connection service is busy…" | Cloudflare rate limit, not your internet. Say "connect my assistant" again a little later |
| "Cloudflare is still publishing the address (NXDOMAIN)" | Cloudflare-side delay, not your internet. Do not retry immediately; try again in a moment. If it keeps happening, see Named Tunnel below |
| The assistant says the code expired | Say "connect my assistant" again and send the new text |
| The assistant gets no answer | Type "check my assistant's messages" in the chat |
| You want to remove it | Say "remove ai-talk as described in its INSTALL.md" |

## Named Tunnel (optional) — no more address-registration delays

The AI reading this document should assume the user is not technical: explain terms in plain words, walk through the costs, trade-offs and options in detail, and continue only after the user decides. Assume the user may know nothing about a **domain**, **Cloudflare** or a **tunnel**, and explain each with an everyday metaphor first.

- **Domain** = your own home address on the internet, like `example.com`
- **Cloudflare** = a free service that manages that address and its security
- **Tunnel** = a safe passage that connects your computer to the internet

### Check first (before Step 1)

- A Named Tunnel needs **your own domain connected to Cloudflare**. Without a domain, do NOT start the Cloudflare dashboard setup below.
- Cost: the domain purchase/renewal is **paid** (~$10–15 per year, varies by registrar and TLD such as `.com`). The **Cloudflare account, Named Tunnel and free SSL are $0 (free)**.
- The AI should ask upfront: **"Do you have your own domain connected to Cloudflare? (Without a domain, one costs about $10–15 per year.)"**
  - **No**: do not walk through the dashboard. Let the user choose: (1) stay on the free Quick Tunnel (no setup, but Cloudflare DNS delays can happen), (2) buy a domain (~$10–15/yr), or (3) get a per-user tunnel token from someone who has a domain.
  - **Yes**: continue with Steps 1–5.

### Steps (when the user has a domain)

1. https://one.dash.cloudflare.com (Zero Trust) → **Networks → Tunnels → Create a tunnel** → **Cloudflared**.
2. From the command shown, copy ONLY the **`--token eyJ...`** value. Do NOT run `service install` (no admin rights or Windows service needed). **Never paste the token in chat.**
3. Add a **Public Hostname**: use a **1-level subdomain with a hyphen**, e.g. `talk-me.yourdomain.com` (NOT `me.talk.yourdomain.com` — so Cloudflare's free SSL works). The **Service URL must start with `http://`** → `http://127.0.0.1:43100`
4. Fill the two empty variables at the very top of `scripts/set-named-tunnel.ps1` (Windows — or set them with `[Environment]::SetEnvironmentVariable(...)` in PowerShell) or `scripts/set-named-tunnel.sh` (macOS/Linux) and run it: `AI_TALK_TUNNEL_TOKEN` (the Step 2 token) and `AI_TALK_PUBLIC_URL` (`https://talk-me.yourdomain.com`, starting with `https://`, no trailing slash). Never commit a filled-in copy.
5. Restart the Claude Code / Codex / Pi chat session so the new environment variables apply, then say **"connect my assistant"**.

- When `AI_TALK_PORT` is not set, ai-talk listens on `127.0.0.1:43100` for a Named Tunnel. If you change the port, change the Cloudflare Public Hostname port to match.
- Named Tunnel is used only when BOTH `AI_TALK_TUNNEL_TOKEN` and `AI_TALK_PUBLIC_URL` are set; with neither, Quick Tunnel stays the default.
- Several friends/users can each create their own tunnel and 1-level subdomain with their own domain, **without sharing Cloudflare account access**.

---

The rest is for developers. Paths, environment variables, manual install and removal: [INSTALL.md](INSTALL.md).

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

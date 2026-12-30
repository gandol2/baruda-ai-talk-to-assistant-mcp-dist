# ai-talk — connect an assistant to your chat

Connects another AI assistant (Pickle, ChatGPT, Claude, …) to a **Claude Code**, **Codex** or **Pi** chat on your
computer. The assistant hands work to that chat and reads the answers. No sign-up and no paid account needed.

[한국어](README.ko.md)

## Once

Open a Windows PowerShell window and paste this one line. This single file installs, updates and sets the tunnel key.

```powershell
irm https://raw.githubusercontent.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/main/setup.ps1 -OutFile setup.ps1; powershell -NoProfile -ExecutionPolicy Bypass -File .\setup.ps1
```

- Answer the questions and it does the rest. The agent to attach is **auto**: it finds Claude Code, Codex and Pi installed on this computer and registers whichever are there.
- It first asks whether to use a Cloudflare Named Tunnel. **If you have no domain or tunnel, just press Enter** for the free default (Quick Tunnel).
- With a Named Tunnel it asks for the tunnel token and public address. The token is **not shown** while you type and is stored only in this computer's user settings.
- Run the **same file again** later: it shows the current settings and asks whether to change them. Add `-Quick` to go back to the free default.

To give the values on one command line:

```powershell
.\setup.ps1 -Token "eyJ..." -Url "https://talk-me.example.com"
.\setup.ps1 -Agent codex      # auto (default) | claude | codex | pi
```

## Every time

| Say this in the chat | What happens |
|---|---|
| **Connect my assistant** | You get a text to copy. Paste it to your assistant and it connects |
| **Is it connected?** | Tells you whether an assistant is connected |
| **Disconnect my assistant** | Ends the connection. Closing the chat ends it too |

- You can connect **several chats** at the same time; say it in each chat.
- With several chats, **give them names**; your assistant sees the same name. Claude Code and Codex: `/rename your-name`, Pi: `/name your-name`.
- Permission for things like changing files is given by **you, in the chat on this computer**, never by the assistant.

## After installing, say this in the chat

When setup is done, **open a new** Claude Code, Codex or Pi chat and say:

| Situation | Say this in the chat | The AI should answer |
|---|---|---|
| **Named Tunnel set up** | Connect my assistant | "You are connected now" and shows the text to send to the assistant. The address never changes, so it connects right away |
| **Default connection, no Named Tunnel** | Connect my assistant | Creates a fresh temporary address, waits until it connects, then gives the text for the assistant. It says "this address changes every time you connect" |
| **Connection is delayed** | It is not connected yet. What should I do? | "Cloudflare is still publishing the address, so it is not your internet. Do not retry immediately; say 'connect my assistant' again in a moment" |
| The assistant says the code expired | The code expired | Ask it to say "connect my assistant" again and send the new text to the assistant |

- To change the tunnel key or address, **run setup.ps1 again**: it shows the current settings and asks whether to change them.
- Asking the AI to install it (the [INSTALL.md](INSTALL.md) route) still works the same way.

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
4. On Windows, **run setup.ps1 again**, choose to change, then enter the Step 2 token and `https://talk-me.yourdomain.com` (no trailing slash); on one line: `.\setup.ps1 -Token "<Step 2 token>" -Url "https://talk-me.yourdomain.com"`. On macOS/Linux use `scripts/set-named-tunnel.sh`. Never commit a filled-in copy.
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

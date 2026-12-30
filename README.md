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
| **Disconnect my assistant** | Ends the connection. Closing the chat or clearing it (`/clear`, in Pi `/new`) ends it too |

- You can connect **several chats** at the same time, each with its own assistant, also with a Named Tunnel; say it in each chat.
- **Several computers?** With a Named Tunnel every computer needs its own tunnel and address: [Several computers](#several-computers).
- With several chats, **give them names**; your assistant sees the same name. Claude Code and Codex: `/rename your-name`, Pi: `/name your-name`.
- Permission for things like changing files is given by **you, in the chat on this computer**, never by the assistant.

## How it works

One small ai-talk program runs in the background on your computer, and all your chats share it.

- It starts by itself the first time you ask to connect an assistant, in Claude Code, Codex or Pi, also after a restart of the computer. Nothing runs at login, and no administrator rights are needed.
- It closes by itself when no chat has been connected for 30 minutes. The next request starts it again.
- The way in from outside is open only while a chat is connected.
- It uses two ports that only this computer can reach: `43110` for your chats, and `43100` for a Named Tunnel (a free port otherwise).

### Updating from 0.5.1 or earlier

- Run the setup or the update as before. It updates every agent that is already connected to ai-talk, not just one.
- **Close Codex and open it again.** In open Claude Code chats type `/reload-plugins`, in Pi `/reload`. Older chats keep the old version, and possibly port 43100, until then.
- The first start after the update can take a moment longer.
- Later updates wait until no chat is connected, so they do not cut a connection.

## After installing, say this in the chat

When setup is done, **open a new** Claude Code, Codex or Pi chat and say:

| Situation | Say this in the chat | The AI should answer |
|---|---|---|
| **Named Tunnel set up** | Connect my assistant | "You are connected now" and shows the text to send to the assistant. The address never changes, so it connects right away |
| **Default connection, no Named Tunnel** | Connect my assistant | Creates a fresh temporary address, waits until it connects, then gives the text for the assistant. It says that this address changes |
| **Connection is delayed** | It is not connected yet. What should I do? | "Cloudflare is still publishing the address, so it is not your internet. Do not retry immediately; say 'connect my assistant' again in a moment" |
| The assistant says the code expired | The code expired | Ask it to say "connect my assistant" again and send the new text to the assistant |

- To change the tunnel key or address, **run setup.ps1 again**: it shows the current settings and asks whether to change them. ai-talk is then restarted, which ends open connections.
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
| "Port 43110 on this PC is used by another program" | Close that program, or see [ports](INSTALL.md#8-문제-해결--troubleshooting) |
| Port 43100 is in use | Usually a chat that still runs an older ai-talk: close that chat. Otherwise close the program the message names |
| Codex does not have the ai-talk tools | Close Codex and open it again. If that does not help, run the setup again |
| A Named Tunnel connects only sometimes, or drops | The same tunnel token is used on two computers. See [Several computers](#several-computers) |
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
5. The script restarts ai-talk with the new values (open connections end). Say **"connect my assistant"** in the chat.

- When `AI_TALK_PORT` is not set, ai-talk listens on `127.0.0.1:43100` for a Named Tunnel. If you change the port, change the Cloudflare Public Hostname port to match.
- Named Tunnel is used only when BOTH `AI_TALK_TUNNEL_TOKEN` and `AI_TALK_PUBLIC_URL` are set; with neither, Quick Tunnel stays the default.
- Several friends/users can each create their own tunnel and 1-level subdomain with their own domain, **without sharing Cloudflare account access**.

### Several computers

**One computer = one tunnel = one token = one address.** If two computers use the same token, Cloudflare sends each request to either of them and connections break.

For example, with `pc1.example.com` for the first computer and `pc2.example.com` for the second:

1. In the Cloudflare dashboard go to **Networks → Tunnels → Create a tunnel** → **Cloudflared** and name it after the first computer, e.g. `pc1`.
2. Copy that tunnel's `--token` value.
3. Add a **Public Hostname** to the same tunnel: subdomain `pc1`, your domain, service `http://127.0.0.1:43100`.
4. On the first computer run `setup.ps1` (macOS/Linux: `scripts/set-named-tunnel.sh`) with this token and `https://pc1.example.com`.
5. For the second computer **create another tunnel** (`pc2`) and repeat steps 2–4 there with its own token and `https://pc2.example.com`.

The port is `43100` on every computer; that is fine. One domain is enough for all of them. Without a Named Tunnel there is nothing to do.

---

The rest is for developers. Paths, environment variables, manual install and removal: [INSTALL.md](INSTALL.md).

## Quick Tunnel notes

- Account-less `trycloudflare.com` URL. All connected chats share one tunnel; it closes with the last connection and the **next one gets a new address**.
- `cloudflared` is resolved as `CLOUDFLARED_PATH` → `PATH` → `~/.ai-talk-to-assistant-mcp/bin/` → auto-download
  from GitHub Releases (verified against the asset's SHA-256 digest).
- Text only (no files/images). Long polling (`/events?wait=25`), not SSE. No uptime guarantee; single edge connection.
- Security: closed until the user opens it; 4-digit single-use code (3 wrong tries void it); session token in memory only;
  the assistant cannot approve tools or open the channel. The background program accepts requests from this computer only and refuses web pages. On Claude Code a hook also blocks common publishing commands
  (`git push`, PR/release/repo creation, GitHub API writes, package publish) in channel-started turns and asks you before
  issue/comment posts. It only catches common commands ([scope](docs/setup/claude-code.md)); the final defence is Claude Code's permission approval.

## More

- [INSTALL.md](INSTALL.md) — install & first run (LLM-readable)
- [PROTOCOL.md](PROTOCOL.md) — what the assistant reads at `/guide`
- [docs/sources.md](docs/sources.md) — documentation checked (Context7 + official docs)
- [LICENSE](LICENSE) · [NOTICE](NOTICE)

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
| "The connection service is busy…" | Say "connect my assistant" again a little later |
| The assistant says the code expired | Say "connect my assistant" again and send the new text |
| The assistant gets no answer | Type "check my assistant's messages" in the chat |
| You want to remove it | Say "remove ai-talk as described in its INSTALL.md" |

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

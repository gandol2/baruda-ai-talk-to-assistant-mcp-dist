---
name: off
description: Close the ai-talk channel for this session so the assistant can no longer reach it.
disable-model-invocation: true
---

# /ai-talk:off — close the channel

Call the ai-talk server's `channel_off` tool and report the result in one line, in the
user's language. The session token is revoked and the Cloudflare Quick Tunnel is stopped.
Reopen with `/ai-talk:on`.

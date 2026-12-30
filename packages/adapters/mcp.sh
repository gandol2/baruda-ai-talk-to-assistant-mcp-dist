#!/bin/sh
# The MCP server Claude Code and Codex start for every chat: a small relay to the one ai-talk program of this
# PC. It answers the handshake by itself and starts that program only when a tool is used, so a chat without
# an assistant costs next to nothing. mcp.ts does the same for a PC without Git Bash.
# Usage: mcp.sh claude|codex [path of bun]

# In functions, so that an update that overwrites this file does not disturb a running relay.
main() {
  kind=$1
  dir=${0%/*}
  PATH=$PATH:/usr/bin:/bin:$HOME/.bun/bin
  bun=bun
  if [ -x "$2" ]; then bun=$2; fi
  # Codex does not hand on OS, but every Windows program has SYSTEMROOT.
  if [ -n "$AI_TALK_HOME" ]; then home=$AI_TALK_HOME
  elif [ -n "$SYSTEMROOT" ]; then home=$LOCALAPPDATA/ai-talk-to-assistant-mcp
  else home=$HOME/.ai-talk-to-assistant-mcp
  fi
  run=$home/runtime
  self=$$
  if [ -r "/proc/$$/winpid" ]; then read -r self <"/proc/$$/winpid"; fi
  mkdir -p "$run" 2>/dev/null
  lock=$run/relay-$self.lock
  rmdir "$lock" 2>/dev/null

  while IFS= read -r line; do
    case $line in
      *'"method":"tools/call"'*) call & ;;
      *'"method":"notifications/cancelled"'*) if [ -f "$run/daemon.pid" ]; then post & fi ;;
      *'"method":"notifications/'*) ;;
      *'"method":"initialize"'*)
        case $line in
          *'"protocolVersion":"2024-11-05"'*) version=2024-11-05 ;;
          *'"protocolVersion":"2025-03-26"'*) version=2025-03-26 ;;
          *'"protocolVersion":"2025-06-18"'*) version=2025-06-18 ;;
          *) version=2025-11-25 ;;
        esac
        if known init; then answer '"result":{"protocolVersion":"'$version'",'"$text"; else answer "$broken"; fi
        ;;
      *'"method":"tools/list"'*) if known tools; then answer "\"result\":$text"; else answer "$broken"; fi ;;
      *'"method":"ping"'*) answer '"result":{}' ;;
      *'"method":'*) answer '"error":{"code":-32601,"message":"method not found"}' ;;
    esac
  done
}

broken='"error":{"code":-32603,"message":"ai-talk could not be started on this computer"}'

# Sets $text to what the program left for us to say. Only the first chat after an installation has to start it.
known() {
  [ -s "$run/mcp-$kind.$1" ] || start
  text=
  [ -s "$run/mcp-$kind.$1" ] && IFS= read -r text <"$run/mcp-$kind.$1"
  [ -n "$text" ]
}

# $why: what went wrong, safe inside a JSON string.
start() {
  why=$("$bun" "$dir/../daemon/src/start.ts" </dev/null 2>&1 | tr '"\\\r\n\t' "'/   ")
}

# Sends $line to the program; its answer is in $out.
post() {
  out=$(printf '%s' "$line" |
    curl -sf --noproxy '*' --max-time 900 -H "@$run/control.header" -H "x-ai-talk-child: $self" -H "x-ai-talk-codex-home: $AI_TALK_CODEX_HOME" \
      -H 'content-type: application/json' --data-binary @- "http://127.0.0.1:${AI_TALK_CONTROL_PORT:-43110}/mcp/$kind" 2>/dev/null)
}

call() {
  why=
  [ -f "$run/daemon.pid" ] || start
  post
  code=$?
  # Nobody is listening, so nobody got the call. A call that was cut is not repeated: it may have had its effect.
  if [ $code = 7 ]; then
    start
    post
    code=$?
  fi
  if [ $code = 0 ] && [ -n "$out" ]; then say "$out"
  else answer '"result":{"isError":true,"content":[{"type":"text","text":"The ai-talk background program on this computer did not answer. '"$why"' Tell the user in plain words, and try once more only when they ask."}]}'
  fi
}

# Answers the request in $line. Codex writes the id near the start, Claude Code at the end; between them may be other ids.
answer() {
  ids=$(printf '%s\n' "$line" | grep -o '"id":[^,}]*')
  [ -n "$ids" ] || return 0
  case $line in
    '{"id":'* | '{"jsonrpc":"2.0","id":'*) id=$(printf '%s\n' "$ids" | head -n 1) ;;
    *) id=$(printf '%s\n' "$ids" | tail -n 1) ;;
  esac
  say "{\"jsonrpc\":\"2.0\",$id,$1}"
}

# One line at a time: two long answers at once would mix.
say() {
  tries=0
  until mkdir "$lock" 2>/dev/null || [ $tries = 50 ]; do
    tries=$((tries + 1))
    sleep 0.1
  done
  printf '%s\n' "$1"
  rmdir "$lock" 2>/dev/null
}

main "$@"; exit

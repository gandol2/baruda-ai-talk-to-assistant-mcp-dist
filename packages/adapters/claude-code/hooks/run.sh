#!/bin/sh
# Claude Code hooks: pass the event to the resident ai-talk program with curl, so that no Bun process
# waits in every chat. While that program is not running there is nothing to pass on, and only the guard has
# work to do. Usage: run.sh start|guard|wait|ask|end
name=$1
dir=${0%/*}
input=$(cat)

if [ -n "$AI_TALK_HOME" ]; then home=$AI_TALK_HOME
elif [ "$OS" = Windows_NT ]; then home=$LOCALAPPDATA/ai-talk-to-assistant-mcp
else home=$HOME/.ai-talk-to-assistant-mcp
fi
marker=$home/runtime/daemon.pid
pid=
if [ -f "$marker" ]; then read -r pid <"$marker"; fi

# First line: the project folder. $1: longest time in seconds; the rest goes to curl.
call() {
  limit=$1
  shift
  printf '%s\n%s' "$CLAUDE_PROJECT_DIR" "$input" |
    curl -sf --noproxy '*' --max-time "$limit" -H "@$home/runtime/control.header" -H 'content-type: text/plain' \
      --data-binary @- "$@" "http://127.0.0.1:${AI_TALK_CONTROL_PORT:-43110}/claude/$name" 2>/dev/null
}
# The marker of a program that did not end by itself (a crash, the computer was turned off) would slow every
# hook down. Not when a new one has started meanwhile.
forget() {
  now=
  if [ -f "$marker" ]; then read -r now <"$marker"; fi
  if [ "$now" = "$pid" ]; then rm -f "$marker"; fi
}

case $name in
  guard)
    if [ -n "$pid" ]; then
      out=$(call 10) && { printf '%s' "$out"; exit 0; }
      [ $? = 7 ] && forget
    fi
    # The program has to know which chat an ai-talk tool is called from.
    case $input in
      *'"tool_name":"mcp__'*ai-talk__*)
        bun "$dir/../../../daemon/src/start.ts" >/dev/null 2>&1 && out=$(call 10) && { printf '%s' "$out"; exit 0; }
        ;;
    esac
    printf '%s' "$input" | bun "$dir/guard.ts"
    exit
    ;;
esac

[ -n "$pid" ] || exit 0
case $name in
  start)
    call 8
    if [ $? = 7 ]; then forget; fi
    exit 0
    ;;
  wait)
    while :; do
      out=$(call 70 -w '\n%{http_code}') || exit 0
      code=${out##*
}
      case $code in
        202) ;;
        200)
          printf '%s' "${out%?"$code"}" >&2
          exit 2
          ;;
        *) exit 0 ;;
      esac
    done
    ;;
  *)
    call 8 >/dev/null
    exit 0
    ;;
esac

#!/bin/sh
# ai-talk-to-assistant-mcp uninstaller (macOS / Linux)
#   sh uninstall.sh [--dry-run] [--yes]
# Stops the ai-talk background program first.
# Removes: the Claude Code plugin + marketplace, the Pi extension, the Codex / Pi "ai-talk" MCP registrations (through each
# CLI's own remove command; config files are never edited here), the install folder and the session hint files.
# Exit codes: 0 done, 1 refused or something could not be removed, 2 not confirmed, 3 files are in use.
set -eu

say() { printf 'ai-talk: %s\n' "$*"; }
line() { printf '  %s\n' "$*"; }
refuse() { say "refusing to uninstall: $*"; say "nothing was removed."; exit 1; }
is_empty_dir() { [ -d "$1" ] && [ -z "$(ls -A "$1" 2>/dev/null)" ]; }

# Everything runs inside main so the whole script is read before it may delete itself.
main() {
  dry_run=0
  yes=0
  for arg in "$@"; do
    case "$arg" in
      --dry-run) dry_run=1 ;;
      --yes) yes=1 ;;
      *) say "usage: sh uninstall.sh [--dry-run] [--yes]"; exit 1 ;;
    esac
  done
  case "$(uname -s)" in
    Linux|Darwin) ;;
    *) refuse "unsupported OS (use uninstall.ps1 on Windows)" ;;
  esac

  # ---- install folder ----
  user_home="${HOME:-}"
  if [ -n "${AI_TALK_HOME:-}" ]; then home_dir="$AI_TALK_HOME"
  elif [ -n "$user_home" ]; then home_dir="$user_home/.ai-talk-to-assistant-mcp"
  else refuse "the install folder path is empty"
  fi
  case "$home_dir" in
    /*) ;;
    *) refuse "the install folder is not an absolute path: '$home_dir'" ;;
  esac
  while [ "${home_dir%/}" != "$home_dir" ]; do home_dir="${home_dir%/}"; done
  [ -n "$home_dir" ] || refuse "the install folder is the file system root"
  app_dir="$home_dir/app"
  bin_dir="$home_dir/bin"
  runtime_dir="$home_dir/runtime"
  for dir in "$home_dir" "$app_dir" "$bin_dir" "$runtime_dir"; do
    [ ! -L "$dir" ] || refuse "$dir is a symbolic link"
  done
  if [ -d "$home_dir" ]; then
    real_home="$(cd "$home_dir" && pwd -P)"
    case "$real_home" in /|//) refuse "the install folder is the file system root" ;; esac
    if [ -n "$user_home" ] && [ -d "$user_home" ]; then
      case "$(cd "$user_home" && pwd -P)/" in
        "$real_home/"*) refuse "the install folder is your home folder or contains it: $home_dir" ;;
      esac
    fi
  fi

  ours=0
  [ -f "$app_dir/packages/core/src/channel.ts" ] && [ -f "$app_dir/MANIFEST.txt" ] && ours=1
  empty_app=0
  is_empty_dir "$app_dir" && empty_app=1

  # ---- session hint folders (same path rules as session-hint.ts) ----
  config_dir="${CLAUDE_CONFIG_DIR:-${user_home:+$user_home/.claude}}"

  # ---- background program ----
  start_script="$app_dir/packages/daemon/src/start.ts"
  bun=""
  if [ "$ours" = 1 ]; then
    if command -v bun >/dev/null 2>&1; then bun="$(command -v bun)"
    elif [ -x "${BUN_INSTALL:-$user_home/.bun}/bin/bun" ]; then bun="${BUN_INSTALL:-$user_home/.bun}/bin/bun"
    fi
  fi

  # ---- plan ----
  if [ "$ours" = 1 ] && [ -f "$start_script" ]; then say "this will stop the ai-talk background program; open connections end."; fi
  say "this will remove:"
  plan_cli claude plugin uninstall ai-talk@ai-talk-local
  plan_cli claude plugin marketplace remove ai-talk-local
  plan_cli codex mcp remove ai-talk
  plan_cli pi mcp remove ai-talk
  plan_cli pi remove "$app_dir/packages/adapters/pi-agent"
  if [ "$ours" = 1 ]; then
    line "delete $app_dir"
    for f in "$bin_dir"/cloudflared*; do
      if [ -f "$f" ] || [ -L "$f" ]; then line "delete $f"; fi
    done
    if [ -d "$runtime_dir" ]; then line "delete $runtime_dir"; fi
    line "delete $home_dir  (only if nothing else is left in it)"
  elif [ "$empty_app" = 1 ]; then
    line "delete $app_dir  (empty)"
  elif [ -e "$home_dir" ]; then
    line "keep   $home_dir  (no ai-talk install marker: app/packages/core/src/channel.ts and app/MANIFEST.txt)"
  else
    line "none   $home_dir does not exist"
  fi
  each_hint_base show_hints

  if [ "$dry_run" = 1 ]; then say "dry run: nothing was removed."; exit 0; fi
  if [ "$yes" != 1 ]; then
    if [ ! -t 0 ]; then say "cannot ask for confirmation here; nothing was removed. Run again with --yes."; exit 2; fi
    printf 'Close ai-talk channels and agent sessions first. Remove the items above? [y/N] '
    answer=""
    read -r answer || answer=""
    case "$answer" in y|Y|yes|YES) ;; *) say "cancelled; nothing was removed."; exit 2 ;; esac
  fi
  cd /

  # ---- stop the background program, then see what else is running ----
  if [ -n "$bun" ] && [ -f "$start_script" ]; then
    if AI_TALK_HOME="$home_dir" "$bun" "$start_script" --stop </dev/null; then say "stopped the background program"
    else say "the background program could not be stopped"
    fi
  fi
  blockers=""
  # Helpers waiting for a message end by themselves once the program is gone.
  for wait in 1 1 1 0; do
    [ "$ours" = 1 ] || break
    blockers="$(ps -A -o pid= -o args= 2>/dev/null | AI_TALK_PREFIX="$home_dir/" awk -v me="$$" '
      index($0, ENVIRON["AI_TALK_PREFIX"]) && $1 != me && /(bun|node|cloudflared)/ && !/uninstall\.sh/ { print "PID " $1 "  " $2 }')" || blockers=""
    [ -n "$blockers" ] || break
    sleep "$wait"
  done
  if [ -n "$blockers" ]; then
    say "these processes are running from the install folder:"
    printf '%s\n' "$blockers" | sed 's/^/  /'
    say "close the agent sessions that use ai-talk, then run this again. Nothing was removed."
    exit 3
  fi

  # ---- registrations ----
  failed=0
  run_cli claude plugin uninstall ai-talk@ai-talk-local
  run_cli claude plugin marketplace remove ai-talk-local
  run_cli codex mcp remove ai-talk
  run_cli pi mcp remove ai-talk
  run_cli pi remove "$app_dir/packages/adapters/pi-agent"

  # ---- files ----
  stuck=0
  if [ "$ours" = 1 ]; then
    for f in "$bin_dir"/cloudflared*; do
      if [ -f "$f" ] || [ -L "$f" ]; then rm -f "$f" || stuck=1; fi
    done
    if [ -d "$runtime_dir" ]; then rm -rf "$runtime_dir" || stuck=1; fi
    # The markers (and these scripts) go last, so that a run that stops half way can simply be repeated.
    # find and rm never follow symbolic links.
    (cd "$app_dir" && find . ! -type d ! -path ./MANIFEST.txt ! -path ./packages/core/src/channel.ts \
      ! -path ./uninstall.sh ! -path ./uninstall.ps1 -exec rm -f {} +) || stuck=1
    if [ "$stuck" = 0 ]; then rm -rf "$app_dir" || stuck=1; fi
  elif [ "$empty_app" = 1 ]; then
    rmdir "$app_dir" || stuck=1
  fi
  if [ "$ours" = 1 ] || [ "$empty_app" = 1 ]; then
    if is_empty_dir "$bin_dir"; then rmdir "$bin_dir" || stuck=1; fi
    if is_empty_dir "$home_dir"; then rmdir "$home_dir" || stuck=1; fi
  fi
  each_hint_base remove_hints

  if [ "$stuck" != 0 ]; then
    say "some files could not be deleted (see above). Fix the cause, then run this again."
    exit 3
  fi
  if [ "$failed" != 0 ]; then say "finished, but the registrations above could not be removed; run those commands yourself."; exit 1; fi
  if [ -e "$home_dir" ]; then say "uninstalled. Left in place: $home_dir"; else say "uninstalled."; fi
}

plan_cli() {
  if command -v "$1" >/dev/null 2>&1; then line "run    $*"
  else line "skip   $*  ($1 CLI not found; remove it yourself if you registered it)"
  fi
}

run_cli() {
  command -v "$1" >/dev/null 2>&1 || return 0
  if output="$("$@" </dev/null 2>&1)"; then
    say "done: $*"
  elif printf '%s' "$output" | grep -qiE 'not found|not installed|not configured|does not exist|no matching package|no (global |project )?mcp server'; then
    say "was not registered: $*"
  else
    say "failed: $*"
    printf '%s\n' "$output" | sed 's/^/  /'
    failed=1
  fi
}

# $1 = function to call with (base folder, "1" when the empty base folder may be removed too)
each_hint_base() {
  if [ -n "${CLAUDE_PLUGIN_DATA:-}" ]; then "$1" "$CLAUDE_PLUGIN_DATA" 0; fi
  if [ -n "$config_dir" ]; then
    "$1" "$config_dir/channels/ai-talk" 1
    "$1" "$config_dir/plugins/data/ai-talk-ai-talk-local" 1
  fi
}

# Only files named like the hook writes them: 16 hex digits + .json
hint_name() {
  name="${1##*/}"
  stem="${name%.json}"
  [ "$name" != "$stem" ] && [ "${#stem}" = 16 ] || return 1
  case "$stem" in *[!0-9a-f]*) return 1 ;; esac
}

hint_dir_ok() { [ -d "$1/current-session" ] && [ ! -L "$1" ] && [ ! -L "$1/current-session" ]; }
mailbox_ok() { [ -d "$1/mailbox" ] && [ ! -L "$1" ] && [ ! -L "$1/mailbox" ]; }

# Files written by mailbox.ts: <session uuid>.json, .json.seen, .json.ask, .json.wait
remove_mailbox() {
  mailbox_ok "$1" || return 0
  for f in "$1"/mailbox/*-*-*-*-*.json "$1"/mailbox/*-*-*-*-*.json.*; do
    if [ -f "$f" ]; then rm -f "$f" || stuck=1; fi
  done
  if is_empty_dir "$1/mailbox"; then rmdir "$1/mailbox" || stuck=1; fi
}

show_hints() {
  if hint_dir_ok "$1"; then line "delete $1/current-session  (session hint files)"; fi
  if mailbox_ok "$1"; then line "delete $1/mailbox  (message notice files)"; fi
}

remove_hints() {
  remove_mailbox "$1"
  hint_dir_ok "$1" || return 0
  for f in "$1"/current-session/*.json; do
    if [ -f "$f" ] && hint_name "$f"; then rm -f "$f" || stuck=1; fi
  done
  if is_empty_dir "$1/current-session"; then rmdir "$1/current-session" || stuck=1; fi
  if [ "$2" = 1 ] && is_empty_dir "$1"; then rmdir "$1" || stuck=1; fi
}

main "$@"

#!/usr/bin/env bash
# ai-talk — Cloudflare Named Tunnel 환경 변수 설정 (macOS / Linux)
# [필수] 아래 두 값은 저장소에서 비어 있습니다. 실제 값을 여기에 채우세요. (값을 채운 사본을 커밋하지 마세요.)
AI_TALK_TUNNEL_TOKEN=""
AI_TALK_PUBLIC_URL=""
# (기본 포트: 43100 — Cloudflare Public Hostname 이 http://127.0.0.1:43100 을 가리켜야 합니다.)
#
# 사용법:
#   1) 바로 위 AI_TALK_TUNNEL_TOKEN, AI_TALK_PUBLIC_URL 두 값에 실제 값을 채웁니다.
#   2) bash scripts/set-named-tunnel.sh
#   3) Codex / Claude Code / Pi 를 새로 시작하면 적용됩니다.
#
# Cloudflare 대시보드 준비:
#   Zero Trust -> Networks -> Tunnels -> (터널 선택) -> Public Hostname
#     Service: http://127.0.0.1:43100
#   AI_TALK_PORT 를 직접 설정하지 않으면 Named Tunnel 을 쓸 때 ai-talk 이 127.0.0.1:43100 에
#   붙습니다. AI_TALK_PORT 를 직접 바꾸면 Cloudflare Public Hostname 의 포트도 같이 바꾸세요.
#   AI_TALK_TUNNEL_TOKEN 과 AI_TALK_PUBLIC_URL 이 둘 다 있을 때만 Quick Tunnel 대신 Named Tunnel 을 씁니다.

set -eu

START_MARK="# >>> ai-talk named tunnel >>>"
END_MARK="# <<< ai-talk named tunnel <<<"

die() {
  printf 'ai-talk set-named-tunnel: %s\n' "$1" >&2
  exit 1
}

mask_secret() {
  local value="$1"
  local len="${#value}"
  if [ "$len" -le 8 ]; then
    printf '****(%s chars)' "$len"
  else
    printf '%s…%s(%s chars)' "${value:0:4}" "${value: -4}" "$len"
  fi
}

token="$(printf '%s' "$AI_TALK_TUNNEL_TOKEN" | tr -d '[:space:]')"
public_url="$(printf '%s' "$AI_TALK_PUBLIC_URL" | tr -d '[:space:]')"

[ -n "$token" ] || die "AI_TALK_TUNNEL_TOKEN is empty. Fill it in at the top of this script first."
[ -n "$public_url" ] || die "AI_TALK_PUBLIC_URL is empty. Fill it in at the top of this script first."

case "$token" in
  *[!A-Za-z0-9._~+/=-]*) die "AI_TALK_TUNNEL_TOKEN contains unexpected characters." ;;
esac

# Normalize: drop trailing slashes, require https://
public_url="${public_url%/}"
while [ "$public_url" != "${public_url%/}" ]; do public_url="${public_url%/}"; done
case "$public_url" in
  https://*) ;;
  *) die "AI_TALK_PUBLIC_URL must start with https:// (got: $public_url)." ;;
esac
url_host="${public_url#https://}"
case "$url_host" in
  ""|*[!A-Za-z0-9._~/:@-]*) die "AI_TALK_PUBLIC_URL is not a valid https URL." ;;
esac

# Pick the shell profile to update.
profile="${AI_TALK_PROFILE:-}"
if [ -z "$profile" ]; then
  case "${SHELL:-}" in
    *zsh) profile="${ZDOTDIR:-$HOME}/.zshrc" ;;
    *bash)
      if [ "$(uname -s)" = "Darwin" ] && [ -f "$HOME/.bash_profile" ] && [ ! -f "$HOME/.bashrc" ]; then
        profile="$HOME/.bash_profile"
      else
        profile="$HOME/.bashrc"
      fi
      ;;
    *)
      if [ -f "$HOME/.profile" ]; then profile="$HOME/.profile"; else profile="$HOME/.bashrc"; fi
      ;;
  esac
fi
profile_dir="$(dirname "$profile")"
mkdir -p "$profile_dir"

tmp="$(mktemp "${profile}.ai-talk.XXXXXX")"
cleanup() { rm -f "$tmp"; }
trap cleanup EXIT

# Remove an earlier ai-talk block (if any) so the new values replace it.
if [ -f "$profile" ]; then
  awk -v start="$START_MARK" -v end="$END_MARK" '
    $0 == start { skip = 1; next }
    $0 == end { skip = 0; next }
    !skip { print }
  ' "$profile" > "$tmp"
else
  : > "$tmp"
fi

# Add a separating blank line if the file does not end with one.
if [ -s "$tmp" ] && [ -n "$(tail -c 1 "$tmp" 2>/dev/null || true)" ]; then
  printf '\n' >> "$tmp"
fi
{
  printf '%s\n' "$START_MARK"
  printf '# Managed by scripts/set-named-tunnel.sh. Re-run the script to change these values.\n'
  printf "export AI_TALK_TUNNEL_TOKEN='%s'\n" "$token"
  printf "export AI_TALK_PUBLIC_URL='%s'\n" "$public_url"
  printf '%s\n' "$END_MARK"
} >> "$tmp"

if [ -f "$profile" ]; then
  cp "$profile" "$profile.ai-talk.bak"
fi
cat "$tmp" > "$profile"

# Report without printing the full token.
printf 'ai-talk Named Tunnel saved.\n'
printf '  profile : %s\n' "$profile"
printf '  public  : %s\n' "$public_url"
printf '  token   : %s\n' "$(mask_secret "$token")"
printf '  port    : %s (AI_TALK_PORT is %s; default Named Tunnel port is 43100)\n' "$( [ -n "${AI_TALK_PORT:-}" ] && printf '%s' "$AI_TALK_PORT" || printf '43100' )" "$( [ -n "${AI_TALK_PORT:-}" ] && printf 'set' || printf 'not set' )"
printf '\nNext: open a new terminal (or: source "%s"), then restart Codex / Claude Code / Pi.\n' "$profile"
printf 'Cloudflare Public Hostname must point at http://127.0.0.1:43100 (or your AI_TALK_PORT).\n'

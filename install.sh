#!/bin/sh
# ai-talk-to-assistant-mcp installer (macOS / Linux)
#   - bundle       -> ${AI_TALK_HOME:-$HOME/.ai-talk-to-assistant-mcp}/app   (public dist repo)
#   - cloudflared  -> ${AI_TALK_HOME:-$HOME/.ai-talk-to-assistant-mcp}/bin/cloudflared
#                     (official GitHub Releases asset, SHA-256 verified; no admin rights)
# Dev options: AI_TALK_BUNDLE_FILE=<local .tar.gz> (skip download), AI_TALK_HOME=<dir>,
#              CLOUDFLARED_PATH=<binary> (skip cloudflared install), AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED=1
set -eu

DIST_TARBALL_URL="https://github.com/gandol2/baruda-ai-talk-to-assistant-mcp-dist/archive/refs/heads/main.tar.gz"
RELEASES_API="https://api.github.com/repos/cloudflare/cloudflared/releases/latest"

say() { printf '%s\n' "$*"; }
die() { printf 'ai-talk install: %s\n' "$*" >&2; exit 1; }

os="$(uname -s | tr '[:upper:]' '[:lower:]')"
arch="$(uname -m)"
case "$os" in
  linux|darwin) ;;
  *) die "unsupported OS: $os (use install.ps1 on Windows)" ;;
esac
case "$arch" in
  x86_64|amd64) cf_arch="amd64" ;;
  arm64|aarch64) cf_arch="arm64" ;;
  *) die "unsupported architecture: $arch" ;;
esac
if [ "$os" = "linux" ]; then
  cf_asset="cloudflared-linux-$cf_arch"
else
  cf_asset="cloudflared-darwin-$cf_arch.tgz"
fi

home_dir="${AI_TALK_HOME:-$HOME/.ai-talk-to-assistant-mcp}"
app_dir="$home_dir/app"
bin_dir="$home_dir/bin"
mkdir -p "$home_dir" "$bin_dir"

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/ai-talk-install.XXXXXX")"
trap 'rm -rf "$tmp_dir"' EXIT INT TERM

if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL "$1" -o "$2"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -qO "$2" "$1"; }
else
  die "curl or wget is required"
fi

# 1) bundle -> app/
say "ai-talk: installing bundle into $app_dir"
bundle="$tmp_dir/bundle.tar.gz"
if [ -n "${AI_TALK_BUNDLE_FILE:-}" ]; then
  [ -f "$AI_TALK_BUNDLE_FILE" ] || die "AI_TALK_BUNDLE_FILE not found: $AI_TALK_BUNDLE_FILE"
  cp "$AI_TALK_BUNDLE_FILE" "$bundle"
else
  fetch "$DIST_TARBALL_URL" "$bundle" || die "could not download bundle: $DIST_TARBALL_URL"
fi
mkdir -p "$tmp_dir/extract"
tar -xzf "$bundle" -C "$tmp_dir/extract" || die "could not extract bundle"
src_dir="$(find "$tmp_dir/extract" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
[ -n "$src_dir" ] || die "bundle is empty"
[ -f "$src_dir/packages/core/src/channel.ts" ] || die "unexpected bundle layout (missing packages/core/src/channel.ts)"
rm -rf "$app_dir"
mv "$src_dir" "$app_dir"

# 2) cloudflared -> bin/
cf_bin="$bin_dir/cloudflared"
if [ -n "${CLOUDFLARED_PATH:-}" ]; then
  say "ai-talk: using CLOUDFLARED_PATH=$CLOUDFLARED_PATH"
elif [ -x "$cf_bin" ]; then
  say "ai-talk: cloudflared already present at $cf_bin"
elif command -v cloudflared >/dev/null 2>&1; then
  say "ai-talk: using cloudflared from PATH ($(command -v cloudflared))"
else
  say "ai-talk: downloading cloudflared ($cf_asset) from GitHub Releases"
  fetch "$RELEASES_API" "$tmp_dir/release.json" || die "could not fetch cloudflared release metadata"
  # GitHub API JSON: collapse whitespace, split array items on "}, {" and pick this asset's line.
  asset_line="$(tr -d '\n' < "$tmp_dir/release.json" | sed 's/  */ /g; s/}, {/}\n{/g' | grep -F "\"name\": \"$cf_asset\"" | head -n 1 || true)"
  [ -n "$asset_line" ] || die "release has no asset named $cf_asset"
  asset_url="$(printf '%s\n' "$asset_line" | grep -o '"browser_download_url": "[^"]*"' | head -n 1 | sed 's/.*"browser_download_url": "//; s/"$//')"
  asset_digest="$(printf '%s\n' "$asset_line" | grep -o '"digest": "sha256:[0-9a-fA-F]*"' | head -n 1 | sed 's/.*sha256://; s/"$//' | tr '[:upper:]' '[:lower:]' || true)"
  [ -n "$asset_url" ] || die "release has no download URL for $cf_asset"
  case "$asset_url" in
    */"$cf_asset") ;;
    *) die "release asset URL does not end with /$cf_asset: $asset_url" ;;
  esac
  if [ -z "$asset_digest" ] && [ "${AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED:-}" != "1" ]; then
    die "no SHA256 digest for $cf_asset in release metadata; refusing unverified install (set AI_TALK_ALLOW_UNVERIFIED_CLOUDFLARED=1 to override)"
  fi
  fetch "$asset_url" "$tmp_dir/$cf_asset" || die "could not download $asset_url"
  if [ -n "$asset_digest" ]; then
    if command -v sha256sum >/dev/null 2>&1; then
      actual="$(sha256sum "$tmp_dir/$cf_asset" | awk '{print $1}')"
    else
      actual="$(shasum -a 256 "$tmp_dir/$cf_asset" | awk '{print $1}')"
    fi
    [ "$actual" = "$asset_digest" ] || die "SHA256 mismatch for $cf_asset (expected $asset_digest, got $actual)"
  fi
  case "$cf_asset" in
    *.tgz) tar -xzf "$tmp_dir/$cf_asset" -C "$bin_dir" cloudflared || die "could not extract $cf_asset" ;;
    *) mv "$tmp_dir/$cf_asset" "$cf_bin" ;;
  esac
  chmod 755 "$cf_bin"
  "$cf_bin" --version >/dev/null 2>&1 || { rm -f "$cf_bin"; die "downloaded cloudflared did not run"; }
  say "ai-talk: cloudflared installed at $cf_bin ($("$cf_bin" --version 2>&1 | head -n 1))"
fi

# 3) dependencies (best effort when bun exists)
# With AI_TALK_AGENT the caller wants a finished setup, so a missing Bun is installed too (official installer, no root).
if [ -n "${AI_TALK_AGENT:-}" ] && ! command -v bun >/dev/null 2>&1; then
  bun_bin="${BUN_INSTALL:-$HOME/.bun}/bin"
  if [ ! -x "$bun_bin/bun" ]; then
    say "ai-talk: installing Bun (https://bun.sh)"
    fetch "https://bun.sh/install" "$tmp_dir/bun-install.sh" || die "could not download the Bun installer"
    bash "$tmp_dir/bun-install.sh" </dev/null >&2 || die "Bun could not be installed. Install it from https://bun.sh and run this again."
  fi
  PATH="$bun_bin:$PATH"
  AI_TALK_NEW_WINDOW=1
  export PATH AI_TALK_NEW_WINDOW
fi
if command -v bun >/dev/null 2>&1; then
  if deps_output="$(cd "$app_dir" && bun install --no-summary 2>&1)"; then
    say "ai-talk: dependencies installed"
  else
    say "ai-talk: bun install failed; it will retry on first channel open. Output:"
    printf '%s\n' "$deps_output" >&2
  fi
else
  say "ai-talk: bun not found - install Bun from https://bun.sh (needed to run the adapters)"
fi

say ""
say "ai-talk is installed."
say "  home : $home_dir"
say "  app  : $app_dir"
say "  bin  : $bin_dir/cloudflared"
if [ -n "${AI_TALK_AGENT:-}" ]; then
  bun "$app_dir/packages/adapters/register.ts" "$AI_TALK_AGENT" </dev/null || die "ai-talk is installed, but could not be added to $AI_TALK_AGENT"
else
  say "Next: read $app_dir/INSTALL.md and $app_dir/docs/setup/<agent>.md (claude-code | codex-cli | pi-agent)."
fi

#!/usr/bin/env bash
# Launches Tywin (API + console) on http://127.0.0.1:4318. Wraps web/server/stack.ts; adds no new runtime.
#
#   npm start            Your own state: repositories, queued PRs and shifts you run (default ~/tywin-state).
#   npm run history      The recorded six-hour overnight run, opened from a fresh read-only snapshot each launch.
#
# Optional overrides: TYWIN_STATE_ROOT (start), TYWIN_HISTORY_STATE (history), TYWIN_API_TOKEN.
set -euo pipefail

mode="${1:-start}"
repo="$(cd "$(dirname "$0")/.." && pwd)"
fail() { printf 'Tywin: %s\n' "$1" >&2; exit 1; }

case "$mode" in start|history) ;; *) fail "unknown mode '$mode'. Use: npm start  or  npm run history" ;; esac

# Prerequisites.
[[ "$(uname -s)" == Darwin ]] || fail "Tywin runs on macOS only."
command -v node >/dev/null || fail "Node.js 22.18 or later is required."
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' \
  || fail "Node.js 22.18 or later is required (found $(node -v))."
if [[ ! -d "$repo/node_modules" || ! -d "$repo/web/node_modules" ]]; then
  echo "Tywin: first launch, running setup…"
  bash "$repo/scripts/setup.sh" || exit 1
fi
if [[ ! -f "$repo/web/dist/index.html" ]]; then
  echo "Tywin: building the console (first launch)…"
  npm run --silent build --prefix "$repo/web" >/dev/null
fi

# Never attach to another API by accident: the stack would reuse whatever listens on 4317.
for port in 4317 4318; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    fail "port $port is already in use. Tywin may already be running; stop it with Ctrl-C in its terminal."
  fi
done

# A local console↔API secret, kept private and reused so that `npm run approve-commit` can use the same value.
if [[ -z "${TYWIN_API_TOKEN:-}" ]]; then
  token_file="$HOME/.config/tywin/api-token"
  if [[ ! -s "$token_file" ]]; then
    (umask 077; mkdir -p "$(dirname "$token_file")"; openssl rand -hex 32 > "$token_file")
  fi
  chmod 600 "$token_file"
  TYWIN_API_TOKEN="$(cat "$token_file")"
fi
export TYWIN_API_TOKEN

if [[ "$mode" == start ]]; then
  # Repairs use the operator's own Tirion sign-in; everything else works without it.
  if ! command -v tirion >/dev/null; then
    echo "Tywin: Tirion CLI not found. You can connect repositories and browse, but repairs need Tirion (then: tirion auth login)."
  elif ! tirion doctor --only provider --no-update-check --no-repo-profile >/dev/null 2>&1; then
    echo "Tywin: Tirion is not signed in to a model provider. Repairs will fail until you run: tirion auth login"
  fi
  state="${TYWIN_STATE_ROOT:-$HOME/tywin-state}"
  (umask 077; mkdir -p "$state")
  label="Your workspace"
else
  source_state="${TYWIN_HISTORY_STATE:-$repo/.tywin/preflight/economy-night}"
  [[ -f "$source_state/.tywin/queue.sqlite" ]] || fail "no recorded evidence on this machine. The public record is in runs/ (see README)."
  # A fresh copy per launch, made with plain file reads: nothing opens the recorded databases, and browsing
  # or any click in this mode only ever changes the copy. Refuse while something may still be writing them.
  if lsof +D "$source_state/.tywin" 2>/dev/null | grep -q 'sqlite'; then
    fail "the recorded evidence is open by another process. Stop it before viewing the history."
  fi
  state="${TMPDIR:-/tmp}/tywin-history-view"
  rm -rf "$state"
  (umask 077; mkdir -p "$state")
  rsync -a "$source_state/" "$state/"
  # Recorded results are read-only: no GitHub, publication, notification or onboarding credentials.
  unset GH_TOKEN GITHUB_TOKEN TYWIN_PUBLICATION_CONFIG TYWIN_DISCORD_WEBHOOK_URL TYWIN_DISCORD_INCLUDE_REPOSITORIES TYWIN_SONAR_TOKEN
  export TYWIN_MANAGED_REPOSITORIES=off
  label="Recorded overnight run (read-only copy; not live)"
fi

unset TYWIN_API_PORT TYWIN_WEB_PORT TYWIN_API_URL
export TYWIN_STATE_ROOT="$state"
printf '\n  Tywin · %s\n  Open http://127.0.0.1:4318  ·  Ctrl-C to stop\n\n' "$label"
cd "$repo/web"
exec node server/stack.ts

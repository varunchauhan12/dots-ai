#!/usr/bin/env bash
# One-time setup:  npm run setup
# Checks prerequisites, installs dependencies, builds the console, and pre-caches the npm packages of the
# two public demo repositories so their sandboxed runs can install offline. Runs no repository code and
# makes no model call. Safe to run again.
set -uo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
ok() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }
fail() { printf '  \033[31m✗\033[0m %s\n\nSetup stopped. Fix the item above, then run: npm run setup\n' "$1" >&2; exit 1; }

echo "Tywin setup"
echo

# 1. Required.
[[ "$(uname -s)" == Darwin ]] || fail "macOS is required (Tywin confines runs with the macOS Seatbelt sandbox)."
/usr/bin/sandbox-exec -p '(version 1) (allow default)' /usr/bin/true 2>/dev/null \
  || fail "The macOS sandbox is unavailable here. Run setup from a normal Terminal window, not inside another sandboxed tool."
ok "macOS $(sw_vers -productVersion), sandbox available"
command -v node >/dev/null || fail "Node.js 22.18 or later is required: https://nodejs.org (or: nvm install 22)"
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' \
  || fail "Node.js 22.18 or later is required; found $(node -v). Install it from https://nodejs.org (or: nvm install 22)."
ok "Node.js $(node -v)"
command -v npm >/dev/null || fail "npm is required (it ships with Node.js)."
ok "npm $(npm -v)"
command -v git >/dev/null || fail "git is required: xcode-select --install"
ok "$(git --version)"

# 2. Tirion: needed only to run repairs. Uses your existing sign-in and provider; never changes them.
tirion_ready=false
if ! command -v tirion >/dev/null; then
  warn "Tirion CLI not found. Connecting repositories and browsing work without it; repairs need it."
elif tirion doctor --only provider --no-update-check --no-repo-profile >/dev/null 2>&1; then
  tirion_ready=true
  ok "Tirion signed in; repairs will use your configured provider"
else
  warn "Tirion is installed but not signed in to a model provider. Run: tirion auth login"
fi

# 3. Install and build.
echo
echo "Installing dependencies…"
(cd "$repo" && npm ci --no-audit --no-fund --loglevel=error) || fail "npm ci failed in the Tywin folder."
(cd "$repo" && npm ci --prefix web --no-audit --no-fund --loglevel=error) || fail "npm ci failed in web/."
ok "Dependencies installed"
(cd "$repo" && npm run --silent build --prefix web >/dev/null) || fail "The console build failed."
ok "Console built"

# 4. Pre-cache the demo repositories' locked npm packages (manifests only, install scripts disabled).
echo
echo "Caching npm packages for the demo repositories (Stockroom, Dispatch)…"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
for name in stockroom dispatch; do
  source="$work/$name-src"; target="$work/$name"
  if ! git clone --quiet --depth 1 "https://github.com/varunchauhan12/$name.git" "$source" 2>/dev/null; then
    warn "Could not download $name. Tywin will show a one-line command to cache it after you connect it."
    continue
  fi
  mkdir -p "$target"
  (cd "$source" && git ls-files -- package-lock.json 'package.json' '*/package.json') | while read -r file; do
    mkdir -p "$target/$(dirname "$file")"; cp "$source/$file" "$target/$file"
  done
  if (cd "$target" && npm_config_registry=https://registry.npmjs.org/ npm ci --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null 2>&1); then
    ok "$name packages cached"
  else
    warn "Could not cache $name packages. Tywin will show a one-line command to cache them after you connect it."
  fi
done

echo
echo "Setup complete. Start Tywin with:"
echo
echo "  npm start"
echo
if [[ "$tirion_ready" != true ]]; then
  echo "To run repairs, first install Tirion and sign in (tirion auth login), then run: npm run setup"
  echo
fi

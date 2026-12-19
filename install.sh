#!/bin/sh
# Installs Arena 18, or updates it if it is already here. macOS and Linux:
#
#   curl -fsSL https://arena18.app/install.sh | sh
#
# (that address hands on to this file: https://raw.githubusercontent.com/arena-18/arena18/main/install.sh)
#
# It asks for no password and puts everything in one folder, ~/arena18 (ARENA18_DIR for another). If this computer
# has no Node.js 20.9 or later it gets its own copy from nodejs.org, checked, into that folder. On a Mac the app then runs
# in the background and starts when you log in; "Arena 18" in your Applications opens it.
#
# Running it again updates the app and keeps your data (.data), your keys (.env.local) and your settings. The app was
# called Sinktrades until 19 Dec 2026: a copy installed then (in ~/sinktrades) is found and updated where it is, and the
# SINKTRADES_ settings still work.

set -eu

REPO="arena-18/arena18"
NODE_LINE="latest-v24.x"

say() { printf '%s\n' "$*"; }
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=9)?0:1)' >/dev/null 2>&1; }

get() { curl -fsSL --retry 3 --connect-timeout 15 "$1" -o "$2"; }

# Whether a folder holds this app, under its name now or the one before
is_app() { grep -qE '"name": "(arena18|sinktrades-public)"' "$1/package.json" 2>/dev/null; }

sha() { if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi; }

# Node.js of its own, only when this computer has none that is new enough
get_node() {
  case "$(uname -m)" in arm64 | aarch64) arch="arm64" ;; x86_64) arch="x64" ;; *) fail "Arena 18 needs Node.js 20.9 or later, and there is no ready-made one for this computer. Install it from https://nodejs.org, then run this again." ;; esac
  get "https://nodejs.org/dist/$NODE_LINE/SHASUMS256.txt" "$TMP/sums" || fail "Could not reach nodejs.org. Check your connection and run this again."
  line="$(grep -E " node-v[0-9.]+-$OS-$arch\.tar\.gz\$" "$TMP/sums" | head -1)"
  [ -n "$line" ] || fail "nodejs.org has no Node.js for this computer. Install it from https://nodejs.org, then run this again."
  file="${line##* }"
  get "https://nodejs.org/dist/$NODE_LINE/$file" "$TMP/node.tar.gz" || fail "Node.js did not download. Check your connection and run this again."
  [ "$(sha "$TMP/node.tar.gz")" = "${line%% *}" ] || fail "The Node.js download does not match nodejs.org's checksum, so it was not used. Run this again."
  mkdir -p "$TMP/node"
  tar -xzf "$TMP/node.tar.gz" -C "$TMP/node" --strip-components 1
  rm -rf "$DIR/.node"
  mv "$TMP/node" "$DIR/.node"
}

main() {
  [ "$(id -u)" != "0" ] || fail "Run this as yourself, without sudo. Nothing here needs a password."
  case "$(uname -s)" in Darwin) OS="darwin" ;; Linux) OS="linux" ;; *) fail "This installer is for macOS and Linux. On Windows, use the PowerShell line on the website." ;; esac
  command -v curl >/dev/null 2>&1 || fail "This needs curl. Install it, then run this again."

  DIR="${ARENA18_DIR:-${SINKTRADES_DIR:-}}"
  LABEL="${ARENA18_LABEL:-${SINKTRADES_LABEL:-}}"
  SOURCE="${ARENA18_SOURCE:-${SINKTRADES_SOURCE:-}}"
  OWN_NODE="${ARENA18_OWN_NODE:-${SINKTRADES_OWN_NODE:-}}"
  QUIET="${ARENA18_QUIET:-${SINKTRADES_QUIET:-}}"
  if [ -z "$DIR" ]; then
    DIR="$HOME/arena18"
    # Already here from before the app was renamed: that one is updated
    if [ ! -e "$DIR" ] && [ ! -e "$HOME/sinktrades/.git" ] && is_app "$HOME/sinktrades"; then DIR="$HOME/sinktrades"; fi
    # Already running from somewhere else: that one is updated
    if [ "$OS" = "darwin" ]; then
      for label in ${LABEL:-app.arena18 com.sinktrades.public}; do
        there="$(/usr/libexec/PlistBuddy -c "Print :WorkingDirectory" "$HOME/Library/LaunchAgents/$label.plist" 2>/dev/null || true)"
        if [ -n "$there" ] && [ -d "$there" ]; then DIR="$there"; LABEL="$label"; break; fi
      done
    fi
  fi
  if [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    # The folder may be another project altogether: never written over
    is_app "$DIR" ||
      fail "There is already a folder at $DIR with something else in it. Choose another: put ARENA18_DIR=\$HOME/arena18-app before sh."
    if [ -e "$DIR/.git" ]; then
      fail "Arena 18 at $DIR was installed with git. Update it with:  cd \"$DIR\" && git pull && npm run app:update"
    fi
    UPDATING=1
  else
    UPDATING=0
  fi
  # The login item's name, said to the app's own script only when one was given or found
  [ -z "$LABEL" ] || export ARENA18_LABEL="$LABEL"

  mkdir -p "$DIR"
  # On the same disk as the app, so what is ready is moved in rather than copied
  TMP="$(mktemp -d "$DIR/.install.XXXXXX")"
  trap 'rm -rf "$TMP"' EXIT INT TERM

  if [ "$UPDATING" = 1 ]; then step "Updating Arena 18 in $DIR"; else step "Installing Arena 18 in $DIR"; fi

  say "1 of 3  Getting the app"
  if [ -n "$SOURCE" ]; then cp "$SOURCE" "$TMP/app.tar.gz"; else
    get "https://codeload.github.com/$REPO/tar.gz/refs/heads/main" "$TMP/app.tar.gz" || fail "Arena 18 did not download from GitHub. Check your connection and run this again."
  fi
  mkdir "$TMP/app"
  tar -xzf "$TMP/app.tar.gz" -C "$TMP/app" --strip-components 1 2>/dev/null || fail "The download was cut short, so nothing was changed. Run this again."
  grep -q '"name": "arena18"' "$TMP/app/package.json" 2>/dev/null || fail "What came down is not Arena 18, so nothing was changed. Run this again."

  if [ -x "$DIR/.node/bin/node" ] && node_ok "$DIR/.node/bin/node"; then PATH="$DIR/.node/bin:$PATH"
  elif [ -z "$OWN_NODE" ] && command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 && node_ok node; then :
  else
    say "        Getting Node.js, which it runs on"
    get_node
    PATH="$DIR/.node/bin:$PATH"
  fi
  export PATH

  # The app's own folders are replaced whole; everything else in the folder (your data, your keys) is left alone
  for part in src scripts tests licenses public site; do
    [ ! -e "$DIR/$part" ] || rm -rf "${DIR:?}/$part"
  done
  (cd "$TMP/app" && tar -cf - .) | (cd "$DIR" && tar -xf -)

  say "2 of 3  Setting it up (about a minute)"
  LOG="$DIR/install.log"
  if ! sh "$DIR/scripts/arena18.sh" prepare >"$LOG" 2>&1; then
    tail -n 25 "$LOG" >&2
    fail "Setting up did not finish. The whole log is $LOG. Running this again often fixes a dropped download."
  fi

  if [ "$OS" = "darwin" ]; then
    say "3 of 3  Starting it"
    sh "$DIR/scripts/arena18.sh" launch >>"$LOG" 2>&1 || { tail -n 15 "$LOG" >&2; fail "It is installed but did not start. The log is $LOG."; }
    url="$(sh "$DIR/scripts/arena18.sh" url)"
    step "Arena 18 is ready: $url"
    say "It opens in your browser now. Later, open \"Arena 18\" from your Applications, or that address."
    say "It starts when you log in. To stop or remove it:  sh \"$DIR/scripts/arena18.sh\" stop   (or uninstall)"
    [ -n "$QUIET" ] || open "$url" || true
  else
    step "Arena 18 is ready."
    say "Start it with:  sh \"$DIR/scripts/arena18.sh\" serve"
    say "then open http://127.0.0.1:3000"
  fi
}

# Called last, so a download cut short runs nothing
main "$@"

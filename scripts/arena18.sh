#!/bin/sh
# Runs Arena 18 as a production build that starts when you log in (macOS).
#
#   npm run app:install    build if needed, then start now and at every login
#   npm run app:update     the newest version, built and restarted (a git copy: build what is here; git pull first)
#   npm run app:restart    restart (e.g. after editing .env.local)
#   npm run app:stop       stop until the next login (or app:start)
#   npm run app:start      start again
#   npm run app:status     is it running?
#   npm run app:logs       follow the log
#   npm run app:uninstall  stop starting at login (your data stays in this folder)
#
# install.sh uses: prepare (packages and a build), launch (start at login, the Applications icon), url, serve (run here,
# in this window: Linux).
#
# macOS starts it with launchd (~/Library/LaunchAgents/app.arena18.plist) and restarts it if it stops.
# With live trading on, caffeinate keeps the Mac from sleeping on its own while it runs, as break-even, the trail and
# clearing leftover orders run here; with it off the Mac sleeps as usual. It only listens on this computer (127.0.0.1, port 3000 unless PORT is set at install:
# PORT=3020 npm run app:install). PROJECTX_KEEP_PRICES=on at install is kept too.
#
# A new build goes into the build folder the app is not serving (.next or .next-b), so building never disturbs the
# running app; .next-live names the one it serves. Restarting signs you out of Tradovate.

set -e

DIR="$(cd "$(dirname "$0")/.." && pwd)"
# The app was called Sinktrades until 19 Dec 2026: a copy installed then keeps its login item's name (so it is updated,
# not installed twice), and the SINKTRADES_ settings still work.
OLD_LABEL="com.sinktrades.public"
# Another label keeps a test install apart from the real one
LABEL="${ARENA18_LABEL:-${SINKTRADES_LABEL:-}}"
if [ -z "$LABEL" ]; then
  LABEL="app.arena18"
  if [ "$(/usr/libexec/PlistBuddy -c "Print :WorkingDirectory" "$HOME/Library/LaunchAgents/$OLD_LABEL.plist" 2>/dev/null || true)" = "$DIR" ]; then LABEL="$OLD_LABEL"; fi
fi
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/arena18.log"
DOMAIN="gui/$(id -u)"
LIVE="$DIR/.next-live"
APP_NAME="${ARENA18_APP:-${SINKTRADES_APP:-Arena 18}}"
APP="$HOME/Applications/$APP_NAME.app"
QUIET="${ARENA18_QUIET:-${SINKTRADES_QUIET:-}}"
# Its own Node.js, when the installer had to bring one
[ ! -x "$DIR/.node/bin/node" ] || PATH="$DIR/.node/bin:$PATH"
export PATH
# Next.js reports anonymous usage to its maker unless told not to (next.config.ts says so too)
export NEXT_TELEMETRY_DISABLED=1

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }
# The port the login item uses: PORT when given, else as installed, else 3000
port() {
  if [ -n "${PORT:-}" ]; then echo "$PORT"; return; fi
  if [ -f "$PLIST" ]; then
    /usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:PORT" "$PLIST" 2>/dev/null && return
  fi
  echo "${PORT:-3000}"
}
port_busy() { lsof -nP -iTCP:"$(port)" -sTCP:LISTEN >/dev/null 2>&1; }
serving() { if [ -f "$LIVE" ]; then cat "$LIVE"; else echo ""; fi; }

# The packages the app is made of, when package-lock.json has changed since they were put in. They are made ready beside
# the ones in use and swapped in, so a download that fails changes nothing, and put back if the build fails
packages() {
  cd "$DIR"
  WANT="$(cksum < package-lock.json)"
  if [ -d node_modules ]; then
    [ "$(cat node_modules/.sinktrades-lock 2>/dev/null || true)" != "$WANT" ] || return 0
    # A copy put in by hand (npm install) that already matches
    if [ ! -f node_modules/.sinktrades-lock ] && npm ls --depth=0 >/dev/null 2>&1; then echo "$WANT" > node_modules/.sinktrades-lock; return 0; fi
  fi
  echo "Getting the packages it is built from…"
  rm -rf .packages-new .packages-old
  mkdir .packages-new
  cp package.json package-lock.json .packages-new/
  (cd .packages-new && npm ci --no-audit --no-fund)
  echo "$WANT" > .packages-new/node_modules/.sinktrades-lock
  [ ! -d node_modules ] || mv node_modules .packages-old
  mv .packages-new/node_modules node_modules
  rm -rf .packages-new
}

# Builds into the folder not being served, then makes it the one served from the next start
build() {
  cd "$DIR"
  if [ "$(serving)" = ".next" ]; then NEXT=".next-b"; else NEXT=".next"; fi
  echo "Building Arena 18 into $NEXT (this takes a minute)…"
  if ! NEXT_DIST_DIR="$NEXT" npm run build; then
    if [ -d .packages-old ]; then rm -rf node_modules; mv .packages-old node_modules; fi
    echo "The build did not finish. The app that was here is unchanged." >&2
    exit 1
  fi
  # next build may rewrite tsconfig.json's include list for the folder; keep the checked-in one
  git -C "$DIR" checkout -- tsconfig.json 2>/dev/null || true
  [ -f "$DIR/$NEXT/BUILD_ID" ] || { echo "The build did not finish." >&2; exit 1; }
  echo "$NEXT" > "$LIVE"
  rm -rf .packages-old
}

# Real orders are switched on in .env.local: only then is the Mac kept awake
live_trading() { grep -qE '^[[:space:]]*(export[[:space:]]+)?LIVE_TRADING[[:space:]]*=[[:space:]]*"?on"?' "$DIR/.env.local" 2>/dev/null; }

# Waits for the app to answer, up to a minute
answers() {
  tries=0
  while [ "$tries" -lt 60 ]; do
    if curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:$(port)/"; then return 0; fi
    tries=$((tries + 1)); sleep 1
  done
  return 1
}

OLD_APP="$HOME/Applications/Sinktrades.app"
# Whether an Applications icon's own script opens this copy (never another app of the same name)
opens_here() { grep -qF "\"$DIR/scripts/" "$1" 2>/dev/null; }

# "Arena 18" in your Applications: starts the app if it is stopped, and opens it in the browser
make_app() {
  # The icon it had under its old name, when that one opens this copy
  if [ "$OLD_APP" != "$APP" ] && opens_here "$OLD_APP/Contents/MacOS/Sinktrades"; then rm -rf "$OLD_APP"; fi
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  cp "$DIR/scripts/mac/Arena18.icns" "$APP/Contents/Resources/Arena18.icns"
  cat > "$APP/Contents/Info.plist" <<INFO
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>$LABEL.opener</string>
  <key>CFBundleExecutable</key><string>Arena18</string>
  <key>CFBundleIconFile</key><string>Arena18</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
</dict>
</plist>
INFO
  cat > "$APP/Contents/MacOS/Arena18" <<OPENER
#!/bin/sh
export ARENA18_LABEL="$LABEL"
exec /bin/sh "$DIR/scripts/arena18.sh" open
OPENER
  chmod +x "$APP/Contents/MacOS/Arena18"
  touch "$APP"
}
# Whether this copy has an icon in Applications, under either name
has_app() { opens_here "$APP/Contents/MacOS/Arena18" || opens_here "$OLD_APP/Contents/MacOS/Sinktrades"; }

write_plist() {
  NODE_DIR="$(dirname "$(command -v node)")"
  PORT_NOW="$(port)"
  KEEP=""
  if [ "${PROJECTX_KEEP_PRICES:-}" = "on" ] || [ "$(/usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:PROJECTX_KEEP_PRICES" "$PLIST" 2>/dev/null)" = "on" ]; then
    KEEP="    <key>PROJECTX_KEEP_PRICES</key><string>on</string>"
  fi
  mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>$DIR/scripts/arena18.sh</string>
    <string>run</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$NODE_DIR:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>PORT</key><string>$PORT_NOW</string>
$KEEP
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST
}

# Restarts the app. The login item is read again first when it was written by an older version (it names the script
# to run, which has moved), which a plain restart would not do
again() {
  if launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -qF "$DIR/scripts/arena18.sh"; then launchctl kickstart -k "$DOMAIN/$LABEL"; return; fi
  write_plist
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  tries=0
  while loaded && [ "$tries" -lt 20 ]; do tries=$((tries + 1)); sleep 1; done
  launchctl bootstrap "$DOMAIN" "$PLIST"
}

start() {
  if loaded; then echo "Arena 18 is already running."; return; fi
  if port_busy; then
    echo "Something else is using port $(port) (npm run dev or npm start?). Stop it first, then run this again." >&2
    exit 1
  fi
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "Arena 18 is starting at http://127.0.0.1:$(port) (log: $LOG)"
}

stop() {
  if loaded; then launchctl bootout "$DOMAIN/$LABEL" || true; fi
  echo "Arena 18 is stopped."
}

case "${1:-}" in
  run)
    # What launchd runs: the production server from the build last made, with the Mac kept awake while it does
    cd "$DIR"
    DIST="$(serving)"
    [ -n "$DIST" ] || DIST=".next"
    export NODE_ENV=production NEXT_DIST_DIR="$DIST"
    echo "── $(date) starting Arena 18 from $DIST on port ${PORT:-3000}"
    if live_trading; then
      exec /usr/bin/caffeinate -is node "$DIR/node_modules/next/dist/bin/next" start -H 127.0.0.1 -p "${PORT:-3000}"
    fi
    exec node "$DIR/node_modules/next/dist/bin/next" start -H 127.0.0.1 -p "${PORT:-3000}"
    ;;
  prepare) packages; build ;;
  launch)
    # A port of its own when something else has 3000 (a developer's own project, say)
    if ! loaded && [ -z "${PORT:-}" ] && [ ! -f "$PLIST" ]; then
      PORT=3000
      while port_busy && [ "$PORT" -lt 3020 ]; do PORT=$((PORT + 1)); done
    fi
    write_plist
    if loaded; then again; else start; fi
    make_app
    answers || { echo "It did not answer at http://127.0.0.1:$(port). Its log: $LOG" >&2; exit 1; }
    ;;
  open)
    loaded || { [ -f "$PLIST" ] && launchctl bootstrap "$DOMAIN" "$PLIST"; } || true
    answers || true
    [ -n "$QUIET" ] || /usr/bin/open "http://127.0.0.1:$(port)"
    ;;
  url) echo "http://127.0.0.1:$(port)" ;;
  serve)
    cd "$DIR"
    DIST="$(serving)"
    export NODE_ENV=production NEXT_DIST_DIR="${DIST:-.next}"
    echo "Arena 18: http://127.0.0.1:${PORT:-3000}  (Ctrl+C stops it)"
    exec node "$DIR/node_modules/next/dist/bin/next" start -H 127.0.0.1 -p "${PORT:-3000}"
    ;;
  install)
    if port_busy && ! loaded; then
      echo "Something else is using port $(port) (npm run dev or npm start?). Stop it first, then run this again." >&2
      exit 1
    fi
    packages
    if [ -z "$(serving)" ] || [ ! -f "$DIR/$(serving)/BUILD_ID" ]; then build; fi
    write_plist
    if loaded; then again; echo "Arena 18 restarted."; else start; fi
    ! has_app || make_app
    ;;
  update)
    # A copy the installer made has no git: the installer fetches the newest and does the rest
    if [ ! -e "$DIR/.git" ]; then
      curl -fsSL https://raw.githubusercontent.com/arena-18/arena18/main/install.sh | ARENA18_DIR="$DIR" ARENA18_LABEL="$LABEL" sh
      exit
    fi
    packages
    build
    if loaded; then again; echo "Arena 18 restarted with the new build."; else echo "Built. Start it with npm run app:start."; fi
    ! has_app || make_app
    ;;
  build) build ;;
  restart)
    if loaded; then again; echo "Arena 18 restarted."; else start; fi
    ;;
  start) start ;;
  stop) stop ;;
  status)
    if loaded; then echo "Arena 18 is running at http://127.0.0.1:$(port) from $(serving) (starts at login)."
    elif [ -f "$PLIST" ]; then echo "Arena 18 is set to start at login but is stopped."
    else echo "Arena 18 is not set to start at login."; fi
    ;;
  logs) touch "$LOG"; exec tail -n 50 -f "$LOG" ;;
  uninstall)
    stop
    rm -f "$PLIST"
    if opens_here "$APP/Contents/MacOS/Arena18"; then rm -rf "$APP"; fi
    if opens_here "$OLD_APP/Contents/MacOS/Sinktrades"; then rm -rf "$OLD_APP"; fi
    echo "Arena 18 will no longer start at login. Your trades and keys are still in $DIR; delete that folder to remove everything."
    ;;
  *)
    sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac

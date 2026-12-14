#!/bin/sh

# Launch HowlingCoastBot (discord presence enforcement + relays) alongside the
# server. Config lives in the repo's config/ dir, runtime files in data/.
# Skipped when the bot is not configured (no config/howlingcoastbot.json).


SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
GAME_DIR="$(cd "${1:-$SCRIPT_DIR/../../Game/Live}" && pwd -P)"
BOT_DIR="$GAME_DIR/tools/howlingcoastbot"
CONFIG_FILE="$GAME_DIR/config/howlingcoastbot.json"
PID_FILE="$GAME_DIR/data/howlingcoastbot.pid"
LOG_FILE="$GAME_DIR/data/howlingcoastbot.log"

if ! [ -f "$CONFIG_FILE" ]; then
        echo "HowlingCoastBot is not configured (no config/howlingcoastbot.json), not launching."
        exit 1
fi

# Kill a stale instance if the pidfile points at a live process.
if [ -f "$PID_FILE" ]; then
        OLD_PID="$(cat "$PID_FILE")"
        if kill -0 "$OLD_PID" 2>/dev/null; then
                echo "Stopping stale HowlingCoastBot (pid $OLD_PID)..."
                kill "$OLD_PID" 2>/dev/null
                sleep 1
                kill -9 "$OLD_PID" 2>/dev/null
        fi
        rm -f "$PID_FILE"
fi

echo "Launching HowlingCoastBot..."
cd "$BOT_DIR"
env $GAME_DIR/tools/bootstrap/javascript.sh $GAME_DIR/howlingcoastbot.js "$CONFIG_FILE" </dev/null >>"$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"

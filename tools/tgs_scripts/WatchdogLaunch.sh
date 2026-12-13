#!/bin/bash

# Special file to ensure all dependencies still exist between server launches.
# Mainly for use by people who abuse docker by modifying the container's system.

./InstallDeps.sh

# Launch HowlingCoastBot (discord presence enforcement + relays) alongside the
# server. Config lives in the repo's config/ dir, runtime files in data/.
# Skipped when the bot is not configured (no config/howlingcoastbot.json).

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$SCRIPT_DIR/.."
BOT_DIR="$ROOT_DIR/tools/howlingcoastbot"
CONFIG_FILE="$ROOT_DIR/config/howlingcoastbot.json"
PID_FILE="$ROOT_DIR/data/howlingcoastbot.pid"
LOG_FILE="$ROOT_DIR/data/howlingcoastbot.log"

if ! [ -f "$CONFIG_FILE" ]; then
	echo "HowlingCoastBot is not configured (no config/howlingcoastbot.json), not launching."
	exit 0
fi

if ! command -v node > /dev/null 2>&1; then
	echo "WARNING: node is not installed, cannot launch HowlingCoastBot."
	exit 0
fi

mkdir -p "$ROOT_DIR/data"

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
nohup node src/index.js "$CONFIG_FILE" </dev/null >>"$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"
cd "$SCRIPT_DIR"

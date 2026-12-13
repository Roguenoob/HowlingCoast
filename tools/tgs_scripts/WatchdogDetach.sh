#!/bin/bash

# Called when the TGS watchdog detaches from the game server process.
# Stops HowlingCoastBot so it does not outlive the server instance.

cd ../../Game/Live
GAME_DIR="$(cd "${1:-$(dirname "$0")/../../Game/Live}" && pwd)"
PID_FILE="$GAME_DIR/data/howlingcoastbot.pid"

if ! [ -f "$PID_FILE" ]; then
        exit 0
fi

BOT_PID="$(cat "$PID_FILE")"
if kill -0 "$BOT_PID" 2>/dev/null; then
        echo "Stopping HowlingCoastBot (pid $BOT_PID)..."
        kill "$BOT_PID" 2>/dev/null
        for _ in 1 2 3 4 5 6 7 8 9 10; do
                kill -0 "$BOT_PID" 2>/dev/null || break
                sleep 0.5
        done
        kill -9 "$BOT_PID" 2>/dev/null
fi
rm -f "$PID_FILE"

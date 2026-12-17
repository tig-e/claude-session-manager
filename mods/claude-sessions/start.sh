#!/bin/sh
# Claude session manager: runs in a new Herdr tab.
#   start.sh new    <config-dir> <claude-command> <background|interactive> <location> <name> <name-as-json>
#   start.sh attach <config-dir> <claude-command> <job-id>
what=$1 cfg=$2 cmd=$3
shift 3
pause() { printf '\n%s\nPress Enter to close.' "$1"; read -r _; exit 1; }

# Only set CLAUDE_CONFIG_DIR for a folder other than Claude's default.
[ "$cfg" = "$HOME/.claude" ] || export CLAUDE_CONFIG_DIR="$cfg"

claude=
for c in "$cmd" "$HOME/.local/bin/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do
  p=$(command -v "$c" 2>/dev/null) && [ -x "$p" ] && { claude=$p; break; }
done
[ -n "$claude" ] || pause "Can't find the claude command ($cmd). Set \"claudeCommand\" in the mod's settings.json."

clear_screen() { printf '\033[H\033[2J'; }

case $what in
  attach) clear_screen; exec "$claude" attach "$1" ;;
  new)
    how=$1 where=$2 name=$3 json=$4
    cd "$where" 2>/dev/null || pause "Can't open $where."
    [ "$how" = interactive ] && { clear_screen; exec "$claude" -n "$name"; }
    before=$(ls "$cfg/jobs" 2>/dev/null)
    "$claude" --bg -n "$name" || pause "Couldn't start the session."
    # The job --bg just made: a new one with this name.
    id=
    for d in $(ls -t "$cfg/jobs" 2>/dev/null); do
      printf '%s\n' "$before" | grep -qx "$d" && continue
      f="$cfg/jobs/$d/state.json"
      if grep -qF "\"name\": $json" "$f" 2>/dev/null || grep -qF "\"name\":$json" "$f" 2>/dev/null; then id=$d; break; fi
    done
    [ -n "$id" ] || pause "Started, but couldn't find it to open. It's in agent view."
    clear_screen
    exec "$claude" attach "$id"
    ;;
  *) pause "Unknown action: $what" ;;
esac

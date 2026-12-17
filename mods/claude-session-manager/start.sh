#!/bin/sh
# Claude Session Manager: starts or opens a Claude Code session in a new Herdr tab.
#   start.sh new    <config-dir> <claude-command> <background|interactive> <location> <name> <name-as-json>
#   start.sh attach <config-dir> <claude-command> <job-id>
#   start.sh remove <config-dir> <claude-command> <job-id> [--discard-unpushed <value>]
#                                                       stop it and take it off Claude's list
what=$1 cfg=$2 cmd=$3
shift 3
fail() { printf '\n%s\nPress Enter to close.' "$1"; read -r _; exit 1; }
clear_screen() { printf '\033[H\033[2J'; }

# Only set CLAUDE_CONFIG_DIR for a folder other than Claude's default.
[ "$cfg" = "$HOME/.claude" ] || export CLAUDE_CONFIG_DIR="$cfg"

claude=
for c in "$cmd" "$HOME/.local/bin/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do
  p=$(command -v "$c" 2>/dev/null) && [ -x "$p" ] && { claude=$p; break; }
done
[ -n "$claude" ] || fail "Can't find the claude command ($cmd). Set \"claudeCommand\" in ~/.config/herdr-app/claude-session-manager.json."

# The job `claude --bg` just made: one that wasn't there before, with this name.
find_job() {
  for d in $(ls -t "$cfg/jobs" 2>/dev/null); do
    printf '%s\n' "$before" | grep -qxF "$d" && continue
    f="$cfg/jobs/$d/state.json"
    if grep -qF "\"name\": $json" "$f" 2>/dev/null || grep -qF "\"name\":$json" "$f" 2>/dev/null; then
      printf '%s' "$d"
      return
    fi
  done
}

case $what in
  attach) clear_screen; exec "$claude" attach "$1" ;;
  remove) "$claude" stop "$1" >/dev/null 2>&1; exec "$claude" rm "$@" ;;
  new)
    how=$1 where=$2 name=$3 json=$4
    cd "$where" 2>/dev/null || fail "Can't open $where."
    [ "$how" = interactive ] && { clear_screen; exec "$claude" -n "$name"; }
    before=$(ls "$cfg/jobs" 2>/dev/null)
    "$claude" --bg -n "$name" || fail "Couldn't start the session."
    id=
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      id=$(find_job)
      [ -n "$id" ] && break
      sleep 0.3
    done
    [ -n "$id" ] || fail "Started, but couldn't find it to open. It's in agent view."
    clear_screen
    exec "$claude" attach "$id"
    ;;
  *) fail "Unknown action: $what" ;;
esac

#!/usr/bin/env bash
# Pi TUI gate: capture truecolor cells from a private tmux server, not a user's terminal.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/.scratch/ui-gate"
mkdir -p "$out"
home=$(mktemp -d "$out/pi.XXXXXX")
tm() { tmux -L "gate-$$" -f /dev/null "$@"; }
trap 'tm kill-server' EXIT
wait_for() {
  for _ in {1..100}; do
    if tm capture-pane -pt "$theme" | grep -F "$1" >/dev/null; then return; fi
    sleep 0.05
  done
  tm capture-pane -pt "$theme" >&2
  return 1
}
footer() {
  local row
  row=$(tm capture-pane -pt "$theme:pi" | tail -1)
  printf '%s %s: %s\n' "$theme" "$1" "$row"
  [[ "$row" == *"$2"* ]]
  tm capture-pane -pet "$theme:pi" | tail -1 >> "$out/$theme.ansi"
}

{
  git rev-parse HEAD
  node --test --experimental-strip-types --test-reporter=spec --test-name-pattern='compaction' packages/interface/statusline/tests/{render,lifecycle,configure,widgets-setup-component}.test.ts
  echo 'Focus scope: tmux active/inactive window; no macOS compositor or app focus simulation.'
  for theme in light dark ink-paper-light ink-paper-dark; do
    : > "$out/$theme.ansi"
    mkdir -p "$home/$theme/themes"
    cp "$PWD/themes/ink-paper-light.json" "$PWD/themes/ink-paper-dark.json" "$home/$theme/themes/"
    node - "$home/$theme" <<'JS'
const { writeFileSync } = require('node:fs');
const config = require('./config/examples/statusline.json');
for (const layout of [config.lines, config.widgetOrder]) layout.line2 = layout.line2.filter(id => id !== 'compactions');
writeFileSync(process.argv[2] + '.json', JSON.stringify({ ...config, iconMode: 'plain' }));
const timestamp = '2026-01-01T00:00:00Z';
const entries = [{ type: 'session', version: 3, id: 'gate', timestamp, cwd: process.cwd() },
  { type: 'message', id: '0', parentId: null, timestamp, message: { role: 'user', content: 'Example', timestamp: Date.parse(timestamp) } }];
for (let i = 1; i <= 123; i++) entries.push({ type: 'compaction', id: String(i), parentId: String(i-1),
  timestamp, summary: 'Checkpoint', firstKeptEntryId: String(i), tokensBefore: 50000 });
writeFileSync(process.argv[2] + '.jsonl', entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
JS
    tm new-session -d -s "$theme" -n pi -x 120 -y 60 env COLORTERM=truecolor PI_CODING_AGENT_DIR="$home/$theme" \
      PI_STATUSLINE_CONFIG="$home/$theme.json" pi --offline --no-approve --session "$home/$theme.jsonl" --no-tools \
      -ne --no-skills --no-prompt-templates --use-theme "$theme" -e "$PWD/packages/interface/statusline/extensions/statusline.ts"
    wait_for 'context ? · in 0'
    tm send-keys -t "$theme" /statusline Enter
    wait_for '→ Widgets'
    tm send-keys -t "$theme" Enter
    wait_for '[ ] compactions'
    tm send-keys -t "$theme" Up Up Up Up Up
    wait_for '› [ ] compactions'
    tm send-keys -t "$theme" Space
    wait_for '› [x] compactions'
    wait_for ' 2 · cache'
    tm send-keys -t "$theme" Enter
    wait_for '→ Widgets'
    footer enabled 'context ? ·  123 · in 0'
    tm send-keys -t "$theme" Enter
    wait_for '[x] compactions'
    tm send-keys -t "$theme" Up Up Up Up Up
    wait_for '› [x] compactions'
    for width in 24 32 40 48 80 120; do
      tm resize-window -t "$theme" -x "$width"
      # Wait for the resized layout, not the previous frame with the same count.
      [[ $(tm display-message -pt "$theme:pi" "#{pane_width}") == "$width" ]]
      case $width in
        24) wait_for "C40% ·  2 · 1.5K/800" ;;
        32) wait_for "C40% ·  2 · H66.7%" ;;
        40|48) wait_for " 2 · H66.7% · 1.5K/800 · \$0.42" ;;
        *) wait_for " 2 · cache" ;;
      esac
      # The sample usage row must be the last nonempty row while Widgets is open.
      tm capture-pane -pt "$theme:pi" | awk 'NF { last = $0 } END { print last; exit (last !~ / 2 ·/) }'
      # Capture the preview alone so tmux emits its initial foreground, even if inherited.
      row=$(tm capture-pane -pt "$theme:pi" | awk '/ 2 ·/ { print NR - 1 }')
      [[ "$row" =~ ^[0-9]+$ ]]
      tm capture-pane -pet "$theme:pi" -S "$row" -E "$row" >> "$out/$theme.ansi"
    done
    tm send-keys -t "$theme" Space
    wait_for '› [ ] compactions'
    tm send-keys -t "$theme" Escape
    wait_for '→ Widgets'
    footer disabled 'context ? · in 0'
    tm send-keys -t "$theme" Enter
    wait_for '[ ] compactions'
    tm send-keys -t "$theme" Up Up Up Up Up
    wait_for '› [ ] compactions'
    tm send-keys -t "$theme" Space
    wait_for '› [x] compactions'
    tm send-keys -t "$theme" Enter
    wait_for '→ Widgets'
    tm send-keys -t "$theme" Escape
    wait_for ' 123'
    [[ $(tm display-message -pt "$theme:pi" '#{window_active}') == 1 ]]
    footer active ' 123'
    tm new-window -t "$theme" -n other sleep 60
    [[ $(tm display-message -pt "$theme:pi" '#{window_active}') == 0 ]]
    footer inactive ' 123'
    tm select-window -t "$theme:pi"
    for width in 24 32 40 48 80 120; do
      tm resize-window -t "$theme" -x "$width"
      if (( width <= 48 )); then count='C? ·  123'; else count='context ? ·  123'; fi
      wait_for "$count"
      footer "$width" "$count"
    done
    tm send-keys -t "$theme" /new Enter
    wait_for ' 0'
    footer new ' 0'
  done
  swift tests/statusline-sheet.swift "$out"
} | tee "$out/report.txt"

## UI Gate

Run `bash scripts/ui-gate.sh` on macOS with Pi 1.10, tmux, Swift, a Nerd Font (Maple Mono NF CN, Hack Nerd Font Mono, or MesloLGS Nerd Font Mono) and the root dev dependencies. It checks the statusline in isolated offline terminals and writes `report.txt` and `ui-contact-sheet.png` under `.scratch/ui-gate/`.

- Measure in terminal cells at 24/32/40/48/80/120 columns. Never truncate a count into another number.
- Check light/dark with the same count in active and inactive tmux windows. This does not measure OS-level focus or compositor dimming. Use Pi theme colors; on white/black terminal backgrounds require 4.5:1 for the count and its label.
- Verify empty/restored sessions, multi-digit counts, failed compaction, and keyboard toggling. No pointer targets, glass, or window focus styling.

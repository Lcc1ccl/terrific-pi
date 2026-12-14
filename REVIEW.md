## UI Gate

Run both checks in order. Both write `.scratch/ui-gate/ui-contact-sheet.png`, so preserve the statusline sheet before running the transcript check:

```sh
bash scripts/ui-gate.sh
cp .scratch/ui-gate/ui-contact-sheet.png .scratch/ui-gate/statusline-contact-sheet.png
node scripts/ui-gate.mjs
```

### Statusline

Run `bash scripts/ui-gate.sh` on macOS with Pi 1.10, tmux, Swift, a Nerd Font (Maple Mono NF CN, Hack Nerd Font Mono, or MesloLGS Nerd Font Mono) and the root dev dependencies. It checks the statusline in isolated offline terminals and writes `report.txt` and `ui-contact-sheet.png` under `.scratch/ui-gate/`.

- Measure in terminal cells at 24/32/40/48/80/120 columns. Never truncate a count into another number.
- Check light/dark with the same count in active and inactive tmux windows. This does not measure OS-level focus or compositor dimming. Use Pi theme colors; on white/black terminal backgrounds require 4.5:1 for the count and its label.
- Verify empty/restored sessions, multi-digit counts, failed compaction, and keyboard toggling. No pointer targets, glass, or window focus styling.

### Taskboard and auxiliary receipts

1. Use Pi fullscreen input and theme tokens, with WCAG 2.2 AA reference colors and native slash commands.
2. Check 28/32/40/48/60/80/120 columns at 14 and 24 rows, including CJK and long steps.
3. Use the whole folded panel and expanded heading as targets. Aim for 28pt desktop and 44pt touch where the host permits. Pi controls cells only.
4. Test light/dark × active/inactive windows with empty, normal, long text and error states.
5. Keep body contrast ≥4.5:1 and controls ≥3:1. No window outline, gray active states or decorative labels.
6. Use opaque terminal cells. Any future transparency requires testing on two real compositor backdrops.
7. Keep blockers, goal phase and current action visible before activity or timing. Limit expanded height to half the rows.
8. One primary click toggles once. Preserve editor focus, wheel, selection, links and overlay precedence.
9. Show one result per operation, retain failed attempts and omit unavailable breakdowns.
10. Run the offline terminal gate and inspect its contact sheet. Confirm touch forwarding separately on device.

### Transcript, Taskboard and change review

1. Baseline: Pi terminal components, native focus and theme; WCAG 2.2 AA contrast on reference palettes.
2. Check 48x16, 60x20, 71x24, 72x24, 80x24 and 120x40 cells; no wrapping outside the viewport.
3. Keyboard targets occupy a whole visible row. No new mouse targets except Taskboard. No pointer-only controls.
4. Light/dark × active/inactive (built-in `dark`/`light` plus `ink-paper-dark`/`ink-paper-light` at `max` thinking); empty, normal, long Chinese text and errors.
5. Body text ≥4.5:1; status markers ≥3:1. No full-window focus strokes or dim active status.
6. Opaque terminal cells only; no glass, synthetic backdrop or animation required.
7. Keep questions above tool activity and preserve failed targets without relying on color.
8. Bound routine exploration; retain native expansion, selection, copy and host-owned scrolling.
9. Review opens over the transcript, stays in bounds, scrolls by keyboard and returns focus on close.
10. Run `node scripts/ui-gate.mjs`; inspect `.scratch/ui-gate/report.json` and `ui-contact-sheet.png`.

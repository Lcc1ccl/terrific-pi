## UI Gate

1. Baseline: Pi terminal components, native focus and theme; WCAG 2.2 AA contrast on reference palettes.
2. Check 48x16, 60x20, 71x24, 72x24, 80x24 and 120x40 cells; no wrapping outside the viewport.
3. Keyboard targets occupy a whole visible row. No new mouse targets or pointer-only controls.
4. Light/dark × active/inactive; empty, normal, long Chinese text and errors.
5. Body text ≥4.5:1; status markers ≥3:1. No full-window focus strokes or dim active status.
6. Opaque terminal cells only; no glass, synthetic backdrop or animation required.
7. Keep questions above tool activity and preserve failed targets without relying on color.
8. Bound routine exploration; retain native expansion, selection, copy and host-owned scrolling.
9. Review opens over the transcript, stays in bounds, scrolls by keyboard and returns focus on close.
10. Run `node scripts/ui-gate.mjs`; inspect `.scratch/ui-gate/report.json` and `ui-contact-sheet.png`.

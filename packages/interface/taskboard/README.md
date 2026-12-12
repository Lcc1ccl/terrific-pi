# taskboard

Structured task milestones and task-scoped HUD for [pi](https://pi.dev).

Taskboard keeps multi-step work inspectable while `presentation` owns collapsed tool history:

- a compact editor-above HUD for the goal, task progress, current-step time, and blocker
- a live task panel toggled by clicking the folded widget or its expanded heading in fullscreen Pi
- a one-shot, read-only `/taskboard inspect` summary
- expandable `process_update` history without repeating the snapshot currently visible in the HUD

## Install

Install the `terrific-pi` root package. It preserves the required load order between Taskboard and Presentation:

```bash
pi install /path/to/terrific-pi
```

Reload Pi after changing packages:

```text
/reload
```

## Behavior

The extension registers one model-facing tool, `process_update`. The model uses it only for work with at least three meaningful user-visible steps and publishes a complete snapshot at milestones. Simple answers leave no task state behind; passive runtime activity appears only with `activityMode: "full"`.

Snapshots support:

- `running`, `waiting`, `blocked`, and `completed`. Pi also marks unfinished tasks `interrupted` after cancellation or an error.
- deterministic completion from a verified terminal `git_finalize` receipt: only when every prior step is done and the sole active final step is ready to commit
- batch completion is accepted and atomically persists the final truthful snapshot
- one to five outcome-oriented steps
- a concise update, blocker, verification, and up to five artifacts
- branch-aware restoration through `process-view-state-v1` custom entries, including automatic ID migration for legacy entries
- internal stable step identities that keep timing and usage attached across unambiguous rename, reorder, insert, and delete updates
- monotonic completion: a stable `done` step cannot return to `pending` or `active`, while `failed` steps can retry
- semantic no-op detection that returns `Taskboard unchanged` without writing an entry or resetting telemetry
- extension-owned step timing plus model, token, cache, and cost telemetry without adding model-facing fields

Tool calls execute sequentially. Identity reconciliation, state transitions, and snapshot semantics are fully validated before session or in-memory state changes. Batch progress is accepted as one final snapshot, so an append failure or invalid transition leaves memory, timers, session state, and the Widget unchanged. Repeating an identical normalized snapshot does not append a custom entry or refresh telemetry. The call itself is hidden. A rejected update shows the reason and retains the last valid plan. Expand the tool result to inspect the error. While the HUD owns the current snapshot, its successful collapsed result is suppressed; it reappears after a newer milestone replaces it, or after the completed HUD settles away. Expanded successful details are never suppressed. Pi's `app.tools.expand` binding remains independent.

## HUD

The Widget key is `terrific-pi:taskboard`. The folded heading starts with `▸` and the title, followed by the optional phase, step count and current step time. The second line shows the current action, waiting reason, decision, verification or interruption. Below 48 columns the timer and step label disappear. The step count stays visible. Expand to see individual step markers and tool details.

`taskboard.activityMode` controls runtime activity independently from task state. `taskboard.maxPanelLines` sets the full-panel budget from 8 through 20 (default `15`). Over-budget panels preserve the title/progress, current or failed steps, blocker, verification, and latest update before ordinary pending/done steps or runtime details; hidden rows receive a classified summary.

Click ▸ to expand and ▾ to collapse without changing the saved mode. Pi regular mode and terminals without mouse forwarding can use `/taskboard`, `/taskboard full`, `/taskboard compact` and `/taskboard inspect`. No task shortcut is registered. Existing `toggleShortcut` values are ignored.

Existing `processView` config is read only when `taskboard` is absent; the next `/taskboard default <mode>` migrates it atomically:

- `full` (default): show passive activity when there is no plan. Folded tasks show recent tool failures when room permits. Expand for active tools, recent outcomes and runtime details.
- `task`: hide passive and collapsed runtime activity; expanded task panels still show it for inspection. Use it only when another stable activity surface is enabled.
- `off`: hide runtime activity entirely while retaining task state.

Taskboard writes only the `taskboard` object and preserves unknown legacy fields during that migration.

When the Taskboard live panel is expanded, compact mode switches to a detailed view with:

- goal status, labeled current-step position, total task time, and current-step time
- every step's completion state, active time, turns, ↑input ↓output, and model when available
- task-local input/output/cache/cost totals and runtime activity when `activityMode` is not `off`
- the latest blocker, update, verification, or artifact labels

LLM turn wall-clock (current turn / session) stays in statusline `duration`; Taskboard only shows task/step active time and usage totals.

The panel uses at most half the terminal height, up to `taskboard.maxPanelLines`. Below 48 columns or 16 rows the expanded list drops its border. Below 8 rows the compact fallback applies. Step time pauses while Waiting, Blocked, or Interrupted and resumes if the same stable step becomes active again.

When activity is visible, only `read`, `edit`, `write`, `grep`, `find`, and `ls` may show a sanitized path. Paths outside the workspace show only their basename. `bash` never shows its command, and unknown tools never serialize arguments or results.

## Commands

```text
/taskboard              TUI manager: summary, view mode, global default, live-panel expansion, confirmed clear
/taskboard compact      compact by default, click to expand
/taskboard full         expand by default, click the heading to collapse
/taskboard off          hide the HUD while retaining state and receipts
/taskboard inspect      print every step, fact field, artifact label, and telemetry once without changing state
/taskboard clear        TUI confirmation, then write a tombstone and clear the current task
/taskboard default <mode>  save compact|full|off for new session branches
```

Outside TUI mode, bare `/taskboard` reports the current summary and `/taskboard clear` refuses without TUI confirmation. `/taskboard inspect` emits the same plain-text detail in TUI, RPC, and print modes without changing the saved view mode or appending task state. View mode is stored per session branch. `taskboard.defaultViewMode` in `~/.pi/agent/terrific.json` supplies the initial mode only when a branch has no saved Taskboard state; `/taskboard default <mode>` writes that global default. Pi's default `Ctrl+O` remains bound to `app.tools.expand` and does not affect the Taskboard live panel.

## Compatibility Window

| Contract | Policy |
|----------|--------|
| `process_update`, `process-view-state-v1`, `process-view-context` | Durable tool/session contracts; no planned removal |
| `/process` | Removed in Taskboard `0.2.0`; use `/taskboard` |
| `processView`, legacy `process` status | Read-only migration compatibility for existing config and sessions |

Use `/taskboard` and the `taskboard` config/status keys for all new integrations. Running `/taskboard default <mode>` migrates the legacy config object atomically.

## Lifecycle

With a matching active `pi-goal` v1 branch record, each plan covers one phase. Completion seals only that phase. The next distinct valid plan starts a new phase with fresh timing and IDs. Repeated updates and continuation events do not advance it. History comes from the current branch and is available through `/taskboard inspect`. Only pi-goal changes the overall goal status. A paused or budget-limited goal stops the timer without claiming pending work succeeded.

- Legacy snapshots without internal step IDs are migrated and written back once on restore; IDs remain absent from model parameters, HUD text, and context reminders.
- A new ordinary request outside an active goal writes a tombstone before starting, so old Waiting or Blocked state cannot reappear if the new request never calls `process_update`.
- Unfinished state from the previous request or a compaction is injected into the next provider context once, as a bounded hidden `process-view-context` message.
- The reminder contains only title, status, steps, and blocker. It is not written to the session and may not appear as a separate item in `/context` accounting.
- A running snapshot becomes Waiting after `agent_settled`, shutdown/reload, or recovery of a stale running entry. The only automatic completion path is a validated `git_finalize` receipt for an eligible final process step; a partial requested push marks that step failed and keeps the task Waiting.
- Active-step timing pauses in Waiting, Blocked, or Interrupted state, so offline time is not counted; a one-second UI tick runs only while a timed Widget is visible.
- Finalized assistant messages add their real provider/model usage to extension-owned task telemetry; telemetry never relies on model-authored values.
- `aborted` or `error` becomes Interrupted only if still final at `agent_settled`. Automatic retry clears the pending interruption.
- Completed HUD state hides at settled except during an unfinished linked goal.

Tree navigation and resume reconstruct only the selected branch. Active tool telemetry is always reset because prior-process tools cannot still be running.

## Integration

- `statusline`: the `taskboard` status key distinguishes external Waiting from Blocked on user input when the engine is idle. Statusline also accepts legacy `process` while old sessions or extensions finish migration.
- `presentation`: its display-only native renderer owns collapsed tool rows and its file ledger projects ordinary successful file-change receipts onto one native tool row; `process_update.artifacts` remains for tests, screenshots, URLs, commits, and reports.
- `mode`: ask/plan may remove the custom tool. Taskboard does not widen permissions.
- `fast`: no provider request or header changes.
- `context`: only the bounded one-shot lifecycle reminder described above.
- `btw`: isolated sessions do not write Taskboard state into the main session.

## Privacy And Failure Handling

- No network requests, command execution, workspace writes, or artifact storage; the only timer is the one-second visible-HUD repaint tick described above.
- No reasoning text, bash command, unknown arguments, tool result bodies, credential, or URL query is copied into the HUD.
- Model/token/cache/cost fields come only from Pi's finalized assistant metadata; model-authored text cannot supply them.
- All model-controlled text is stripped of terminal/control sequences and bounded before display.
- Custom entries are not sent to the model; only the one-shot reduced reminder enters provider context.
- Widget failures are notified once and do not roll back a successfully persisted tool result.
- Corrupt persisted state fails closed and is reported once.

## Develop

```bash
cd packages/interface/taskboard
npm install
npm run check
```

The package has no runtime dependency beyond Pi's peer APIs and TypeBox supplied by Pi.

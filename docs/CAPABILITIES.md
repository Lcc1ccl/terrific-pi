# terrific-pi Core Capabilities

This document is the current capability map for the core `terrific-pi` distribution. Historical rationale remains in `SESSION_LESSONS.md` and feature plans.

## Package Map

| Domain | Package | Entry | Responsibility |
|---|---|---|---|
| Interface | statusline | `/statusline`, automatic footer | Sole status-widget owner; model/editor metadata, usage, settled-run metrics/notification, context, active-branch compaction count, Git, runtime, and footer layout |
| Interface | appearance | `/appearance`, startup | Header and editor surfaces only |
| Interface | taskboard | `/taskboard`, `/taskboard inspect`, `process_update` | Structured task milestones, stable step telemetry, monotonic state, and a budgeted task HUD |
| Interface | presentation | `/presentation`, `/changes`, automatic renderers | OMP/classic transcript projection, exploration summaries, system entries and request-scoped file review |
| Session control | mode | `/mode` | ask/plan/edit/auto tool policy |
| Session control | fast | `/fast` | GPT/OpenAI Responses priority-tier preference and effective state |
| Session control | context | `/context` | Context occupancy inspection and explicit confirmed compaction |
| Session control | model-profile | `/profile` | Short model+thinking profiles and session/global application |
| Runtime | auxiliary | `/aux`, `aux_summarize`, `web_research`, `git_finalize` | Bounded side-model routes and canonical usage |
| Runtime | btw | `/btw` | Isolated no-tool side-channel Q&A |

The root Pi manifest loads these ten extension entries and ships the `ink-paper-dark` / `ink-paper-light` and `obsidian-mist-dark` / `obsidian-mist-light` theme pairs (`themes/`).

## Ownership Contracts

| Surface or fact | Owner |
|---|---|
| Footer | statusline |
| Header/editor | appearance |
| Task state/HUD | taskboard |
| Assistant/user/tool transcript projection and file receipts | presentation |
| Tool permission policy | mode |
| Priority request mutation | fast |
| Auxiliary usage ledger | auxiliary |

Dedicated status keys are not duplicated into generic progress. Presentation's OMP profile is display-only: it does not own root TUI, terminal/session/provider streaming, themes, statusline, working indicators, tool execution, permissions, sandboxing, or model context. Runtime code has no cross-component source imports; integrations use Pi status, events, and session entries. While Appearance owns the editor, Statusline `LINE0` renders at its top-left and `LINE1` at its bottom-right through the versioned bridge; `LINE2`-`LINE4` remain footer rows. Without an active Appearance editor owner, all five lines fall back to the footer in order. Auxiliary usage remains Auxiliary-owned and is never merged into Statusline main-session totals.

OMP user messages use a single-column accent left rail (`▎`) on the theme's `userMessageBg` surface when `userMessageBox` is enabled. Native Markdown renders at the inset width; outer padding is replaced while internal blank lines, theme background and OSC prompt zones are preserved. Disabling the setting restores the native band. Structured OMP tool blocks retain their rounded frames with calm `borderMuted` borders and native `toolDiff*` / `toolOutput` tokens. Appearance keeps its rounded editor frame and `LINE0`/`LINE1` bridge with a calm `borderMuted` border for normal prompts (retaining host border coloring for `!` bash mode). This is surface-owned and does not alter the global theme.

Presentation leaves `process_update`, `subagent`, and `subagent_wait` on their native renderers so their owners retain live status and compact result behavior. In particular, async launch instructions are not repackaged into an OMP input-like card.

OMP compact tools default to `presentation.exploration: "summary"` for successful read/search/list groups; `"preview"` restores detailed previews. Failed exploration targets remain separate. Pi owns expansion and scrolling. `/changes` reads the current request's anchored `presentation-artifact-state-v2` receipt and subsequent successful `process_update` results on the active branch. Automatic Taskboard snapshots cannot attest verification. The command does not run checks, store patches or compute a branch diff. Taskboard prioritizes questions in compact mode and caps the full panel at half the terminal height. Statusline distinguishes `Blocked` from `Waiting` at rest.

Statusline context text and bars use occupied tokens divided by the current registry model's configured context window. `/context` uses the same model metadata and shows the conservative output/reserve budget separately. Main-session cost is an estimate recomputed per assistant message with that message's provider/model and current registry rates (including Pi's pricing tiers); unavailable models retain their stored cost. Fast persists `terrificFastPricing` v1 on new eligible assistant messages (`serviceTier`, `multiplier`, `source`): response evidence takes precedence over the dispatched request, with Pi's Codex default-tier fallback. Priority uses 2× standard rates (2.5× for `gpt-5.5`); flex uses 0.5×. Statusline applies the saved multiplier exactly once when repricing, without using the current Fast toggle or guessing historical tiers. Model selection, session lifecycle refreshes, and `/statusline reload` refresh the totals without rewriting history; `turn_end` includes finalized message pricing after persistence.

## Configuration

Statusline uses the host theme for its visual hierarchy: the model and final path component are bold accent anchors, reasoning keeps its native thinking color, and cost, settled TPS, and cost-rate numbers stay neutral (`text`) rather than borrowing heading, active, or warning hues. Parent paths, icons, units, currency symbols, idle state, filled bar blocks, and progress text are secondary (`muted`); separators and empty bar slots are `dim`; branch names and ordinary values are neutral. Fast icons retain the bright `warning` color as an enabled-mode indicator; the plain-text label stays secondary. Git diff signs remain visible without alarm colors. Block context bars (`[████░░░░]`) and usage warning thresholds (70%/90%) are unchanged. Non-minimal input/output totals form one space-separated group. This is a rendering-only policy: saved widget placement, Appearance ownership, and the editor bridge are unchanged; other themes retain their own hues.

| File | Sections or data |
|---|---|
| `terrific.json` | appearance, auxiliary, btw, context, fast, mode, modelProfile, presentation, taskboard |
| `statusline.json` | `LINE0`-`LINE4` widget placement, display settings, and settled-run notification |
| `settings.json` | root package entry and Pi model defaults |
| `models.json` | custom providers/models and provider-sync output |

All section writers preserve unknown sibling sections without a shared runtime library. Taskboard uses `maxPanelLines` and Pi's native fullscreen component clicks. The retired `toggleShortcut` setting is ignored. A branch-local `pi-goal` v1 record scopes plans of up to five steps to successive phases. Taskboard never writes goal state. Auxiliary owns its usage ledger and native research and summary receipts, including their compact presentation.

## Optional Integrations

- Auxiliary Web Research delegates through the fixed reviewed `pi-subagents` source and uses `pi-web-access` tools. Results keep 3–8 distinct source URLs within 12,000 characters.
- Missing optional packages fail explicitly without blocking the other core features.

## Distribution

- One root Git/npm package and one SemVer cover all core components.
- Nested component packages are private development/test boundaries.
- Snapshot, custom offline archive, restore installer, and manifest-generation scripts are retired.

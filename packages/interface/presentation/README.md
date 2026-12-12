# presentation

Low-noise Pi transcript presentation with one display owner per fact.

`presentation` does not register, replace, or execute built-in tools. It keeps Pi's native tool definitions, schemas, permissions, inputs, results, message history, and Markdown renderer intact, then applies a guarded display-only compatibility layer to native assistant-, user-, and tool-message components.

## Install

Install the `terrific-pi` root package; its manifest loads Taskboard before Presentation:

```bash
pi install /path/to/terrific-pi
```

No external transcript or tool-display fork is required.

## Behavior

The default `omp` style changes transcript projection only:

- When `userMessageBox` is enabled, user messages use a complete heavy-line, bold accent-colored frame (`┏━┓`, `┃`, `┗━┛`) with a `❯ You` title. Pi still renders the Markdown at the inset width; only outer padding is replaced by the frame. Internal blank lines, native background and OSC 133/633 prompt zones are preserved. Disabling the setting restores the native shaded band.
- Hidden thinking uses the OMP starburst pulse only while the assistant stream currently ends in thinking. Real streamed usage may add token count and rolling speed; final history removes the pulse, speed, hidden-thinking placeholder, and Pi's leading assistant spacer. Final assistant Markdown remains Pi-native.
- Successful runs of `read`, `grep`, `find` and `ls` take at most two rows per group: the first search term, counts, and representative paths. Failures keep a separate target and error. Writes, Bash, other tools, registered Skill loads and turn boundaries break grouping. `/presentation exploration preview` restores read trees and bounded search/list previews.
- Bash, edit/write and generic tools keep bounded state blocks with privacy filtering before truncation. `process_update`, `subagent` and `subagent_wait` remain native.
- `Ctrl+O` (or the configured `app.tools.expand` binding) always restores Pi's native tool call/result view. OMP artifact anchors keep the collapsed tool block plus one request-level net file receipt; expanded output is native-only.

The `classic` style preserves the earlier presentation behavior: framed user messages, single-line compact Bash/tool states, and combined read/search/list exploration summaries. Switching styles is dynamic and does not rewrite session history.

Successful file changes remain one request-scoped net receipt projected onto the final contributing native tool row. Durable v2 receipts retain full-set counts and diff totals but persist at most 100 file rows and 64 KiB; omitted rows are reported explicitly. Known read-only and control tools never receive file-change receipts; unknown custom tools remain eligible because Pi exposes no mutation metadata. Orphan historical anchors are ignored, and resume/tree hydration follows Pi's compaction-aware transcript entries. Exact registered Skill reads keep their `Skill(name)` identity. Legacy projection entries remain hidden so restored sessions do not duplicate native history.

`/changes` opens the latest request's receipt on the active branch. It identifies pre-existing edits, missing Git comparisons, unavailable counts and omitted files. Taskboard checks and unfinished steps are **reported** evidence recorded after the last change, not newly executed tests. A new user request starts empty. The panel reads session metadata only; it cannot reconstruct a net patch or show branch totals. Use Up/Down or PageUp/PageDown to scroll, and Escape to return to the editor (Pi's configured selection keys apply).

Compatibility patches are all-or-nothing for `AssistantMessageComponent.prototype.render`, `UserMessageComponent.prototype.render`, and `ToolExecutionComponent.prototype.render`. Any Pi version with the required component constructors and methods is accepted; missing exports or methods fall back to native output with one warning. Patch ownership remains reference-counted and compare-and-swap on unload.

Presentation does not own Pi root TUI, terminal/session/provider streaming, themes, statusline, header, editor, footer, widgets, working indicator, tool execution, permissions, sandboxing, or model context. OMP-derived pulse glyphs are attributed under MIT in `lib/LICENSES/oh-my-pi-MIT.txt`.

## Configuration

Configuration shares `$PI_CODING_AGENT_DIR/terrific.json` (normally `~/.pi/agent/terrific.json`):

```json
{
  "presentation": {
    "enabled": true,
    "style": "omp",
    "exploration": "summary",
    "workspace": true,
    "systemEvents": true,
    "artifacts": true,
    "userMessageBox": true,
    "compactTools": true,
    "maxExpandedArtifacts": 8
  }
}
```

`style` defaults to `"omp"`; use `"classic"` for the prior transcript projection. `userMessageBox` controls the OMP heavy frame or classic user frame, while `compactTools: false` restores native collapsed tool rows in either style. Runtime toggles are dynamic and file receipts remain available when compact tools are disabled.

Malformed JSON fails closed for this extension and is reported once. `/presentation` changes only the `presentation` section atomically.

## Commands

```text
/presentation                 # TUI configuration menu
/presentation config          # explicit menu entry
/presentation status          # effective config and integration state
/presentation on|off          # master display switch
/presentation style omp|classic
/presentation exploration summary|preview  # OMP compact tools only
/changes                       # read-only receipt and reported verification
/presentation workspace on|off # workspace entry
/presentation system on|off    # system event entries
/presentation user on|off      # user-message frame
/presentation tools on|off    # compact tool rows
/presentation artifacts on|off
/presentation reset           # restore presentation defaults
```

## Develop

```bash
cd packages/interface/presentation
npm run check
```

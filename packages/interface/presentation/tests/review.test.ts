import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { requestReview, reviewPanel } from "../lib/review.ts";
import { PRESENTATION_ARTIFACT_STATE_ENTRY_TYPE, type PresentationArtifactState } from "../lib/types.ts";

const user = { type: "message", message: { role: "user" } };
const anchor = { type: "message", message: { role: "toolResult", toolCallId: "edit-1" } };
const receipt = (patch: Partial<PresentationArtifactState> = {}) => ({
	type: "custom", customType: PRESENTATION_ARTIFACT_STATE_ENTRY_TYPE,
	data: {
		version: 2, requestId: "req", receiptId: "receipt", revision: 1, anchorToolCallId: "edit-1",
		files: [{ path: "src/a.ts", operation: "modified", additions: 2, deletions: 1, sources: ["edit"], preExisting: true }],
		successfulWrites: 1, failedWrites: 0, gitReconciled: true, startedAt: 1, revisedAt: 2, ...patch,
	},
});
const task = { type: "custom", customType: "process-view-state-v1", data: { version: 1, cleared: false, snapshot: {
	version: 1, verification: "12 tests passed\u001b[2J", steps: [{ status: "pending", text: "Device check" }],
	artifacts: [{ kind: "test", label: "unit", ref: "/secret/private" }],
} } };

const reported = { type: "message", message: { role: "toolResult", toolName: "process_update", isError: false, details: task.data.snapshot } };

test("review ignores inherited verification on settle, view changes and failed reports", () => {
	const settled = { ...task, data: { ...task.data, snapshot: { ...task.data.snapshot, status: "waiting", updatedAt: 8 } } };
	const history = [user, task, reported, anchor, receipt(), settled];
	for (const extra of [[], [task], [{ ...reported, message: { ...reported.message, isError: true } }]]) {
		const output = requestReview([...history, ...extra]).join("\n");
		assert.match(output, /No verification recorded after the last change/);
		assert.doesNotMatch(output, /tests passed|test: unit/);
	}
	assert.match(requestReview([...history, reported, settled]).join("\n"), /12 tests passed/);
});

test("review stays on the last request, uses the latest anchored revision and never borrows evidence", () => {
	const entries = [user, anchor, receipt(), task, reported];
	const lines = requestReview(entries).join("\n");
	assert.match(lines, /src\/a.ts.*pre-existing.*\+2.*-1/);
	assert.match(lines, /12 tests passed/);
	assert.match(lines, /unit/);
	assert.match(lines, /Pending.*Device check/);
	assert.doesNotMatch(lines, /secret|\u001b/);
	assert.doesNotMatch(requestReview([...entries, { ...task, data: { cleared: true, version: 1 } }]).join("\n"), /tests passed/);
	assert.doesNotMatch(requestReview([...entries, user]).join("\n"), /a.ts|tests passed/);
	assert.doesNotMatch(requestReview([...entries, receipt({ revision: 2, anchorToolCallId: "missing" })]).join("\n"), /src\/a/);
	const reverted = requestReview([...entries, receipt({ revision: 2, reverted: true, files: [] })]).join("\n");
	assert.match(reverted, /reverted/i);
	assert.doesNotMatch(reverted, /src\/a|tests passed/);
	assert.match(requestReview([user, anchor, receipt()]).join("\n"), /No verification/);
	assert.match(requestReview([user, anchor, receipt({ revision: 2, reverted: true, files: [] }), receipt()]).join("\n"), /reverted/i);
	assert.match(requestReview([user, anchor, receipt({ totalFiles: 7, omittedFiles: 6, truncated: true })]).join("\n"), /6 .*omitted/);
});

test("review scrolls within the viewport, wraps long paths and closes via configured cancel", () => {
	let closed = false;
	let height = 16;
	const body = ["首页", ...Array.from({ length: 40 }, (_, i) => `src/${"目录/".repeat(8)}${i}.ts`), "last.ts"];
	const panel = reviewPanel(body, () => height, { fg: (_c, s) => s, bold: s => s },
		(data, action) => data === action, () => {}, () => { closed = true; });
	for (const width of [48, 60, 71, 72, 80, 120]) {
		const rows = panel.render(width);
		assert.ok(rows.length <= height - 2 && rows.every(line => visibleWidth(line) <= width));
		assert.match(rows.join("\n"), /首页/);
	}
	panel.handleInput("tui.select.pageDown");
	assert.doesNotMatch(panel.render(48).join("\n"), /首页/);
	for (let i = 0; i < 30; i++) panel.handleInput("tui.select.pageDown");
	assert.match(panel.render(48).join("\n"), /last.ts/);
	height = 24;
	assert.match(panel.render(80).join("\n"), /last.ts/);
	panel.handleInput("tui.select.cancel");
	assert.ok(closed);
});

test("review panel paints all four border edges consistently with borderMuted", () => {
	const calls: Array<[string, string]> = [];
	const panel = reviewPanel(["1 changed · this request", "", "M  src/a.ts  +2 -1"], () => 12, {
		fg: (c, s) => { calls.push([c, s]); return s; },
		bold: s => s,
	}, () => false, () => {}, () => {});
	panel.render(48);
	assert.ok(calls.some(([c, s]) => c === "borderMuted" && s === "╭"));
	assert.ok(calls.some(([c, s]) => c === "borderMuted" && s === "│"));
	assert.ok(calls.some(([c, s]) => c === "borderMuted" && s.startsWith("╰")));
	assert.equal(calls.some(([c, s]) => c === "accent" && (s.includes("╭") || s.includes("╰"))), false);
});

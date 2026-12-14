import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";

import {
	formatTaskboardLines,
	formatToolResultLines,
	renderToolResult,
	type ProcessTheme,
} from "../lib/render.ts";
import type { TaskboardRenderState, ProcessSnapshot } from "../lib/types.ts";

const plainTheme: ProcessTheme = {
	fg: (_color, text) => text,
	bold: (text) => text,
};
const NOW = 1_726_000_000_000;

function usage(input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0) {
	return { input, output, cacheRead, cacheWrite, cost };
}

function telemetry() {
	return {
		turns: 3,
		usage: usage(43_000, 2_400, 31_000, 500, 0.42),
		models: ["openai/gpt-5.6-sol"],
		steps: [
			{ text: "Inspect naming", activeMs: 12_000, turns: 1, usage: usage(12_000, 600, 9_000), models: ["openai/gpt-5.6-sol"] },
			{ text: "Apply changes", activeMs: 0, activeSince: NOW, turns: 2, usage: usage(31_000, 1_800, 22_000, 500, 0.42), models: ["openai/gpt-5.6-sol"] },
			{ text: "Validate workbook", activeMs: 0, turns: 0, usage: usage(), models: [] },
			{ text: "Summarize results", activeMs: 0, turns: 0, usage: usage(), models: [] },
		],
	};
}

function snapshot(overrides: Partial<ProcessSnapshot> = {}): ProcessSnapshot {
	return {
		version: 1,
		title: "Update reward configuration",
		status: "running",
		steps: [
			{ text: "Inspect naming", status: "done" },
			{ text: "Apply changes", status: "active" },
			{ text: "Validate workbook", status: "pending" },
			{ text: "Summarize results", status: "pending" },
		],
		update: "Located the conflicting configuration",
		artifacts: [
			{ kind: "file", label: "Bonus_Config.xlsx", ref: "/secret/Bonus_Config.xlsx" },
			{ kind: "report", label: "revision.md" },
		],
		startedAt: 1,
		updatedAt: 2,
		...overrides,
	};
}

function state(overrides: Partial<TaskboardRenderState> = {}): TaskboardRenderState {
	return {
		viewMode: "compact",
		activityMode: "full",
		snapshot: snapshot(),
		telemetry: telemetry(),
		expanded: false,
		now: NOW + 65_000,
		activity: {
			stage: "running_tools",
			activeTools: [
				{ callId: "1", toolName: "edit", label: "Bonus_Config.xlsx", startedAt: NOW + 61_000 },
				{ callId: "2", toolName: "bash", label: "bash", startedAt: NOW + 63_000 },
				{ callId: "3", toolName: "read", label: "revision.md", startedAt: NOW + 64_000 },
			],
		},
		...overrides,
	} as TaskboardRenderState;
}

function assertFits(lines: string[], width: number): void {
	for (const line of lines) {
		assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}: ${line}`);
	}
}

describe("formatTaskboardLines", () => {
	it("separates the title from the first progress field even without a phase", () => {
		const task = snapshot({ title: "TonyWhere 启动", steps: [
			{ text: "检查项目", status: "done" }, { text: "整理提纲", status: "done" }, { text: "讨论首版需求", status: "active" },
		] });
		const metrics = telemetry();
		metrics.steps[2] = { ...metrics.steps[2]!, text: "讨论首版需求", activeMs: 1_257_000 };
		const hud = state({ snapshot: task, telemetry: metrics });
		assert.deepEqual(formatTaskboardLines(hud, 76, plainTheme), ["▸ TonyWhere 启动 · 步骤 3/3 · 20m57s", "  讨论首版需求"]);
		assert.equal(formatTaskboardLines(hud, 28, plainTheme)[0], "▸ TonyWhere 启动 · 3/3");
	});

	it("reclaims the space inside the phase label before clipping a title at 28 columns", () => {
		const task = snapshot({ title: "暂存架与附件", phase: { goalId: "g", index: 2 } });
		const hud = state({ snapshot: task });
		assert.equal(formatTaskboardLines(hud, 28, plainTheme)[0], "▸ 暂存架与附件 · 阶段2 · 2/4");
		assert.equal(formatTaskboardLines(hud, 29, plainTheme)[0], "▸ 暂存架与附件 · 阶段 2 · 2/4");
	});

	it("keeps only the disclosure, title and progress in the folded heading", () => {
		const task = snapshot({ title: "Finder 剪切验收", phase: { goalId: "g", index: 1 } });
		for (const width of [32, 48, 60, 80, 120]) {
			const rows = formatTaskboardLines(state({ snapshot: task }), width, plainTheme);
			assert.deepEqual(rows, [width < 48 ? "▸ Finder 剪切验收 · 阶段 1 · 2/4" : "▸ Finder 剪切验收 · 阶段 1 · 步骤 2/4 · 1m05s", "  Apply changes"]);
			assertFits(rows, width);
		}
	});

	it("keeps the decision ahead of a recent success and reserves space for the transcript", () => {
		const blocked = state({
			snapshot: snapshot({ status: "blocked", blocker: "请选择紧凑或详细视图" }),
			activity: { stage: "settled", activeTools: [], recentOutcome: { toolName: "read", label: "src/a.ts", isError: false, finishedAt: NOW } },
		});
		for (const width of [48, 60, 71, 72, 80, 120]) {
			const rows = formatTaskboardLines(blocked, width, plainTheme);
			assert.deepEqual(rows, ["▸ Update reward configuration · 步骤 2/4", "  请选择紧凑或详细视图"]);
			const short = formatTaskboardLines({ ...blocked, expanded: true }, width, plainTheme, 16);
			assert.ok(short.length <= 8);
			assert.match(short.join("\n"), /Need: 请选择紧凑或详细视图/);
			assertFits(short, width);
		}
	});

	it("gives a waiting reason priority over routine activity in a two-line HUD", () => {
		const paused = state({ snapshot: snapshot({ status: "waiting", update: "Waiting for CI" }) });
		assert.match(formatTaskboardLines(paused, 60, plainTheme)[1]!, /Waiting for CI/);
	});

	it("never exceeds target widths or compact line limits", () => {
		for (const width of [40, 60, 72, 80, 100, 120]) {
			const lines = formatTaskboardLines(state(), width, plainTheme);
			assertFits(lines, width);
			assert.ok(lines.length <= 4, `${width} columns produced ${lines.length} lines`);
		}
	});

	it("renders a passive stage without inventing a structured plan", () => {
		const lines = formatTaskboardLines({
			viewMode: "compact",
			activityMode: "full",
			activity: { stage: "analyzing", activeTools: [] },
			expanded: false,
			now: NOW,
		}, 80, plainTheme);
		assert.deepEqual(lines, ["● Analyzing request"]);
		assert.deepEqual(formatTaskboardLines({
			viewMode: "compact",
			activityMode: "full",
			activity: { stage: "settled", activeTools: [] },
			expanded: false,
			now: NOW,
		}, 80, plainTheme), []);
	});

	it("suppresses duplicate activity according to activity mode", () => {
		const activity = {
			stage: "running_tools" as const,
			activeTools: [{ callId: "bash-1", toolName: "bash", label: "bash private command", startedAt: NOW }],
		};
		assert.deepEqual(formatTaskboardLines({
			viewMode: "compact",
			activityMode: "task",
			activity: { stage: "analyzing", activeTools: [] },
			expanded: false,
			now: NOW,
		}, 80, plainTheme), []);

		const taskCollapsed = formatTaskboardLines(state({ activityMode: "task", activity }), 100, plainTheme).join("\n");
		assert.doesNotMatch(taskCollapsed, /bash private command/);
		const taskExpanded = formatTaskboardLines(state({ activityMode: "task", activity, expanded: true }), 100, plainTheme).join("\n");
		assert.match(taskExpanded, /Active: bash private command/);

		const offExpanded = formatTaskboardLines(state({ activityMode: "off", activity, expanded: true }), 100, plainTheme).join("\n");
		assert.doesNotMatch(offExpanded, /bash private command/);
	});

	it("keeps the action on its own line even on a wide screen", () => {
		const lines = formatTaskboardLines(state(), 120, plainTheme);
		assert.deepEqual(lines, ["▸ Update reward configuration · 步骤 2/4 · 1m05s", "  Apply changes"]);
		const expanded = formatTaskboardLines(state({ expanded: true }), 120, plainTheme).join("\n");
		assert.match(expanded, /Active: edit Bonus_Config\.xlsx/);
		assert.match(expanded, /Update: Located the conflicting configuration/);
	});

	it("preserves the entire decision, action and inspect command before labels on short phones", () => {
		const blocker = "确认每个附件上限20MB或50MB";
		const active = "核对每个附件上限20MB或50MB";
		const steps = [...snapshot().steps, { text: "Extra", status: "pending" as const }];
		steps[1]!.text = active;
		for (const width of [28, 32]) {
			const board = state({ snapshot: snapshot({ steps, status: "blocked", blocker }), history: [snapshot()] });
			const folded = formatTaskboardLines(board, width, plainTheme, 14);
			const open = formatTaskboardLines({ ...board, expanded: true }, width, plainTheme, 14);
			assert.ok(folded.join("").includes(blocker));
			assert.ok(open.join("").includes(blocker));
			assert.ok(open.join("").includes(active));
			assert.ok(open.at(-1)?.includes("/taskboard inspect"));
			assert.ok(formatTaskboardLines(state({ snapshot: snapshot({ steps }) }), width, plainTheme, 14).join("").includes(active));
			assertFits(open, width);
		}
	});

	it("keeps CJK actions on a separate line on phones and expands on short screens", () => {
		const task = state({ snapshot: snapshot({ title: "Folderit：从实际使用路径打磨应用和官网", steps: [
			{ text: "核对基线", status: "done" }, { text: "复测并核对缺口", status: "active" }, { text: "提交", status: "pending" },
		] }) });
		for (const width of [28, 32, 40, 48, 60, 80, 120]) for (const height of [14, 24]) {
			const lines = formatTaskboardLines(task, width, plainTheme, height);
			assertFits(lines, width);
			assert.equal(lines[1], "  复测并核对缺口");
			assert.match(lines[0]!, /^▸ Folderit.*2\/3/);
			if (width < 48) assert.doesNotMatch(lines.join(""), /Running|1m05s/);
			const open = formatTaskboardLines({ ...task, expanded: true }, width, plainTheme, height);
			assertFits(open, width);
			assert.ok(open.length <= height / 2);
			assert.match(open.join(""), /▾.*复测并核对缺口/);
			if (height === 14 || width < 48) assert.doesNotMatch(open.join(""), /[╭│]/);
		}
	});

	it("keeps progress and elapsed time visible in narrow compact layouts", () => {
		const lines = formatTaskboardLines(state({
			activity: {
				stage: "running_tools",
				activeTools: [{ callId: "1", toolName: "edit", label: "a.ts", startedAt: NOW + 64_000 }],
			},
		}), 60, plainTheme);
		assert.ok(lines.length <= 3);
		assert.match(lines[0]!, /步骤 2\/4 · 1m05s$/);
		assert.equal(lines[1], "  Apply changes");
		assertFits(lines, 60);
	});

	it("shows short task copy and the progress counter together on narrow terminals", () => {
		const task = snapshot({
			title: "移动终端进度验收",
			status: "blocked",
			steps: [{ text: "检查终端 👩🏽‍💻 Cafe\u0301", status: "active" }],
			blocker: "等待用户确认后继续修复",
		});
		for (const width of [32, 40, 52, 60]) {
			const lines = formatTaskboardLines(state({ snapshot: task }), width, plainTheme);
			assertFits(lines, width);
			assert.match(lines[0]!, /^▸ 移动终端进度验收 · (?:步骤 )?1\/1$/);
			assert.equal(lines[1], "  等待用户确认后继续修复");
			assert.equal(lines.length, 2);
		}
		assert.match(formatTaskboardLines(state({ snapshot: task, expanded: true }), 40, plainTheme)[0]!, /移动终端进度验收/);
	});

	it("shows the full 24-column update and check in a 32-column HUD", () => {
		const detail = "已经通过窄终端的验收检查";
		assert.equal(visibleWidth(detail), 24);
		for (const field of ["update", "verification"] as const) {
			const steps = snapshot().steps.map(step => ({ ...step, status: "done" as const }));
			const task = snapshot({ status: "completed", steps, update: undefined, [field]: detail });
			const hud = state({ snapshot: task });
			const lines = formatTaskboardLines(hud, 32, plainTheme);
			assertFits(lines, 32);
			assert.match(lines[0]!, /4\/4$/);
			assert.equal(lines[1], `  ${detail}`);
			assert.match(formatTaskboardLines(hud, 32, plainTheme, 14)[1]!, new RegExp(detail));
		}
	});

	it("enforces semantic line budgets without letting telemetry hide facts", () => {
		const crowdedSnapshot = snapshot({
			status: "blocked",
			steps: [
				{ text: "Completed one", status: "done" },
				{ text: "Completed two", status: "done" },
				{ text: "Current work", status: "active" },
				{ text: "Pending one", status: "pending" },
				{ text: "Pending two", status: "pending" },
			],
			blocker: "Need a release decision",
			verification: "Static checks passed",
			update: "Implementation is ready",
		});
		for (const width of [40, 60, 80, 120]) {
			for (const maxPanelLines of [8, 12, 15, 20]) {
				const lines = formatTaskboardLines(state({
					viewMode: "full",
					maxPanelLines,
					snapshot: crowdedSnapshot,
				}), width, plainTheme);
				assertFits(lines, width);
				assert.ok(lines.length <= maxPanelLines, `${width}x${maxPanelLines} produced ${lines.length} lines`);
				assert.match(lines.join("\n"), /Need: Need a release decision/);
			}
		}

		const constrained = formatTaskboardLines(state({
			viewMode: "full",
			maxPanelLines: 12,
			snapshot: crowdedSnapshot,
		}), 80, plainTheme).join("\n");
		assert.match(constrained, /Verification: Static checks passed/);
		assert.match(constrained, /Update: Implementation is ready/);
		assert.match(constrained, /\+\d+ hidden \([^)]*(done|pending)[^)]*\)/);
		assert.doesNotMatch(constrained, /Runtime:.*Need:/s);
	});

	it("uses Taskboard expansion for a responsive live task and runtime panel", () => {
		for (const width of [1, 2, 3, 8, 20, 40, 60, 72, 80, 100, 120]) {
			const responsive = formatTaskboardLines(state({ expanded: true } as Partial<TaskboardRenderState>), width, plainTheme);
			assertFits(responsive, width);
			assert.ok(responsive.length <= 15);
		}
		const lines = formatTaskboardLines(state({ expanded: true } as Partial<TaskboardRenderState>), 110, plainTheme);
		assertFits(lines, 110);
		assert.ok(lines.length <= 15);
		assert.match(lines.join("\n"), /Taskboard.*Running.*Step 2\/4/);
		assert.doesNotMatch(lines.join("\n"), /\d+%/);
		assert.match(lines.join("\n"), /Time: total 1m17s · current 1m05s/);
		assert.match(lines.join("\n"), /Current: Apply changes/);
		assert.doesNotMatch(lines.join("\n"), /Current: Apply changes ·/);
		assert.match(lines.join("\n"), /Tasks/);
		assert.match(lines.join("\n"), /Runtime/);
		assert.match(lines.join("\n"), /openai\/gpt-5\.6-sol/);
		assert.match(lines.join("\n"), /↑43k.*↓2\.4k.*R31k/);
		assert.match(lines.join("\n"), /Inspect naming.*12s/);
		assert.match(lines.join("\n"), /Apply changes.*1m05s/);
		assert.doesNotMatch(lines.join("\n"), /\btok\b|\d+t\b|LLM turns/);
	});

	it("keeps the decision and current step ahead of labels and timing in 48 columns", () => {
		const blocker = "请确认生产环境每个附件上传上限是否为50MB";
		const action = "请核对生产环境每个附件上传上限为50MB";
		const task = snapshot({ status: "blocked", blocker, phase: { goalId: "g", index: 2 } });
		task.steps[1]!.text = action;
		const metrics = telemetry();
		metrics.steps[1]!.text = action;
		const hud = state({ snapshot: task, telemetry: metrics });
		assert.ok(formatTaskboardLines(hud, 48, plainTheme, 24).join("").includes(blocker));
		const open = formatTaskboardLines({ ...hud, expanded: true }, 48, plainTheme, 24);
		assertFits(open, 48);
		assert.ok(open.some(line => line.includes(blocker)));
		assert.ok(open.some(line => line.includes(`● ${action}`)));
	});

	it("keeps step elapsed time visible with a long model identifier", () => {
		const model = `provider/${"model-".repeat(30)}`;
		const base = telemetry();
		const longModelTelemetry = {
			...base,
			models: [model],
			steps: base.steps.map((step) => ({ ...step, models: step.models.length > 0 ? [model] : [] })),
		};
		const lines = formatTaskboardLines(state({ expanded: true, telemetry: longModelTelemetry }), 100, plainTheme);
		const joined = lines.join("\n");
		assert.match(joined, /Time: total .* · current 1m05s/);
		assert.match(joined, /● Apply changes[\s\S]*1m05s/);
	});

	it("keeps the current step position while prioritizing waiting, blocked, and interrupted reasons", () => {
		const waiting = formatTaskboardLines(state({
			snapshot: snapshot({ status: "waiting", update: "Waiting for continuation" }),
			activity: { stage: "settled", activeTools: [] },
		}), 80, plainTheme);
		const heading = "▸ Update reward configuration · 步骤 2/4";
		assert.deepEqual(waiting, [heading, "  等待继续"]);

		const blocked = formatTaskboardLines(state({
			snapshot: snapshot({ status: "blocked", blocker: "Choose the target sheet" }),
			activity: { stage: "settled", activeTools: [] },
		}), 80, plainTheme);
		assert.deepEqual(blocked, [heading, "  Choose the target sheet"]);
		const narrowBlocked = formatTaskboardLines(state({
			snapshot: snapshot({ status: "blocked", blocker: "Choose the target sheet" }),
			activity: { stage: "settled", activeTools: [] },
		}), 60, plainTheme);
		assert.match(narrowBlocked.join("\n"), /Choose the target sheet/);

		const interrupted = formatTaskboardLines(state({
			snapshot: snapshot({ status: "interrupted", update: "Run stopped after an error" }),
			activity: { stage: "settled", activeTools: [] },
		}), 80, plainTheme);
		assert.deepEqual(interrupted, [heading, "  已中断，运行出错"]);
	});

	it("preserves the decision or interruption when the goal pauses or hits its budget", () => {
		for (const [status, label] of [["paused", "目标已暂停"], ["budget_limited", "目标预算用尽"]] as const) {
			for (const task of [snapshot({ status: "blocked", blocker: "请确认是否覆盖同名文件" }), snapshot({ status: "interrupted", update: "Run interrupted" })]) {
				const hud = state({ snapshot: { ...task, phase: { goalId: "g", index: 1 } }, goal: { id: "g", status } });
				for (const width of [28, 80]) {
					const lines = formatTaskboardLines(hud, width, plainTheme, 14);
					assert.equal(lines[1]?.trim(), task.blocker ?? "已中断");
					assert.equal(lines[2]?.trim(), label);
					assertFits(lines, width);
				}
			}
		}
	});

	it("keeps failures visible and omits routine tool success and stage text", () => {
		const success = formatTaskboardLines(state({
			activity: {
				stage: "analyzing_results",
				activeTools: [],
				recentOutcome: { toolName: "edit", label: "a.ts", isError: false, finishedAt: 1 },
			},
		}), 100, plainTheme).join("\n");
		assert.equal(success, "▸ Update reward configuration · 步骤 2/4 · 1m05s\n  Apply changes");

		const failure = state({
			activity: {
				stage: "analyzing_results",
				activeTools: [],
				recentOutcome: { toolName: "bash", label: "bash", isError: true, finishedAt: 1 },
			},
		});
		for (const width of [28, 32, 40, 48, 60, 72, 80, 120]) for (const height of [14, 24]) {
			const rows = formatTaskboardLines(failure, width, plainTheme, height);
			assert.equal(rows[1]?.trim(), "Apply changes");
			assert.equal(rows[2]?.trim(), "Latest tool failed");
			assertFits(rows, width);
		}
	});

	it("pins the detail panel in full mode", () => {
		const lines = formatTaskboardLines(state({
			viewMode: "full",
			snapshot: snapshot({
				status: "completed",
				steps: snapshot().steps.map((step) => ({ ...step, status: "done" })),
				verification: "Workbook checks passed",
			}),
			activity: { stage: "settled", activeTools: [] },
		}), 100, plainTheme);
		assertFits(lines, 100);
		assert.ok(lines.length <= 15);
		for (const text of ["Inspect naming", "Apply changes", "Validate workbook", "Summarize results"]) {
			assert.match(lines.join("\n"), new RegExp(text));
		}
		assert.match(lines.join("\n"), /Taskboard/);
		assert.match(lines.join("\n"), /Verification: Workbook checks passed/);
	});

	it("hides all output in off mode", () => {
		assert.deepEqual(formatTaskboardLines(state({ viewMode: "off" }), 100, plainTheme), []);
	});

	it("uses calm borderMuted frames, warning for blockers, and recessed muted text for completed steps", () => {
		const calls: Array<[string, string]> = [];
		const bolds: string[] = [];
		const trackingTheme: ProcessTheme = {
			fg: (color, text) => { calls.push([color, text]); return text; },
			bold: (text) => { bolds.push(text); return text; },
		};
		formatTaskboardLines(state({ snapshot: snapshot({ status: "completed", steps: snapshot().steps.map((s) => ({ ...s, status: "done" as const })), verification: "Checks passed" }) }), 80, trackingTheme);
		assert.equal(bolds.length, 0);
		assert.ok(calls.some(([c, t]) => c === "muted" && t.includes("Checks passed")));

		calls.length = 0;
		bolds.length = 0;
		formatTaskboardLines(state({ expanded: true, snapshot: snapshot({ status: "blocked", blocker: "Choose palette" }) }), 100, trackingTheme);
		assert.ok(calls.some(([c, t]) => c === "borderMuted" && t.includes("╭")));
		assert.ok(calls.some(([c, t]) => c === "warning" && t.includes("Blocked")));
		assert.ok(calls.some(([c, t]) => c === "muted" && t === "Inspect naming"));
		assert.ok(calls.some(([c, t]) => c === "accent" && t === "●"));
		assert.ok(bolds.includes("Apply changes"));
	});
});

describe("formatToolResultLines", () => {
	it("bounds old collapsed progress without trimming expanded history or artifact data", () => {
		const step = `Pi 检查 👩🏽‍💻 Cafe\u0301 ${"进度记录".repeat(9)} FINISH`;
		const result = { content: [], details: snapshot({
			steps: [{ text: step, status: "active" }],
			blocker: "待确认",
			status: "blocked",
		}) };
		for (const width of [1, 19, 32, 40, 80]) {
			const lines = renderToolResult(result, false, false, plainTheme).render(width);
			assert.equal(lines.length, 1);
			assertFits(lines, width);
			if (width === 32) assert.equal(lines[0], "! 1/1 · 待确认");
		}
		const expanded = renderToolResult(result, true, false, plainTheme).render(32);
		assertFits(expanded, 32);
		assert.match(expanded.join("\n"), /FINISH/);
		assert.match(expanded.join("\n"), /Bonus_Config\.xlsx/);
		assert.equal(result.details.steps[0]?.text, step);
		assert.equal(result.details.artifacts[0]?.ref, "/secret/Bonus_Config.xlsx");
	});
	it("renders current step position consistently in collapsed and expanded receipts", () => {
		const running = snapshot();
		assert.deepEqual(formatToolResultLines({ content: [], details: running }, false, false), [
			"Taskboard · Step 2/4 · Apply changes",
		]);
		assert.match(formatToolResultLines({ content: [], details: running }, true, false)[0] ?? "", /Running · Step 2\/4/);
		const completed = snapshot({
			status: "completed",
			steps: snapshot().steps.map((step) => ({ ...step, status: "done" })),
			update: "Workbook updated and verified",
		});
		assert.deepEqual(formatToolResultLines({ content: [], details: completed }, false, false), [
			"Taskboard done 4/4 · Workbook updated and verified · 2 artifacts",
		]);
	});

	it("expands normalized details without exposing artifact refs", () => {
		const completed = snapshot({
			status: "completed",
			steps: snapshot().steps.map((step) => ({ ...step, status: "done" })),
			verification: "Workbook checks passed",
		});
		const archivedTelemetry = telemetry();
		archivedTelemetry.steps[1]!.activeMs = 65_000;
		delete archivedTelemetry.steps[1]!.activeSince;
		const lines = formatToolResultLines({
			content: [],
			details: { ...completed, telemetry: archivedTelemetry },
		}, true, false);
		assert.equal(lines.slice(1).filter((line) => line.startsWith("✓ ")).length, 4);
		assert.match(lines.join("\n"), /Apply changes.*1m05s/);
		assert.match(lines.join("\n"), /Runtime: openai\/gpt-5\.6-sol.*3 turns.*↑43k.*↓2\.4k/);
		assert.match(lines.join("\n"), /Verification: Workbook checks passed/);
		assert.match(lines.join("\n"), /Artifacts: Bonus_Config\.xlsx · revision\.md/);
		assert.doesNotMatch(lines.join("\n"), /\/secret\//);
	});

	it("falls back to sanitized result content for errors or missing details", () => {
		assert.deepEqual(formatToolResultLines({
			content: [{ type: "text", text: "\u001b[31mInvalid update\r\nretry\u001b[0m" }],
		}, false, true), ["Invalid update retry"]);
		assert.deepEqual(formatToolResultLines({
			content: [{ type: "text", text: "\u001b[0m" }],
		}, false, true), ["Taskboard update failed"]);
		assert.deepEqual(formatToolResultLines({ content: [] }, false, false), ["Taskboard update finished"]);
	});
});

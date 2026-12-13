import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

import { DEFAULT_CONFIG } from "../lib/config.ts";
import {
	fitSegmentsToWidth,
	groupSegmentsByLines,
	plainVisibleWidth,
	renderEditorStatus,
	renderStatusLine,
} from "../lib/render.ts";
import { buildWidgetSegments } from "../lib/widgets.ts";
import type { StatusSnapshot, StatuslineConfig, WidgetLines, WidgetSegment } from "../lib/types.ts";

const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const TEST_THEME = { fg: (_color: string, text: string) => text };

function lines(partial: Partial<WidgetLines>): WidgetLines {
	return { line0: [], line1: [], line2: [], line3: [], line4: [], ...partial };
}

function config(widgetLines: WidgetLines, partial: Partial<StatuslineConfig> = {}): StatuslineConfig {
	return { ...DEFAULT_CONFIG, lines: widgetLines, ...partial };
}

const hudSnapshot: StatusSnapshot = {
	cwd: "/home/user/proj",
	sessionName: "demo",
	modelId: "gpt-5",
	thinkingLevel: "high",
	hasReasoning: true,
	mode: "EDIT",
	fast: "",
	tokens: { input: 12_500, output: 3_200, cacheRead: 4_000, cacheWrite: 500 },
	cost: 0.42,
	compactions: 12,
	context: { tokens: 4_000, contextWindow: 100_000, percent: 4 },
	branch: "main",
	branchDiff: { additions: 12, deletions: 3 },
	progress: "task",
	duration: { roundMs: 12_300, sessionMs: 105_000 },
	runState: "Ready",
	quota: {
		provider: "codex",
		windows: [
			{ id: "primary", label: "5h", usedPercent: 7 },
			{ id: "secondary", label: "7d", usedPercent: 33 },
		],
		capturedAt: Date.now(),
		stale: false,
	},
	environment: { contextFiles: 2, skills: 67, tools: 7 },
	toolActivity: {
		Read: { active: 0, success: 6, error: 0 },
		Bash: { active: 0, success: 3, error: 0 },
	},
};

describe("editor status projection", () => {
	it("gives LINE0 titles the remaining cells and restores them after resizing", () => {
		const value = config(lines({ line0: ["session", "path", "branch", "branchDiff"] }), { iconMode: "plain" });
		const sessionName = "修复任务标题前的重复圆点与状态栏显示";
		const built = buildWidgetSegments({ ...hudSnapshot, sessionName }, value);
		const render = (width: number) => renderEditorStatus(built, value, TEST_THEME, width, truncateToWidth, visibleWidth);
		const rest = " · /home/user/proj · main · +12 -3";
		const full = sessionName + rest;
		assert.equal(render(visibleWidth(full)), full);
		assert.equal(render(visibleWidth(rest) + 21), sessionName.slice(0, 10) + "…" + rest);
		assert.equal(render(120), full);
		assert.equal(renderStatusLine(built, value, TEST_THEME, visibleWidth(full) + 2, truncateToWidth, visibleWidth, "line0")[0], `  ${full}`);
	});

	it("reuses spare narrow columns without splitting title graphemes or dropping the branch", () => {
		const value = config(lines({ line0: ["session", "branch"] }), { iconMode: "plain", separator: "bar" });
		const sessionName = "1234567890123456👩🏽‍💻e\u0301中文";
		const built = buildWidgetSegments({ ...hudSnapshot, sessionName }, value);
		const render = (width: number) => renderEditorStatus(built, value, TEST_THEME, width, truncateToWidth, visibleWidth);
		assert.equal(render(27), "1234567890123456👩🏽‍💻e\u0301… │ main");
		assert.equal(render(32), `${sessionName} │ main`);
	});
	it("shows the same signed branch colors in the editor and fallback footer", () => {
		const value = config(lines({ line0: ["branch", "branchDiff"] }), { iconMode: "plain" });
		const built = buildWidgetSegments(hudSnapshot, value);
		const theme = { fg: (color: string, text: string) => color === "success" ? `\x1b[32m${text}\x1b[39m`
			: color === "error" ? `\x1b[31m${text}\x1b[39m` : text };
		for (const width of [24, 80]) {
			const editor = renderEditorStatus(built, value, theme, width, truncateToWidth, visibleWidth);
			assert.equal(editor, "main · \x1b[32m+12\x1b[39m \x1b[31m-3\x1b[39m");
			assert.deepEqual(renderStatusLine(built, value, theme, width, truncateToWidth, visibleWidth, "line0"), [`  ${editor}`]);
		}
	});

	it("uses arbitrary LINE0 order, separator, tones, and width priorities", () => {
		const value = config(lines({
			line0: ["tokens", "path", "model", "mode", "fast"],
			line1: ["state"],
		}), { iconMode: "plain", separator: "bar", spacing: 1 });
		const built = buildWidgetSegments(hudSnapshot, value);
		assert.equal(
			renderEditorStatus(built, value, TEST_THEME, 80, (text) => text),
			"in 12.5K  out 3.2K │ /home/user/proj │ gpt-5 high │ EDIT │ fast",
		);
		assert.equal(
			renderEditorStatus(built, value, TEST_THEME, 12, truncateToWidth, visibleWidth),
			"gpt-5 high",
		);
	});
});

describe("mobile field budgets", () => {
	it("keeps the context and whole compaction count together on narrow rows", () => {
		const value = { ...DEFAULT_CONFIG, iconMode: "plain" as const };
		const built = buildWidgetSegments(hudSnapshot, value);
		for (const width of [24, 32, 40, 48, 80, 120]) {
			const row = renderStatusLine(built, value, TEST_THEME, width, truncateToWidth, visibleWidth, "line2")[0]!;
			assert.match(row, /4% ·  12\b/);
			assert.ok(visibleWidth(row) <= width);
		}
	});

	it("keeps error activity ahead of state on custom editor and footer rows", () => {
		const value = config(lines({ line1: ["toolActivity", "state"] }), { iconMode: "plain" });
		const built = buildWidgetSegments({ ...hudSnapshot, runState: "Working",
			toolActivity: { bash: { active: 1, success: 0, error: 1 } } }, value);
		assert.match(renderEditorStatus(built, value, TEST_THEME, 20, truncateToWidth, visibleWidth, "line1"), /^error total x1/);
		assert.match(renderStatusLine(built, value, TEST_THEME, 24, truncateToWidth, visibleWidth)[0]!, /error total x1/);
	});

	it("preserves the model on a custom token row", () => {
		const value = config(lines({ line2: ["model", "tokens"] }), { iconMode: "plain" });
		const built = buildWidgetSegments({ ...hudSnapshot, modelId: "gpt-6.2-astra" }, value);
		assert.deepEqual(renderStatusLine(built, value, TEST_THEME, 24, truncateToWidth, visibleWidth), ["  gpt-6.2-astra high"]);
	});

	it("keeps a standalone cost on a narrow footer", () => {
		const value = config(lines({ line2: ["cost"] }));
		assert.deepEqual(renderStatusLine(buildWidgetSegments(hudSnapshot, value), value, TEST_THEME, 32, truncateToWidth, visibleWidth), ["  $0.42"]);
	});

	it("keeps short Fast glyphs and replaces only long labels", () => {
		for (const iconMode of ["ascii", "auto", "nerd", "plain"] as const) {
			const value = config(lines({ line1: ["fast"] }), { iconMode });
			const built = buildWidgetSegments(hudSnapshot, value);
			const expected = iconMode === "plain" ? "F" : built[0]!.text;
			assert.equal(renderEditorStatus(built, value, TEST_THEME, 28, truncateToWidth, visibleWidth, "line1"), expected);
		}
	});

	it("rounds remaining contextBar after subtraction on both sides of the narrow breakpoint", () => {
		const value = config(lines({ line2: ["contextBar"] }), { iconMode: "plain", contextMode: "remaining" });
		for (const [tokens, left] of [[99_499, 1], [99_500, 1], [99_501, 0], [49_500, 51]] as const) {
			const context = { tokens, contextWindow: 100_000, percent: tokens / 100_000 * 100 };
			const built = buildWidgetSegments({ ...hudSnapshot, context }, value);
			const footer = (width: number) => renderStatusLine(built, value, TEST_THEME, width, truncateToWidth, visibleWidth)[0]!;
			assert.equal(footer(32), `  L${left}%`);
			assert.ok(footer(80).endsWith(` ${left}%`));
		}
	});

	it("keeps an unfamiliar model identifiable under extension progress pressure", () => {
		const value = config(lines({ line1: ["state", "progress", "model", "fast"] }), { iconMode: "plain" });
		const modelId = "provider/Ne👩🏽‍💻bula-rationale-preview-V7";
		const built = buildWidgetSegments({ ...hudSnapshot, modelId, progress: "abcdef", runState: "Thinking" }, value);
		const render = (width: number) => renderEditorStatus(built, value, TEST_THEME, width, truncateToWidth, visibleWidth, "line1");
		assert.equal(render(19), "Think · Ne👩🏽‍💻…-V7");
		assert.equal(render(20), "Think · Ne👩🏽‍💻…-V7 · F");
		assert.equal(render(28), "Think · abc… · Ne👩🏽‍💻…-V7 · F");
		assert.match(render(76), /provider\/Ne👩🏽‍💻bula-rationale-preview-V7 high/);
		assert.equal(built.find((segment) => segment.id === "model")?.text, `${modelId} high`);
	});
	it("assigns columns by field, preserves whole measurements and keeps wide rows intact", () => {
		const value = config(lines({
			line0: ["session", "path", "branch", "branchDiff"],
			line1: ["state", "progress", "model", "fast", "duration", "runTtft", "runTps"],
			line2: ["contextBar", "cache", "tokens", "cost"],
		}), { iconMode: "plain" });
		const snapshot = {
			...hudSnapshot,
			cwd: "/Users/test/a-long-parent/宽家👩🏽‍💻旅途Cafe\u0301版本",
			sessionName: "ABC👩🏽‍💻中文混排Cafe\u0301和更多",
			modelId: "gpt-6.2-sol", runState: "Thinking" as const,
			progress: "编译测试中", duration: { roundMs: 65000, sessionMs: 105000 },
			branch: "abcde", context: { tokens: 98765, contextWindow: 100000, percent: 98.8 },
			performance: { tps: 42.5, ttftMs: 1200, totalMs: 5000, inputTokens: 50, outputTokens: 20,
				stallMs: 0, stallCount: 0, rateUsdPerMTokens: null, generationMs: 3800, totalTokens: 70,
				costUsd: 0.42, measurementMs: 3800, usageAvailable: true },
			tokens: { input: 12500, output: 3200, cacheRead: 5000, cacheWrite: 0 },
		};
		const built = buildWidgetSegments(snapshot, value);
		const line = (outer: number, id: "line0" | "line1", scroll = 0) =>
			renderEditorStatus(built, value, TEST_THEME, outer - 4 - scroll, truncateToWidth, visibleWidth, id);
		const footer = (width: number) => renderStatusLine(built, value, TEST_THEME, width, truncateToWidth, visibleWidth, "line2")[0]!;
		const [session, path] = line(32, "line0").split(" · ");
		assert.ok(visibleWidth(session!) <= 12 && visibleWidth(path!) <= 13);
		assert.match(session!, /^ABC👩🏽‍💻/);
		assert.match(path!, /^宽家.*….*版本$/);
		assert.match(line(40, "line0"), / · abcde$/);
		assert.doesNotMatch(line(80, "line0"), /EDIT/);
		assert.match(line(80, "line0"), /abcde.*\+12 -3/);
		assert.equal(line(32, "line1"), "Think · 编… · gpt6.2S · F");
		assert.match(line(40, "line1"), /1m05s$/);
		assert.match(line(80, "line1"), /gpt-6\.2-sol high.*TTFT.*42\.5\/s/);
		const optionalFree = buildWidgetSegments({ ...snapshot, progress: undefined, fast: undefined }, value);
		assert.match(renderEditorStatus(optionalFree, value, TEST_THEME, 36, truncateToWidth, visibleWidth, "line1"), /TTFT 1\.2s/);
		assert.match(footer(32), /C99% · H28\.6% · 13K\/3K$/);
		assert.match(footer(40), /\$0\.42$/);
		assert.match(footer(80), /\[.*\] 99%/);
		for (const width of [24, 32, 40, 80]) {
			assert.ok(visibleWidth(line(width, "line0", 7)) <= width - 11);
			assert.ok(visibleWidth(line(width, "line1")) <= width - 4);
			assert.ok(visibleWidth(footer(width)) <= width);
		}
	});
});

describe("explicit footer lines", () => {
	it("preserves configured line and within-line order", () => {
		const value = config(lines({
			line0: ["model", "mode", "fast"],
			line1: ["contextBar", "cost", "cache", "tokens"],
			line2: ["path", "session", "branch", "branchDiff"],
			line3: ["progress", "state", "duration", "toolActivity"],
		}), { iconMode: "emoji", contextMode: "used", contextBarWidth: 8 });
		assert.deepEqual(
			renderStatusLine(buildWidgetSegments(hudSnapshot, value), value, TEST_THEME, 120, (text) => text),
			[
				"  🪟 [░░░░░░░░] 4% · $0.42 · 🎯 23.5% · 🔼 12.5K  🔽 3.2K",
				"  📁 /home/user/proj · demo · ⑂ main · +12 -3",
				"  task · Ready · 🕒 12s / 1m45s · ✓ core_tools x9",
			],
		);
	});

	it("can render LINE0 first for footer fallback", () => {
		const value = config(lines({ line0: ["model"], line2: ["state"] }));
		assert.deepEqual(
			renderStatusLine(buildWidgetSegments(hudSnapshot, value), value, TEST_THEME, 80, (text) => text, undefined, "line0"),
			["  gpt-5 high", "  Ready"],
		);
		assert.deepEqual(
			renderStatusLine(buildWidgetSegments(hudSnapshot, value), value, TEST_THEME, 80, (text) => text, undefined, false),
			["  Ready"],
		);
	});

	it("keeps each nonempty line within target widths", () => {
		const value = config(lines({
			line0: ["model", "mode", "fast"],
			line1: ["path", "session", "branch", "branchDiff"],
			line2: ["contextBar", "tokens", "cache", "cost", "quota"],
			line3: ["environment", "toolActivity"],
			line4: ["progress", "duration", "state"],
		}));
		const segments = buildWidgetSegments(hudSnapshot, value);
		for (const width of [40, 60, 80, 120]) {
			for (const line of renderStatusLine(segments, value, TEST_THEME, width, truncateToWidth, visibleWidth, "line0")) {
				assert.ok(visibleWidth(line) <= width, `width ${width}: ${visibleWidth(line)} > ${width}`);
			}
		}
	});
});

describe("widget spacing", () => {
	const segments: WidgetSegment[] = [
		{ id: "path", accent: "path", text: "left" },
		{ id: "state", accent: "state", text: "right" },
	];
	function render(spacing: number, separator: "dot" | "bar" = "dot"): string {
		const value = config(lines({ line1: ["path", "state"] }), { spacing, separator });
		return renderStatusLine(segments, value, TEST_THEME, 200, (text) => text)[0]!.replace(ANSI_PATTERN, "");
	}

	it("renders dot and bar separators with equal side spacing", () => {
		assert.equal(render(2), "  left  ·  right");
		assert.equal(render(1, "bar"), "  left │ right");
		assert.equal(render(0), "  left·right");
	});

	it("groups related token values with spaces inside a bar-separated line", () => {
		const value = config(lines({ line1: ["tokens", "state"] }), { separator: "bar", iconMode: "plain" });
		assert.deepEqual(
			renderStatusLine(buildWidgetSegments(hudSnapshot, value), value, TEST_THEME, 200, (text) => text),
			["  in 12.5K  out 3.2K │ Ready"],
		);
	});
});

describe("groupSegmentsByLines", () => {
	it("uses only explicit lines and preserves configured order", () => {
		const segments: WidgetSegment[] = [
			{ id: "path", accent: "path", text: "p" },
			{ id: "tokens", accent: "usage", text: "t" },
			{ id: "model", accent: "model", text: "m" },
			{ id: "state", accent: "state", text: "s" },
		];
		const value = config(lines({ line0: ["state", "tokens"], line3: ["model", "path"] }));
		assert.deepEqual(
			groupSegmentsByLines(segments, value).map((group) => group.map((segment) => segment.id)),
			[["state", "tokens"], [], [], ["model", "path"], []],
		);
	});
});

describe("responsive fitting", () => {
	it("keeps input and output tokens together", () => {
		const value = config(lines({ line1: ["tokens", "state"] }), { iconMode: "plain" });
		const rendered = renderStatusLine(
			buildWidgetSegments(hudSnapshot, value),
			value,
			TEST_THEME,
			20,
			(text, max) => text.slice(0, max),
			plainVisibleWidth,
		)[0]!;
		assert.equal(rendered.includes("in 12.5K"), rendered.includes("out 3.2K"));
	});

	it("drops account quota before current context", () => {
		const value = config(lines({ line1: ["contextBar", "quota"] }), { contextBarWidth: 4 });
		const fitted = fitSegmentsToWidth(
			buildWidgetSegments(hudSnapshot, value), value, TEST_THEME, 27, plainVisibleWidth,
		);
		assert.deepEqual(fitted.map((segment) => segment.id), ["contextBar"]);
	});

	it("keeps live tool activity ahead of generic working state", () => {
		const snapshot = {
			...hudSnapshot,
			runState: "Working" as const,
			toolActivity: {
				bash: { active: 1, success: 110, error: 13 },
				read: { active: 0, success: 80, error: 2 },
			},
		};
		const value = config(lines({ line1: ["toolActivity", "state"] }));
		const fitted = fitSegmentsToWidth(
			buildWidgetSegments(snapshot, value), value, TEST_THEME, 30, plainVisibleWidth,
		);
		assert.deepEqual(fitted.map((segment) => segment.id), ["toolActivity"]);
	});
});

	it("shrinks paths before dropping complete widgets", () => {
		const snapshot = {
			...hudSnapshot,
			cwd: "/home/user/a/very/long/project/directory/statusline-optimization",
		};
		const value = config(lines({ line1: ["path", "model"] }));
		const fitted = fitSegmentsToWidth(
			buildWidgetSegments(snapshot, value), value, TEST_THEME, 26, plainVisibleWidth,
		);
		assert.deepEqual(fitted.map((segment) => segment.id), ["path", "model"]);
		assert.match(fitted[0]?.text ?? "", /^ …/);
		assert.ok(plainVisibleWidth(fitted[0]?.text ?? "") < plainVisibleWidth(" /home/user/a/very/long/project/directory/statusline-optimization"));
	});

	it("preserves grapheme clusters when left-ellipsizing paths", () => {
		const value = config(lines({ line1: ["path"] }), { iconMode: "plain" });
		const [path] = buildWidgetSegments({ ...hudSnapshot, cwd: "x/e\u0301" }, value);
		const [fitted] = fitSegmentsToWidth([path!], value, TEST_THEME, 1, visibleWidth, "");
		assert.equal(fitted?.text, "…");
		assert.equal(visibleWidth(fitted?.text ?? ""), 1);
	});

	describe("terminal safety and host theme", () => {
	it("strips control sequences from every rendered segment", () => {
		const unsafe: WidgetSegment[] = [{
			id: "session",
			accent: "session",
			text: "\x1b]8;;https://example.com\x07name\x1b]8;;\x07\x1b[31m!\x1b[0m\nnext",
		}];
		const value = config(lines({ line1: ["session"] }));
		const text = renderStatusLine(unsafe, value, TEST_THEME, 200, (line) => line)[0]!;
		assert.equal(text.includes("\x1b"), false);
		assert.equal(text.includes("\n"), false);
		assert.equal(text.includes("https://example.com"), false);
		assert.match(text, /name! next/);
	});

	it("uses theme-owned category colors and native thinking colors", () => {
		const calls: Array<[string, string]> = [];
		const theme = { fg(color: string, text: string) { calls.push([color, text]); return text; } };
		const value = config(lines({ line1: ["model", "path", "branch", "cost", "state"] }));
		renderStatusLine(buildWidgetSegments(hudSnapshot, value), value, theme, 200, (text) => text);
		assert.ok(calls.some(([color, text]) => color === "accent" && text === "gpt-5"));
		assert.ok(calls.some(([color, text]) => color === "thinkingHigh" && text === " high"));
		assert.ok(calls.some(([color, text]) => color === "muted" && text.includes("")));
		assert.ok(calls.some(([color, text]) => color === "muted" && text === "/home/user/"));
		assert.ok(calls.some(([color, text]) => color === "accent" && text === "proj"));
		assert.ok(calls.some(([color, text]) => color === "text" && text === "main"));
		assert.ok(calls.some(([color, text]) => color === "muted" && text === "$"));
		assert.ok(calls.some(([color, text]) => color === "muted" && text === "Ready"));
	});
});

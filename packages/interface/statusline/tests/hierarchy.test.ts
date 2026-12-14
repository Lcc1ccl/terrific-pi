import assert from "node:assert/strict";
import { it } from "node:test";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { DEFAULT_CONFIG } from "../lib/config.ts";
import { formatContextBar, formatPathContent } from "../lib/format.ts";
import { fitSegmentsToWidth, renderStatusLine } from "../lib/render.ts";
import { buildWidgetSegments, PREVIEW_SNAPSHOT } from "../lib/widgets.ts";
import { WidgetsSetupComponent } from "../lib/widgets-setup.ts";

it("keeps only identity anchors bold, reserves warning/accent cleanly, and renders fast in independent lightning gold", () => {
	const calls: Array<[string, string]> = [];
	const bold: string[] = [];
	const theme = {
		fg(color: string, text: string) { calls.push([color, text]); return text; },
		bold(text: string) { bold.push(text); return `\x1b[1m${text}\x1b[22m`; },
		appearance: "dark" as const,
		getColorMode: () => "truecolor" as const,
	};
	const config = { ...DEFAULT_CONFIG, lines: { ...DEFAULT_CONFIG.lines, line0: [], line1: ["path", "model", "branch", "cost", "fast", "state", "runTps", "runCostRate", "contextBar"] as const, line2: [] } };
	const value = { ...config, lines: { ...config.lines, line1: [...config.lines.line1] } };
	const rows = renderStatusLine(buildWidgetSegments(PREVIEW_SNAPSHOT, value), value, theme, 240, truncateToWidth, visibleWidth);
	assert.deepEqual([...new Set(bold)].sort(), ["model", "proj"]);
	assert.ok(calls.some(([c, t]) => c === "muted" && t === "/home/user/"));
	assert.ok(calls.some(([c, t]) => c === "text" && t === "proj"));
	assert.ok(calls.some(([c, t]) => c === "text" && t === "model"));
	assert.equal(calls.some(([c, t]) => c === "accent" && (t === "proj" || t === "model")), false);
	assert.ok(calls.some(([c, t]) => c === "text" && t === "main"));
	assert.ok(calls.some(([c, t]) => c === "muted" && t === "$"));
	assert.ok(calls.some(([c, t]) => c === "text" && t === "0.42"));
	assert.ok(calls.some(([c, t]) => c === "text" && t === "42.5"));
	assert.ok(calls.some(([c, t]) => c === "muted" && t === "/s"));
	assert.ok(calls.some(([c, t]) => c === "text" && t === "4.00"));
	assert.ok(calls.some(([c, t]) => c === "muted" && t === "/M"));
	assert.ok(calls.some(([c, t]) => c === "muted" && t.includes("█")));
	assert.ok(calls.some(([c, t]) => c === "thinkingHigh" && t === " high"));
	assert.ok(calls.some(([c, t]) => c === "muted" && t === "Ready"));
	// Non-anomaly idle widgets must never borrow warning/error/mdHeading.
	assert.equal(calls.some(([c]) => c === "warning" || c === "error" || c === "mdHeading"), false);
	// Fast lightning renders in dedicated truecolor gold (#e8cb62 dark / #7d5f00 light).
	assert.match(rows[0] ?? "", /\x1b\[38;2;232;203;98m\x1b\[39m/);
	const lightRows = renderStatusLine(
		buildWidgetSegments(PREVIEW_SNAPSHOT, value),
		value,
		{ ...theme, appearance: "light" as const },
		240,
		truncateToWidth,
		visibleWidth,
	);
	assert.match(lightRows[0] ?? "", /\x1b\[38;2;125;95;0m\x1b\[39m/);
	assert.equal(calls.some(([c, t]) => c === "accent" && t.includes("42.5")), false);
	assert.ok(rows.every(row => visibleWidth(row) <= 240));
});

it("preserves the muted path glyph and bold tail after narrowing", () => {
	const config = { ...DEFAULT_CONFIG, lines: { ...DEFAULT_CONFIG.lines, line0: [], line1: ["path" as const], line2: [] } };
	const segments = buildWidgetSegments({ ...PREVIEW_SNAPSHOT, cwd: "/very/long/parent/project" }, config);
	const [fitted] = fitSegmentsToWidth(segments, config, { fg: (_, text) => text }, 16, visibleWidth, "");
	assert.match(fitted!.text, /^ ….*project$/);
	assert.equal(fitted!.parts![0]!.tone, "icon");
	assert.equal(fitted!.parts!.at(-1)!.tone, "value");
	assert.equal(fitted!.parts!.at(-1)!.bold, true);
	assert.equal(visibleWidth(fitted!.text) <= 16, true);
	assert.equal(segments[0]!.text, formatPathContent("/very/long/parent/project", "nerd").text);
});

it("preserves block bars and pressure semantics in both context modes", () => {
	assert.equal(formatContextBar(14, 8, "used", false, "nerd")!.text, " [█░░░░░░░] 14%");
	for (const mode of ["used", "remaining"] as const) {
		assert.equal(formatContextBar(82, 8, mode)!.parts.at(-1)!.tone, "warn");
		assert.equal(formatContextBar(92, 8, mode)!.parts.at(-1)!.tone, "error");
	}
});

it("resolves fast gold safely on legacy hosts without theme.appearance across footer and widget preview", () => {
	const config = { ...DEFAULT_CONFIG, lines: { ...DEFAULT_CONFIG.lines, line0: [], line1: ["fast" as const], line2: [] } };
	const segments = buildWidgetSegments(PREVIEW_SNAPSHOT, config);

	for (const name of ["light", "ink-paper-light", "obsidian-mist-light"] as const) {
		const legacyLight = {
			name,
			fg: (_color: string, text: string) => text,
			getColorMode: () => "truecolor" as const,
		};
		const footer = renderStatusLine(segments, config, legacyLight, 80, truncateToWidth, visibleWidth).join("\n");
		assert.match(footer, /\x1b\[38;2;125;95;0m\x1b\[39m/, `${name} footer must use light gold`);

		const preview = new WidgetsSetupComponent({
			title: "Widgets",
			allWidgets: ["fast"],
			lines: config.lines,
			theme: legacyLight,
			previewConfig: config,
			keybindings: { matches: () => false },
			onChange: () => true,
			done() {},
			requestRender() {},
		}).render(80).join("\n");
		assert.match(preview, /\x1b\[38;2;125;95;0m\x1b\[39m/, `${name} preview must use light gold`);

		const legacy256 = { ...legacyLight, getColorMode: () => "256color" as const };
		assert.match(
			renderStatusLine(segments, config, legacy256, 80, truncateToWidth, visibleWidth).join("\n"),
			/\x1b\[38;5;136m\x1b\[39m/,
			`${name} 256color must use light gold 136`,
		);
	}

	const unknownCalls: Array<[string, string]> = [];
	const legacyUnknown = {
		name: "custom-mystery",
		fg: (color: string, text: string) => { unknownCalls.push([color, text]); return `<${color}>${text}</${color}>`; },
		getColorMode: () => "truecolor" as const,
	};
	const fallback = renderStatusLine(segments, config, legacyUnknown, 80, truncateToWidth, visibleWidth).join("\n");
	assert.match(fallback, /<text><\/text>/);
	assert.doesNotMatch(fallback, /\x1b\[38;2;/);
	assert.equal(unknownCalls.some(([color]) => color === "warning"), false);
});

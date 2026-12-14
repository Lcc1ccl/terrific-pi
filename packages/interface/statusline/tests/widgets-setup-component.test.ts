import assert from "node:assert/strict";
import { it } from "node:test";

import { DEFAULT_CONFIG, WIDGET_IDS, mergeStatuslineConfig } from "../lib/config.ts";
import { WidgetsSetupComponent } from "../lib/widgets-setup.ts";
import type { WidgetLines } from "../lib/types.ts";

function lines(partial: Partial<WidgetLines>): WidgetLines {
	return { line0: [], line1: [], line2: [], line3: [], line4: [], ...partial };
}

it("renders all five lines and moves disabled widgets before enabling them", () => {
	const bindings = {
		matches: (data: string, binding: string) => data === "p" && binding === "tui.select.up",
		getKeys: (binding: string) => ({
			"tui.select.up": ["p"],
			"tui.select.down": ["n"],
			"tui.select.confirm": ["enter"],
			"tui.select.cancel": ["escape"],
			"tui.editor.cursorLeft": ["h"],
			"tui.editor.cursorRight": ["l"],
		}[binding] ?? []),
	};
	const changes: WidgetLines[] = [];
	const configured = lines({ line1: ["path"] });
	const component = new WidgetsSetupComponent({
		title: "Widgets by LINE",
		allWidgets: ["path", "tokens"],
		lines: configured,
		theme: { fg: (_color, text) => text },
		previewConfig: { ...DEFAULT_CONFIG, lines: configured },
		keybindings: bindings as never,
		onChange: (next) => { changes.push(next); return true; },
		done() {},
		requestRender() {},
	});

	component.handleInput("p");
	let rendered = component.render(120).join("\n");
	assert.match(rendered, /› \[ \] tokens/);
	for (let index = 0; index <= 4; index++) assert.match(rendered, new RegExp(`LINE${index}`));
	assert.match(rendered, /P\/N select/);
	assert.match(rendered, /H\/L move/);
	assert.match(rendered, /Enter done/);
	assert.match(rendered, /Esc back/);

	component.handleInput("g");
	rendered = component.render(120).join("\n");
	assert.match(rendered, /— LINE2 —[\s\S]*› \[ \] tokens/);

	component.handleInput(" ");
	assert.deepEqual(changes.at(-1), lines({ line1: ["path"], line2: ["tokens"] }));
});

it("enables compactions beside contextBar via Space in pre-compactions layouts", () => {
	const old = lines({ line1: ["state", "model", "duration"], line2: ["contextBar", "tokens"] });
	const config = mergeStatuslineConfig({ lines: old, widgetOrder: old });
	const changes: WidgetLines[] = [];
	const component = new WidgetsSetupComponent({
		title: "Widgets", allWidgets: WIDGET_IDS, lines: config.lines, widgetOrder: config.widgetOrder,
		theme: { fg: (_color, text) => text }, previewConfig: config,
		keybindings: { matches: () => false },
		onChange(next) { changes.push(next); return true; },
		done() {}, requestRender() {},
	});
	for (let i = 0; i < WIDGET_IDS.length && !component.render(120).includes("› [ ] compactions"); i++) {
		component.handleInput("j");
	}
	assert.ok(component.render(120).includes("› [ ] compactions"));
	component.handleInput(" ");
	assert.deepEqual(changes[0], { ...old, line2: ["contextBar", "compactions", "tokens"] });
	component.handleInput(" ");
	assert.deepEqual(changes[1], old);
});

it("keeps the compaction icon and count together in narrow widget previews", () => {
	for (const [iconMode, minimal, width] of [["plain", false, 32], ["plain", true, 28], ["nerd", false, 26]] as const) {
		const config = mergeStatuslineConfig({ iconMode, minimal, lines: { line2: ["contextBar", "cache", "tokens", "cost"] } });
		const component = new WidgetsSetupComponent({
			title: "Widgets", allWidgets: ["contextBar", "compactions", "cache", "tokens", "cost"],
			lines: config.lines, widgetOrder: config.widgetOrder, previewConfig: config,
			theme: { fg: (_color, text) => text }, keybindings: { matches: () => false },
			onChange: () => true, done() {}, requestRender() {},
		});
		component.handleInput("j");
		component.handleInput(" ");
		assert.match(component.render(width).at(-1)!, / 2\b/, `${iconMode} ${width}`);
	}
});

it("preserves real statusline theme tones in the widget preview while keeping dim readable", () => {
	const configured = lines({ line0: ["branch", "branchDiff"], line1: ["model"] });
	const calls: Array<[string, string]> = [];
	const component = new WidgetsSetupComponent({
		title: "Widgets", allWidgets: ["branch", "branchDiff", "model"], lines: configured,
		previewConfig: { ...DEFAULT_CONFIG, lines: configured, iconMode: "plain" },
		theme: { fg: (color, text) => {
			calls.push([color, text]);
			return color === "success" ? `\x1b[32m${text}\x1b[39m`
				: color === "error" ? `\x1b[31m${text}\x1b[39m` : text;
		} },
		keybindings: { matches: () => false }, onChange: () => true, done() {}, requestRender() {},
	});
	for (const width of [24, 80]) {
		const rendered = component.render(width);
		assert.ok(rendered.includes("  main · \x1b[32m+12\x1b[39m \x1b[31m-3\x1b[39m"));
	}
	assert.ok(calls.some(([c, t]) => c === "text" && t === "model"));
	assert.ok(calls.some(([c, t]) => c === "thinkingHigh" && t === " high"));
	assert.ok(calls.some(([c, t]) => c === "dim" && t === " · "));
});

it("reopens disabled widgets on their persisted lines", () => {
	const configured = lines({ line1: ["path"] });
	const component = new WidgetsSetupComponent({
		title: "Widgets by LINE",
		allWidgets: ["model", "path"],
		lines: configured,
		widgetOrder: lines({ line0: ["model"], line1: ["path"] }),
		theme: { fg: (_color, text) => text },
		previewConfig: { ...DEFAULT_CONFIG, lines: configured },
		keybindings: { matches: () => false } as never,
		onChange: () => true,
		done() {},
		requestRender() {},
	});

	assert.match(component.render(120).join("\n"), /— LINE0 —[\s\S]*\[ \] model[\s\S]*— LINE1 —[\s\S]*\[x\] path/);
});

it("rolls back a rejected cross-line move", () => {
	const configured = lines({ line0: ["model"], line1: ["path"] });
	const component = new WidgetsSetupComponent({
		title: "Widgets by LINE",
		allWidgets: ["model", "path"],
		lines: configured,
		theme: { fg: (_color, text) => text },
		previewConfig: { ...DEFAULT_CONFIG, lines: configured },
		keybindings: {
			matches: (data: string, binding: string) => data === "right" && binding === "tui.editor.cursorRight",
		} as never,
		onChange: () => false,
		done() {},
		requestRender() {},
	});

	component.handleInput("right");
	const rendered = component.render(120).join("\n");
	assert.match(rendered, /— LINE0 —[\s\S]*› \[x\] model/);
	assert.match(rendered, /Change was not saved/);
});

it("returns current lines on confirm and undefined on cancel", () => {
	const configured = lines({ line0: ["model"], line4: ["state"] });
	const results: Array<WidgetLines | undefined> = [];
	const make = () => new WidgetsSetupComponent({
		title: "Widgets by LINE",
		allWidgets: ["model", "state"],
		lines: configured,
		theme: { fg: (_color, text) => text },
		previewConfig: { ...DEFAULT_CONFIG, lines: configured },
		keybindings: {
			matches: (data: string, binding: string) =>
				(data === "confirm" && binding === "tui.select.confirm")
				|| (data === "cancel" && binding === "tui.select.cancel"),
		} as never,
		onChange: () => true,
		done: (value) => results.push(value),
		requestRender() {},
	});

	make().handleInput("confirm");
	make().handleInput("cancel");
	assert.deepEqual(results, [configured, undefined]);
});

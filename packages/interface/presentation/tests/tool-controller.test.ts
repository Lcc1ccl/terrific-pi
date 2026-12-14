import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";

import { visibleWidth } from "@earendil-works/pi-tui";

import { createToolRenderController } from "../lib/compat/tool-render.ts";

const theme = {
	fg(color: string, text: string) { return `<${color}>${text}</${color}>`; },
	bold(text: string) { return text; },
};

function instance(
	toolCallId: string,
	toolName: string,
	args: Record<string, unknown>,
	result?: { content: Array<{ type: string; text: string }>; details?: unknown; isError: boolean },
) {
	return {
		toolCallId,
		toolName,
		args,
		cwd: "/workspace/project",
		executionStarted: true,
		isPartial: result === undefined,
		result,
		expanded: false,
		ui: { requestRender() {} },
	};
}

test("OMP keeps failed targets distinct across concurrent reads and history, even without color", () => {
	const controller = createToolRenderController({
		isEnabled: () => true, isOmpStyleEnabled: () => true, getTheme: () => undefined, now: () => 500,
	});
	const cells = Array.from({ length: 10 }, (_, index) => instance(`read-${index}`, "read", {
		path: `src/${"长目录/".repeat(8)}file-${index + 1}.ts`,
	}, { content: [{ type: "text", text: "ENOENT token=private-value" }], isError: index === 6 || index === 7 }));
	try {
		for (const cell of cells) controller.start(cell);
		for (const cell of [...cells].reverse()) controller.end({ ...cell, isError: cell.result!.isError });
		for (const restored of [false, true]) {
			if (restored) controller.hydrate([
				{ type: "message", message: { role: "assistant", content: cells.map(cell => ({ type: "toolCall", id: cell.toolCallId, name: "read", arguments: cell.args })) } },
				...cells.map(cell => ({ type: "message", message: { role: "toolResult", toolCallId: cell.toolCallId, toolName: "read", ...cell.result } })),
			], "/workspace/project");
			for (const width of [48, 60, 71, 72, 80, 120]) {
				const lines = cells.flatMap(cell => controller.render(cell, width, () => ["native"]));
				assert.ok(lines.every(line => visibleWidth(line) <= width));
				for (const n of [7, 8]) assert.ok(lines.some(line => line.includes(`file-${n}.ts`) && line.includes("failed")), lines.join("\n"));
				assert.doesNotMatch(lines.join("\n"), /private-value/);
			}
		}
	} finally { controller.dispose(); }
});

test("a final component result alone can expose failures across all compact profiles", () => {
	for (const profile of ["summary", "preview", "classic"]) {
		const controller = createToolRenderController({
			isEnabled: () => true, isOmpStyleEnabled: () => profile !== "classic", isExplorationSummaryEnabled: () => profile === "summary",
			getTheme: () => undefined, now: () => 500,
		});
		const cells = ["first.ts", "broken.ts", "last.ts"].map(path => instance(path, "read", { path },
			{ content: [{ type: "text", text: "ENOENT" }], isError: path === "broken.ts" }));
		try {
			for (const cell of cells) controller.start(cell);
			const text = cells.flatMap(cell => controller.render(cell, 48, () => ["native"])).join("\n");
			assert.match(text, /failed.*broken.ts.*ENOENT/, profile);
		} finally { controller.dispose(); }
	}
});

test("failed reads with shared directory or filename suffixes remain distinguishable live and on replay", () => {
	const controller = createToolRenderController({
		isEnabled: () => true, isOmpStyleEnabled: () => true, getTheme: () => undefined, now: () => 500,
	});
	const paths = ["packages/a/src/components/calendar/index.ts", "packages/b/src/components/calendar/index.ts",
		"src/start-date-picker.component.spec.ts", "src/end-date-picker.component.spec.ts", "other-date-picker.component.spec.ts"];
	const cells = paths.map(path => instance(path, "read", { path },
		{ content: [{ type: "text", text: "ENOENT" }], isError: true }));
	try {
		for (const cell of cells) controller.start(cell);
		for (const cell of cells) controller.end({ ...cell, isError: true });
		for (const restored of [false, true]) {
			if (restored) controller.hydrate([
				{ type: "message", message: { role: "assistant", content: cells.map(cell => ({ type: "toolCall", id: cell.toolCallId, name: "read", arguments: cell.args })) } },
				...cells.map(cell => ({ type: "message", message: { role: "toolResult", toolCallId: cell.toolCallId, toolName: "read", ...cell.result } })),
			], "/workspace/project");
			for (const width of [48, 60, 71, 72, 80]) {
				for (const cell of cells) {
					const lines = controller.render(cell, width, () => ["native"]);
					assert.ok(lines.every(line => visibleWidth(line) <= width));
					assert.match(lines[0]!, /failed.*ENOENT/);
					if (cell.toolCallId.startsWith("packages/")) {
						assert.match(lines[0]!, /index.ts/);
						assert.ok(lines.join("\n").includes(cell.toolCallId.slice(0, 11)), lines.join("\n"));
					} else assert.ok(lines.join("\n").includes(cell.toolCallId.split("/").at(-1)!), lines.join("\n"));
				}
			}
		}
	} finally { controller.dispose(); }
});

test("OMP keeps distinguishing directories when two long targets have identical tails", () => {
	const controller = createToolRenderController({
		isEnabled: () => true, isOmpStyleEnabled: () => true, getTheme: () => undefined, now: () => 500,
	});
	const cells = ["web", "app"].map(id => instance(id, "read", { path: `packages/${id}/src/common/components/index.ts` }, { content: [], isError: false }));
	try {
		for (const cell of cells) { controller.start(cell); controller.end({ ...cell, isError: false }); }
		const lines = cells.flatMap(cell => controller.render(cell, 48, () => ["native"]));
		assert.ok(lines.every(line => visibleWidth(line) <= 48));
		assert.match(lines[1]!, /web.*index.ts.*app.*index.ts/);
	} finally { controller.dispose(); }
});

test("OMP summarizes successful exploration in two rows with targets, optional previews and native expansion", () => {
	let summary = true;
	const controller = createToolRenderController({
		isEnabled: () => true, isOmpStyleEnabled: () => true, isExplorationSummaryEnabled: () => summary,
		getTheme: () => undefined, now: () => 500,
	});
	const result = { content: [{ type: "text", text: "first match\nsecond match" }], isError: false };
	const cells = [
		instance("a", "grep", { pattern: "formatDate", path: "src" }, result),
		instance("b", "read", { path: "src/clock.ts" }, result),
		instance("c", "read", { path: "src/calendar.ts" }, result),
		instance("d", "ls", { path: "test" }, result),
	];
	const render = (width = 80) => cells.flatMap(cell => controller.render(cell, width, () => ["native"]));
	try {
		for (const cell of cells) {
			controller.start(cell);
			controller.end({ ...cell, isError: false });
		}
		const lines = render();
		assert.equal(lines.length, 2);
		assert.match(lines[0]!, /formatDate.*2 files.*test/);
		assert.match(lines[1]!, /src\/clock.ts.*src\/calendar.ts/);
		for (const width of [1, 12, 40, 48, 71, 72, 120]) assert.ok(render(width).every(line => visibleWidth(line) <= width));
		summary = false;
		assert.equal(render().length, 14);
		assert.match(render().join("\n"), /first match/);
		summary = true;
		for (const cell of cells) cell.expanded = true;
		assert.deepEqual(render(), cells.map(() => "native"));
	} finally { controller.dispose(); }
});

test("OMP summary keeps same-name targets distinct, redacts patterns, and respects boundaries", () => {
	const controller = createToolRenderController({
		isEnabled: () => true, isOmpStyleEnabled: () => true, getTheme: () => undefined, now: () => 500,
	});
	const result = { content: [{ type: "text", text: "raw output" }], isError: false };
	const cells = [
		instance("1", "grep", { pattern: "token=hidden", path: "src" }, result),
		instance("2", "read", { path: "packages/a/index.ts" }, result),
		instance("3", "read", { path: "packages/b/index.ts" }, result),
		instance("4", "bash", { command: "ls" }, result),
		instance("5", "read", { path: "test/foo.ts" }, result),
	];
	try {
		for (const cell of cells) { controller.start(cell); controller.end({ ...cell, isError: false }); }
		const text = cells.flatMap(cell => controller.render(cell, 48, () => ["native"])).join("\n");
		assert.doesNotMatch(text, /hidden/);
		assert.match(text, /<redacted>.*a\/index.ts.*b\/index.ts.*Bash.*foo.ts/s);
	} finally { controller.dispose(); }
});

test("OMP read episodes render a path tree instead of one Explored summary", () => {
	const controller = createToolRenderController({
		isExplorationSummaryEnabled: () => false,
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => theme,
		now: () => 500,
	});
	try {
		controller.start({ toolCallId: "read-a", toolName: "read", args: { path: "src/auth.ts" }, cwd: "/workspace/project", timestamp: 100 });
		controller.start({ toolCallId: "read-b", toolName: "read", args: { path: "src/session.ts" }, cwd: "/workspace/project", timestamp: 120 });
		controller.end({ toolCallId: "read-a", toolName: "read", result: { content: [{ type: "text", text: "auth" }] }, isError: false, timestamp: 300 });
		controller.end({ toolCallId: "read-b", toolName: "read", result: { content: [{ type: "text", text: "session" }] }, isError: false, timestamp: 500 });
		const first = instance("read-a", "read", { path: "src/auth.ts" }, { content: [{ type: "text", text: "auth" }], isError: false });
		const second = instance("read-b", "read", { path: "src/session.ts" }, { content: [{ type: "text", text: "session" }], isError: false });
		assert.deepEqual(controller.render(first, 100, () => ["native first"]), []);
		const output = controller.render(second, 100, () => ["native second"]).join("\n");
		assert.match(output, /Read \(2\)/);
		assert.match(output, /├─ .*src\/auth\.ts/);
		assert.match(output, /└─ .*src\/session\.ts/);
		assert.doesNotMatch(output, /Explored/);
	} finally {
		controller.dispose();
	}
});

test("OMP read trees keep the first and latest paths within a fixed row budget", () => {
	const controller = createToolRenderController({
		isExplorationSummaryEnabled: () => false,
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => theme,
		now: () => 1_000,
	});
	try {
		for (let index = 0; index < 100; index += 1) {
			const id = `read-many-${index}`;
			const args = { path: `src/file-${index}.ts` };
			controller.start({ toolCallId: id, toolName: "read", args, cwd: "/workspace/project", timestamp: index });
			controller.end({ toolCallId: id, toolName: "read", result: { content: [{ type: "text", text: "file" }], isError: false }, isError: false, timestamp: 500 + index });
		}
		const result = { content: [{ type: "text", text: "file" }], isError: false };
		const lines = controller.render(instance("read-many-99", "read", { path: "src/file-99.ts" }, result), 100, () => ["native"]);
		const output = lines.join("\n");
		assert.ok(lines.length <= 10, `read tree grew to ${lines.length} rows`);
		assert.match(output, /Read \(100\)/);
		assert.match(output, /src\/file-0\.ts/);
		assert.match(output, /… 94 more paths/);
		assert.match(output, /src\/file-99\.ts/);
		assert.doesNotMatch(output, /src\/file-50\.ts/);
	} finally {
		controller.dispose();
	}
});

test("OMP search renders a bounded match block with result metadata", () => {
	const plainTheme = {
		fg(_color: string, text: string) { return text; },
		bold(text: string) { return text; },
	};
	const controller = createToolRenderController({
		isExplorationSummaryEnabled: () => false,
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => plainTheme,
		now: () => 400,
	});
	try {
		controller.start({ toolCallId: "grep-omp", toolName: "grep", args: { pattern: "refreshToken", path: "src" }, cwd: "/workspace/project", timestamp: 100 });
		const result = {
			content: [{ type: "text", text: "src/auth.ts:42 return refreshToken()\nsrc/session.ts:18 token = refreshToken()\nthird match\nfourth\nfifth\nsixth\nseventh" }],
			details: { matchCount: 3, fileCount: 2 },
			isError: false,
		};
		controller.end({ toolCallId: "grep-omp", toolName: "grep", result, isError: false, timestamp: 400 });
		const lines = controller.render(instance("grep-omp", "grep", { pattern: "refreshToken", path: "src" }, result), 80, () => ["native grep"]);
		const output = lines.join("\n");
		assert.match(output, /╭/);
		assert.match(output, /Search: refreshToken/);
		assert.match(output, /3 matches in 2 files/);
		assert.match(output, /src\/auth\.ts:42/);
		assert.ok(lines.length <= 10, `collapsed search grew to ${lines.length} lines`);
		assert.ok(lines.every((line) => visibleWidth(line) <= 80));
		assert.match(output, /… 1 more line/);
		assert.doesNotMatch(output, /seventh|native grep|Explored/);
	} finally {
		controller.dispose();
	}
});

test("OMP search redacts pattern secrets and absolute preview paths before truncation", () => {
	const controller = createToolRenderController({
		isExplorationSummaryEnabled: () => false,
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => theme,
		now: () => 1_000,
	});
	try {
		const args = { pattern: "password=hunter2", path: "/home/alice/private" };
		const result = {
			content: [{ type: "text", text: "/home/alice/private/a.ts:1 token=topsecret" }],
			details: { matchCount: 1, fileCount: 1 },
			isError: false,
		};
		controller.start({ toolCallId: "grep-private", toolName: "grep", args, cwd: "/workspace/project", timestamp: 500 });
		controller.end({ toolCallId: "grep-private", toolName: "grep", result, isError: false, timestamp: 1_000 });
		const output = controller.render(instance("grep-private", "grep", args, result), 120, () => ["native"]).join("\n");
		assert.doesNotMatch(output, /hunter2|topsecret|\/home\/alice/);
		assert.match(output, /password=<redacted>/);
		assert.match(output, /a\.ts:1 token=<redacted>/);
	} finally {
		controller.dispose();
	}
});

test("OMP previews hide credential aliases and file or UNC absolute paths", () => {
	const controller = createToolRenderController({
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => theme,
		now: () => 1_000,
	});
	try {
		const args = { command: "printf safe" };
		const result = {
			content: [{
				type: "text",
				text: "credential=plain-secret\nAuthorization: opaque-value\nfile:///home/alice/private/a.txt\n\\\\server\\share\\private.txt",
			}],
			details: { exitCode: 0 },
			isError: false,
		};
		controller.start({ toolCallId: "bash-aliases", toolName: "bash", args, cwd: "/workspace/project", timestamp: 500 });
		controller.end({ toolCallId: "bash-aliases", toolName: "bash", result, isError: false, timestamp: 1_000 });
		const output = controller.render(instance("bash-aliases", "bash", args, result), 120, () => ["native"]).join("\n");
		assert.match(output, /credential=<redacted>/);
		assert.match(output, /Authorization=<redacted>/);
		assert.match(output, /<file>/);
		assert.match(output, /private\.txt/);
		assert.doesNotMatch(output, /plain-secret|opaque-value|\/home\/alice|server|share/);
	} finally {
		controller.dispose();
	}
});

test("OMP bash renders a redacted command and bounded output block", () => {
	const plainTheme = {
		fg(_color: string, text: string) { return text; },
		bold(text: string) { return text; },
	};
	const controller = createToolRenderController({
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => plainTheme,
		now: () => 2_000,
	});
	try {
		const args = { command: "curl --password $'delta echo' --token \"charlie\\\" value\" && npm test", cwd: "/workspace/project" };
		const result = {
			content: [{ type: "text", text: "line one\nline two\nline three\nline four\nline five\n42 passed PASSWORD=\"result\\\" secret\"" }],
			details: { exitCode: 0 },
			isError: false,
		};
		controller.start({ toolCallId: "bash-omp", toolName: "bash", args, cwd: "/workspace/project", timestamp: 1_000 });
		controller.end({ toolCallId: "bash-omp", toolName: "bash", result, isError: false, timestamp: 2_000 });
		const lines = controller.render(instance("bash-omp", "bash", args, result), 120, () => ["native bash"]);
		const output = lines.join("\n");
		assert.match(output, /╭/);
		assert.match(output, /Bash/);
		assert.match(output, /\$ curl --password=<redacted>/);
		assert.match(output, /42 passed PASSWORD=<redacted>/);
		assert.doesNotMatch(output, /delta|echo|charlie|value|result|secret|line one|native bash|npm test/);
		assert.ok(lines.length <= 10, `collapsed bash grew to ${lines.length} lines`);
		assert.ok(lines.every((line) => visibleWidth(line) <= 120));
	} finally {
		controller.dispose();
	}
});

test("OMP keeps both failed Edit targets readable at 48 columns live and on replay", () => {
	const directory = "packages/interface/presentation/lib/compat/";
	const cells = ["tool-render.ts", "index.ts"].map(file => instance(file, "edit", { path: directory + file }, {
		content: [{ type: "text", text: `Could not find the exact text in ${directory}${file}. The old text must match exactly including all whitespace and newlines.` }],
		isError: true,
	}));
	for (const [palette, red] of [["light", 31], ["dark", 91]] as const) {
		const controller = createToolRenderController({
			isEnabled: () => true, isOmpStyleEnabled: () => true, now: () => 500,
			getTheme: () => ({ fg: (_tone, text) => `\x1b[${red}m${text}\x1b[39m` }),
		});
		try {
			for (const cell of cells) controller.start({ ...cell, timestamp: 100 });
			for (const cell of cells) controller.end({ ...cell, isError: true });
			for (const replay of [false, true]) {
				if (replay) controller.hydrate([
					{ type: "message", message: { role: "assistant", content: cells.map(cell => ({ type: "toolCall", id: cell.toolCallId, name: "edit", arguments: cell.args })) } },
					...cells.map(cell => ({ type: "message", message: { role: "toolResult", toolCallId: cell.toolCallId, toolName: "edit", ...cell.result } })),
				], "/workspace/project");
				for (const cell of cells) {
					const rows = controller.render(replay ? { toolCallId: cell.toolCallId, toolName: "edit" } : cell, 48, () => ["native"]);
					const text = rows.map(stripVTControlCharacters).join("\n");
					assert.ok(rows.every(row => visibleWidth(row) <= 48));
					assert.ok(text.includes(`✗ Edit: ${cell.toolCallId}`), `${palette} replay=${replay}\n${text}`);
					assert.ok(text.includes(directory));
					assert.match(text, /Could not find the exact text/);
					assert.deepEqual(controller.render({ ...cell, expanded: true }, 48, () => ["native"]), ["native"]);
				}
			}
		} finally { controller.dispose(); }
	}
});

test("only a failed Edit wraps a target wider than its header", () => {
	const controller = createToolRenderController({
		isEnabled: () => true, isOmpStyleEnabled: () => true, getTheme: () => undefined, now: () => 500,
	});
	const file = "日期选择组件.integration.test.spec.ts";
	const args = { path: `src/${file}` };
	try {
		const pending = instance("pending", "edit", args);
		const success = instance("success", "edit", args, { content: [], isError: false });
		for (const cell of [pending, success]) {
			const rows = controller.render(cell, 48, () => ["native"]);
			assert.match(rows[1]!, /Edit: src\/日期/);
			assert.equal(rows.length, 4);
		}
		const failed = instance("failed", "edit", args, { content: [{ type: "text", text: "No match" }], isError: true });
		const rows = controller.render(failed, 48, () => ["native"]);
		assert.ok(rows.every(row => visibleWidth(row) <= 48));
		assert.ok(rows[2]!.includes(file));
		assert.match(rows[3]!, /src\//);
		assert.match(rows[4]!, /No match/);
	} finally { controller.dispose(); }
});

test("OMP edit renders a bounded file diff block with calm borderMuted frame and native diff tokens", () => {
	const calls: Array<[string, string]> = [];
	const trackingTheme = {
		fg(color: string, text: string) { calls.push([color, text]); return text; },
		bold(text: string) { return text; },
	};
	const controller = createToolRenderController({
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => trackingTheme,
		now: () => 1_000,
	});
	try {
		const args = { path: "src/auth.ts" };
		const result = {
			content: [{ type: "text", text: "Updated src/auth.ts" }],
			details: { diff: "@@ -40,2 +40,2 @@\n- return staleToken\n+ return await refreshToken()\n context" },
			isError: false,
		};
		controller.start({ toolCallId: "edit-omp", toolName: "edit", args, cwd: "/workspace/project", timestamp: 500 });
		controller.end({ toolCallId: "edit-omp", toolName: "edit", result, isError: false, timestamp: 1_000 });
		const lines = controller.render(instance("edit-omp", "edit", args, result), 80, () => ["native edit"]);
		const output = lines.join("\n");
		assert.match(output, /╭/);
		assert.match(output, /Edit: src\/auth\.ts/);
		assert.match(output, /- return staleToken/);
		assert.match(output, /\+ return await refreshToken/);
		assert.doesNotMatch(output, /native edit/);
		assert.ok(lines.length <= 12, `collapsed edit grew to ${lines.length} lines`);
		assert.ok(lines.every((line) => visibleWidth(line) <= 80));
		assert.ok(calls.some(([c, t]) => c === "borderMuted" && t.includes("╭")));
		assert.ok(calls.some(([c, t]) => c === "toolDiffAdded" && t.includes("+ return await refreshToken")));
		assert.ok(calls.some(([c, t]) => c === "toolDiffRemoved" && t.includes("- return staleToken")));
		assert.ok(calls.some(([c, t]) => c === "toolDiffContext" && t.includes("context")));
	} finally {
		controller.dispose();
	}
});

test("OMP generic tools use a bounded state card without opaque arguments", () => {
	const plainTheme = {
		fg(_color: string, text: string) { return text; },
		bold(text: string) { return text; },
	};
	const controller = createToolRenderController({
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => plainTheme,
		now: () => 1_000,
	});
	try {
		const args = { intent: "private release intent", prompt: "opaque prompt" };
		const result = { content: [{ type: "text", text: "Committed abc123" }], details: {}, isError: false };
		controller.start({ toolCallId: "git-omp", toolName: "git_finalize", args, cwd: "/workspace/project", timestamp: 500 });
		controller.end({ toolCallId: "git-omp", toolName: "git_finalize", result, isError: false, timestamp: 1_000 });
		const output = controller.render(instance("git-omp", "git_finalize", args, result), 80, () => ["native generic"]).join("\n");
		assert.match(output, /╭/);
		assert.match(output, /Git finalize/);
		assert.match(output, /Committed abc123/);
		assert.doesNotMatch(output, /private release intent|opaque prompt|native generic/);
	} finally {
		controller.dispose();
	}
});

test("OMP tool blocks stay physically bounded across narrow widths and long tokens", () => {
	const plainTheme = {
		fg(_color: string, text: string) { return text; },
		bold(text: string) { return text; },
	};
	const controller = createToolRenderController({
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		getTheme: () => plainTheme,
		now: () => 1_000,
	});
	try {
		const args = { command: `printf ${"x".repeat(300)}` };
		const result = {
			content: [{ type: "text", text: Array.from({ length: 8 }, (_, index) => `${index}:${"界".repeat(120)}`).join("\n") }],
			details: { exitCode: 0 },
			isError: false,
		};
		controller.start({ toolCallId: "bash-width", toolName: "bash", args, cwd: "/workspace/project", timestamp: 500 });
		controller.end({ toolCallId: "bash-width", toolName: "bash", result, isError: false, timestamp: 1_000 });
		for (const width of [40, 80, 120, 160]) {
			const lines = controller.render(instance("bash-width", "bash", args, result), width, () => ["native"]);
			assert.ok(lines.length <= 10, `${width} columns rendered ${lines.length} rows`);
			assert.ok(lines.every((line) => visibleWidth(line) <= width), `${width} columns overflowed`);
		}
	} finally {
		controller.dispose();
	}
});

test("runtime profile switching restores the classic exploration episode without rehydration", () => {
	let omp = true;
	const controller = createToolRenderController({
		isExplorationSummaryEnabled: () => false,
		isEnabled: () => true,
		isOmpStyleEnabled: () => omp,
		getTheme: () => theme,
		now: () => 500,
	});
	try {
		const readArgs = { path: "src/a.ts" };
		const grepArgs = { pattern: "render", path: "src" };
		const readResult = { content: [{ type: "text", text: "file" }], isError: false };
		const grepResult = { content: [{ type: "text", text: "match" }], details: { matchCount: 1, fileCount: 1 }, isError: false };
		controller.start({ toolCallId: "switch-read", toolName: "read", args: readArgs, cwd: "/workspace/project", timestamp: 100 });
		controller.start({ toolCallId: "switch-grep", toolName: "grep", args: grepArgs, cwd: "/workspace/project", timestamp: 120 });
		controller.end({ toolCallId: "switch-read", toolName: "read", result: readResult, isError: false, timestamp: 400 });
		controller.end({ toolCallId: "switch-grep", toolName: "grep", result: grepResult, isError: false, timestamp: 500 });

		const ompRead = controller.render(instance("switch-read", "read", readArgs, readResult), 100, () => ["native"]);
		const ompSearch = controller.render(instance("switch-grep", "grep", grepArgs, grepResult), 100, () => ["native"]);
		assert.match(ompRead.join("\n"), /Read/);
		assert.match(ompSearch.join("\n"), /Search: render/);

		omp = false;
		const classic = [
			...controller.render(instance("switch-read", "read", readArgs, readResult), 100, () => ["native"]),
			...controller.render(instance("switch-grep", "grep", grepArgs, grepResult), 100, () => ["native"]),
		].join("\n");
		assert.equal(classic.match(/Explored/g)?.length, 1);
		assert.match(classic, /read 1 file · searched 1 pattern/);
	} finally {
		controller.dispose();
	}
});

test("exploration episodes use one representative and settle by wall-clock span", () => {
	let now = 100;
	const controller = createToolRenderController({ isEnabled: () => true, getTheme: () => theme, now: () => now });
	try {
		controller.start?.({ toolCallId: "read-1", toolName: "read", args: { path: "src/a.ts" }, cwd: "/workspace/project", timestamp: 100 });
		controller.start?.({ toolCallId: "grep-1", toolName: "grep", args: { pattern: "render", path: "src" }, cwd: "/workspace/project", timestamp: 120 });

		const read = instance("read-1", "read", { path: "src/a.ts" });
		const grep = instance("grep-1", "grep", { pattern: "render", path: "src" });
		assert.deepEqual(controller.render(read, 100, () => ["native read"]), []);
		assert.match(controller.render(grep, 100, () => ["native grep"]).join("\n"), /Exploring · search src · \+1/);

		now = 300;
		controller.end?.({ toolCallId: "grep-1", toolName: "grep", result: { content: [{ type: "text", text: "match" }] }, isError: false, timestamp: 300 });
		Object.assign(grep, { isPartial: false, result: { content: [{ type: "text", text: "match" }], isError: false } });
		assert.match(controller.render(grep, 100, () => ["native grep"]).join("\n"), /Exploring/);

		now = 500;
		controller.end?.({ toolCallId: "read-1", toolName: "read", result: { content: [{ type: "text", text: "file" }] }, isError: false, timestamp: 500 });
		Object.assign(read, { isPartial: false, result: { content: [{ type: "text", text: "file" }], isError: false } });
		const settled = controller.render(grep, 100, () => ["native grep"]).join("\n");
		assert.match(settled, /Explored · read 1 file · searched 1 pattern · 400ms/);
		assert.match(settled, /<success>/);
	} finally {
		controller.dispose();
	}
});

test("exact registered Skill reads retain their loading and loaded identity", () => {
	let now = 100;
	const controller = createToolRenderController({
		isEnabled: () => true,
		getTheme: () => theme,
		now: () => now,
		resolveSkillName: (args) => (args as { path?: string }).path === "/skills/release/SKILL.md" ? "release-notes" : undefined,
	});
	try {
		controller.start({ toolCallId: "skill-1", toolName: "read", args: { path: "/skills/release/SKILL.md" }, cwd: "/workspace/project", timestamp: now, skillName: "release-notes" });
		const read = instance("skill-1", "read", { path: "/skills/release/SKILL.md" });
		assert.match(controller.render(read, 100, () => ["native read"]).join("\n"), /Skill\(release-notes\) · loading/);
		now = 300;
		controller.end({ toolCallId: "skill-1", toolName: "read", result: { content: [] }, isError: false, timestamp: now });
		Object.assign(read, { isPartial: false, result: { content: [], isError: false } });
		assert.match(controller.render(read, 100, () => ["native read"]).join("\n"), /Skill\(release-notes\) · loaded/);
	} finally {
		controller.dispose();
	}
});

test("OMP leaves process_update rendering entirely native", () => {
	const controller = createToolRenderController({
		isEnabled: () => true,
		isOmpStyleEnabled: () => true,
		isArtifactProjectionEnabled: () => true,
		getTheme: () => theme,
		now: () => 1_000,
	});
	try {
		let calls = 0;
		const output = controller.render(instance("process-1", "process_update", { title: "Task" }), 80, () => {
			calls += 1;
			return ["native process_update"];
		});
		assert.deepEqual(output, ["native process_update"]);
		assert.equal(calls, 1);
	} finally {
		controller.dispose();
	}
});

test("subagent launch and wait results retain their native renderer across lifecycle states", () => {
	for (const omp of [false, true]) {
		const controller = createToolRenderController({
			isEnabled: () => true,
			isOmpStyleEnabled: () => omp,
			getTheme: () => theme,
			now: () => 1_000,
		});
		try {
			for (const name of ["subagent", "subagent_wait", "web_research", "aux_summarize"]) {
				const tool = instance(`${name}-async`, name, { async: true });
				controller.start({ toolCallId: tool.toolCallId, toolName: name, args: {}, cwd: "/tmp" });
				for (const result of [undefined, { content: [{ type: "text", text: "Async: scout [run-id]\nThe async run is detached and running in the background." }] }]) {
					if (result) {
						controller.end({ toolCallId: tool.toolCallId, toolName: name, result, isError: false });
						Object.assign(tool, { isPartial: false, result });
					}
					for (const width of [40, 80, 120]) {
						assert.deepEqual(controller.render(tool, width, function (actualWidth) {
							assert.equal(this, tool);
							assert.equal(actualWidth, width);
							return ["native subagent status"];
						}), ["native subagent status"]);
					}
				}
			}
		} finally {
			controller.dispose();
		}
	}
});

test("file receipts remain attached to native rows when compact summaries are disabled", () => {
	const controller = createToolRenderController({
		isEnabled: () => false,
		isArtifactProjectionEnabled: () => true,
		getTheme: () => theme,
		now: () => 1_000,
	});
	try {
		controller.setArtifact({
			version: 2,
			receiptId: "receipt-1",
			requestId: "request-1",
			revision: 1,
			anchorToolCallId: "edit-1",
			files: [{ path: "src/app.ts", operation: "modified", sources: ["edit"] }],
			successfulWrites: 1,
			failedWrites: 0,
			gitReconciled: false,
			startedAt: 1,
			revisedAt: 2,
		});
		const edit = instance("edit-1", "edit", { path: "src/app.ts" }, { content: [], isError: false });
		const output = controller.render(edit, 100, () => ["native edit"]).join("\n");
		assert.match(output, /native edit/);
		assert.match(output, /Files 1 changed/);
		assert.match(output, /src\/app\.ts/);
	} finally {
		controller.dispose();
	}
});

test("failed compact rows redact credential URLs and absolute paths before truncation", () => {
	const controller = createToolRenderController({
		isEnabled: () => true,
		getTheme: () => ({
			fg(_color: string, text: string) { return text; },
			bold(text: string) { return text; },
		}),
		now: () => 1_000,
	});
	try {
		const read = instance(
			"read-error",
			"read",
			{ path: "/workspace/project/src/missing.ts" },
			{
				content: [{
					type: "text",
					text: "ENOENT: request https://alice:hunter2@example.invalid/private failed for '/home/alice/private/project/secret.txt' token=credential-value",
				}],
				isError: true,
			},
		);
		for (const width of [80, 120, 160]) {
			const lines = controller.render(read, width, () => ["native read"]);
			const output = lines.join("\n");
			assert.ok(lines.every((line) => visibleWidth(line) <= width));
			assert.match(output, /Read failed · src\/missing\.ts · ENOENT/);
			assert.doesNotMatch(output, /alice|hunter2|credential-value|\/home\//);
			assert.doesNotMatch(output, /to expand/);
		}

		const windows = instance("windows-error", "read", {}, {
			content: [{ type: "text", text: String.raw`ENOENT: C:\Users\Alice Smith\private\secret.txt` }],
			isError: true,
		});
		const windowsOutput = controller.render(windows, 160, () => ["native read"]).join("\n");
		assert.match(windowsOutput, /secret\.txt/);
		assert.doesNotMatch(windowsOutput, /C:\\Users|Alice Smith|private/);

		const bracketed = instance("bracketed-error", "read", {}, {
			content: [{ type: "text", text: "ENOENT: [/home/alice/private/secret.txt]" }],
			isError: true,
		});
		const bracketedOutput = controller.render(bracketed, 160, () => ["native read"]).join("\n");
		assert.match(bracketedOutput, /\[secret\.txt\]/);
		assert.doesNotMatch(bracketedOutput, /\/home\/alice|private/);
	} finally {
		controller.dispose();
	}
});

test("adjacent failures with the same safe reason collapse onto the latest row", () => {
	const controller = createToolRenderController({ isEnabled: () => true, getTheme: () => theme, now: () => 1_000 });
	const result = { content: [{ type: "text", text: "service unavailable" }], isError: true };
	try {
		controller.start({ toolCallId: "fetch-1", toolName: "fetch_content", args: {}, cwd: "/workspace/project" });
		controller.start({ toolCallId: "fetch-2", toolName: "fetch_content", args: {}, cwd: "/workspace/project" });
		controller.end({ toolCallId: "fetch-1", toolName: "fetch_content", result, isError: true });
		controller.end({ toolCallId: "fetch-2", toolName: "fetch_content", result, isError: true });
		assert.deepEqual(controller.render(instance("fetch-1", "fetch_content", {}, result), 120, () => ["native first"]), []);
		assert.match(controller.render(instance("fetch-2", "fetch_content", {}, result), 120, () => ["native second"]).join("\n"), /failed · service unavailable.*×2/);
	} finally {
		controller.dispose();
	}
});

test("custom tools use one safe terminal row without copying opaque arguments", () => {
	const controller = createToolRenderController({ isEnabled: () => true, getTheme: () => theme, now: () => 1_000 });
	try {
		const tool = instance(
			"git-1",
			"git_finalize",
			{ intent: "private intent" },
			{ content: [{ type: "text", text: "Committed abc123" }], details: {}, isError: false },
		);
		const output = controller.render(tool, 100, () => ["native custom"]).join("\n");
		assert.match(output, /Git finalize · Committed abc123/);
		assert.match(output, /<success>/);
		assert.doesNotMatch(output, /private intent|native custom/);
	} finally {
		controller.dispose();
	}
});

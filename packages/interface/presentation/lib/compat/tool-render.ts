import { basename, isAbsolute, relative, resolve, sep, win32 } from "node:path";
import { sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import { MAX_PERSISTED_ARTIFACTS, MAX_PERSISTED_ARTIFACT_BYTES } from "../artifacts.ts";
import { sanitizeSystemText } from "../system-events.ts";
import type { FileArtifact, PresentationArtifactState } from "../types.ts";
import type { CompatibilityTheme } from "./user-message.ts";

type OriginalRender = (this: unknown, width: number) => string[];

interface ToolResultLike {
	content?: unknown;
	details?: unknown;
	isError?: unknown;
}

interface ToolComponentLike {
	toolName?: unknown;
	toolCallId?: unknown;
	args?: unknown;
	cwd?: unknown;
	expanded?: unknown;
	isPartial?: unknown;
	result?: ToolResultLike;
	executionStarted?: unknown;
	ui?: { requestRender?(): void };
}

export interface ToolLifecycleStart {
	toolCallId: string;
	toolName: string;
	args: unknown;
	cwd: string;
	timestamp?: number;
	requestId?: string;
	skillName?: string;
}

export interface ToolLifecycleEnd {
	toolCallId: string;
	toolName: string;
	result: unknown;
	isError: boolean;
	timestamp?: number;
}

interface ToolState {
	id: string;
	name: string;
	args: unknown;
	cwd: string;
	turnId: number;
	requestId?: string;
	skillName?: string;
	startedAt?: number;
	endedAt?: number;
	result?: ToolResultLike;
	isError: boolean;
	groupId?: number;
	component?: ToolComponentLike;
}

interface ExplorationEpisode {
	id: number;
	members: string[];
}

export interface ToolRenderOptions {
	isEnabled(): boolean;
	isOmpStyleEnabled?(): boolean;
	isExplorationSummaryEnabled?(): boolean;
	isArtifactProjectionEnabled?(): boolean;
	getTheme(): CompatibilityTheme | undefined;
	now(): number;
	resolveSkillName?(args: unknown, cwd: string): string | undefined;
}

export interface ToolRenderController {
	start(input: ToolLifecycleStart): void;
	end(input: ToolLifecycleEnd): void;
	hydrate(entries: readonly unknown[], cwd: string): void;
	boundary(): void;
	setArtifact(state: PresentationArtifactState): void;
	render(instance: unknown, width: number, original: OriginalRender): string[];
	dispose(): void;
}

const NATIVE_TOOLS = new Set(["process_update", "subagent", "subagent_wait", "web_research", "aux_summarize"]);
const EXPLORATION = new Set(["read", "grep", "find", "ls"]);
const SEARCH = new Set(["grep", "find"]);
const MUTATION = new Set(["edit", "write"]);
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const SEARCH_PREVIEW_LINES = 6;
const OUTPUT_PREVIEW_LINES = 4;
const DIFF_PREVIEW_LINES = 8;

interface BlockSection {
	label?: string;
	lines: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isArtifactState(value: unknown): value is PresentationArtifactState {
	if (!isRecord(value)
		|| value.version !== 2
		|| typeof value.receiptId !== "string"
		|| typeof value.requestId !== "string"
		|| typeof value.revision !== "number"
		|| !Number.isInteger(value.revision)
		|| typeof value.anchorToolCallId !== "string"
		|| !Array.isArray(value.files)
		|| (value.totalFiles !== undefined && (typeof value.totalFiles !== "number" || !Number.isInteger(value.totalFiles) || value.totalFiles < value.files.length))
		|| (value.omittedFiles !== undefined && (typeof value.omittedFiles !== "number" || !Number.isInteger(value.omittedFiles) || value.omittedFiles < 0))
		|| (value.totalAdditions !== undefined && (typeof value.totalAdditions !== "number" || !Number.isInteger(value.totalAdditions) || value.totalAdditions < 0))
		|| (value.totalDeletions !== undefined && (typeof value.totalDeletions !== "number" || !Number.isInteger(value.totalDeletions) || value.totalDeletions < 0))
		|| (value.truncated !== undefined && value.truncated !== true)
		|| typeof value.successfulWrites !== "number"
		|| typeof value.failedWrites !== "number"
		|| typeof value.gitReconciled !== "boolean"
		|| typeof value.startedAt !== "number"
		|| typeof value.revisedAt !== "number") return false;
	return value.files.every((file) => isRecord(file)
		&& typeof file.path === "string"
		&& [file.additions, file.deletions].every(n => n === undefined || (typeof n === "number" && Number.isSafeInteger(n) && n >= 0))
		&& (file.operation === "added" || file.operation === "modified" || file.operation === "deleted" || file.operation === "unknown")
		&& Array.isArray(file.sources)
		&& file.sources.every((source) => typeof source === "string"));
}

/** Bound historical v2 entries in memory without rewriting session history. */
export function boundArtifactState(state: PresentationArtifactState): PresentationArtifactState {
	const totalFiles = state.totalFiles ?? state.files.length;
	const totalAdditions = state.totalAdditions ?? state.files.reduce((total, file) => total + (file.additions ?? 0), 0);
	const totalDeletions = state.totalDeletions ?? state.files.reduce((total, file) => total + (file.deletions ?? 0), 0);
	const files: FileArtifact[] = state.files.slice(0, MAX_PERSISTED_ARTIFACTS).map((file) => ({
		path: sanitizeSystemText(file.path, 240) || "file",
		operation: file.operation,
		...(typeof file.additions === "number" && Number.isFinite(file.additions) && file.additions >= 0 ? { additions: Math.floor(file.additions) } : {}),
		...(typeof file.deletions === "number" && Number.isFinite(file.deletions) && file.deletions >= 0 ? { deletions: Math.floor(file.deletions) } : {}),
		sources: file.sources.slice(0, 8).map((source) => sanitizeSystemText(source, 40)).filter(Boolean),
		...(file.preExisting === true ? { preExisting: true } : {}),
	}));
	const includeTotals = state.totalFiles !== undefined
		|| state.omittedFiles !== undefined
		|| state.totalAdditions !== undefined
		|| state.totalDeletions !== undefined
		|| state.truncated === true
		|| totalFiles > files.length;
	const supersedes = sanitizeSystemText(state.supersedes, 240);
	const bounded: PresentationArtifactState = {
		version: 2,
		receiptId: sanitizeSystemText(state.receiptId, 240) || "receipt",
		requestId: sanitizeSystemText(state.requestId, 240) || "request",
		revision: state.revision,
		...(supersedes ? { supersedes } : {}),
		anchorToolCallId: sanitizeSystemText(state.anchorToolCallId, 240) || "tool",
		files,
		...(includeTotals ? {
			totalFiles,
			omittedFiles: Math.max(0, totalFiles - files.length),
			totalAdditions,
			totalDeletions,
			...(state.truncated === true || totalFiles > files.length ? { truncated: true as const } : {}),
		} : {}),
		successfulWrites: state.successfulWrites,
		failedWrites: state.failedWrites,
		gitReconciled: state.gitReconciled,
		...(state.reverted === true ? { reverted: true as const } : {}),
		startedAt: state.startedAt,
		revisedAt: state.revisedAt,
	};
	while (bounded.files.length > 0 && Buffer.byteLength(JSON.stringify(bounded), "utf8") > MAX_PERSISTED_ARTIFACT_BYTES) {
		bounded.files.pop();
		bounded.totalFiles = totalFiles;
		bounded.omittedFiles = Math.max(0, totalFiles - bounded.files.length);
		bounded.totalAdditions = totalAdditions;
		bounded.totalDeletions = totalDeletions;
		bounded.truncated = true;
	}
	return bounded;
}

function textOutput(result: ToolResultLike | undefined): string {
	if (!Array.isArray(result?.content)) return "";
	for (const item of result.content) {
		if (isRecord(item) && item.type === "text" && typeof item.text === "string") return item.text;
	}
	return "";
}

function outputLineCount(result: ToolResultLike | undefined): number {
	return textOutput(result).split(/\r?\n/).filter((line) => line.trim().length > 0).length;
}

function exitCode(result: ToolResultLike | undefined): number | undefined {
	if (!isRecord(result?.details)) return undefined;
	const value = result.details.exitCode;
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function formatDuration(ms: number): string {
	const safe = Math.max(0, ms);
	if (safe < 1_000) return `${Math.floor(safe)}ms`;
	const seconds = Math.floor(safe / 1_000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
}

function strong(theme: CompatibilityTheme | undefined, value: string): string {
	try {
		return theme?.bold ? theme.bold(value) : value;
	} catch {
		return value;
	}
}

function color(theme: CompatibilityTheme | undefined, tone: string, value: string): string {
	try {
		return theme ? theme.fg(tone, value) : value;
	} catch {
		return value;
	}
}

function collapseAbsolutePaths(value: string): string {
	return value
		.replace(/\bfile:\/\/[^\s'"<>]+/gi, "<file>")
		.replace(/\\\\[^\s'"]+/g, (path) => win32.basename(path))
		.replace(/(['"])(\/[^'"\r\n]+)\1/g, (_match, quote: string, path: string) => `${quote}${basename(path)}${quote}`)
		.replace(/\b[A-Za-z]:\\[^'"\r\n<>\[\](){},;:]+/g, (path) => win32.basename(path.trim()))
		.replace(/(^|[\s(\[{:<=>])((?:\/[^/\s'"\]),;:}>]+)+)/g, (_match, prefix: string, path: string) => `${prefix}${basename(path)}`);
}

function redactDisplay(value: string, collapsePaths = false): string {
	let display = sanitizeSystemText(value, value.length)
		.replace(/https?:\/\/[^\s'"<>]+/gi, "<url>")
		.replace(/\b(Bearer|Basic)\b.*$/gi, "$1 <redacted>")
		.replace(/\b([A-Za-z0-9_]*(?:api[_-]?key|token|secret|password|credential|authorization|private[_-]?key)[A-Za-z0-9_-]*)\b(?:\s*[:=]\s*|\s+).*$/gi, "$1=<redacted>")
		.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/gi, "<redacted>");
	if (collapsePaths) display = collapseAbsolutePaths(display);
	return sanitizeSystemText(display, 2_000);
}

function safeError(result: ToolResultLike | undefined): string {
	const code = exitCode(result);
	const first = textOutput(result).split(/\r?\n/).map((line) => line.trim()).find(Boolean);
	let detail = redactDisplay(first ?? "", true);
	if (/^(?:command )?exited with code \d+$/i.test(detail)) detail = "";
	const summary = truncateToWidth(detail || "no error detail", 120, "…");
	return code === undefined ? summary : detail ? `exit ${code} · ${summary}` : `exit ${code}`;
}

function insideWorkspace(path: string, cwd: string): boolean {
	const rel = relative(resolve(cwd), path);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function displayPath(value: unknown, cwd: string): string {
	if (typeof value !== "string" || !value.trim()) return "...";
	const target = resolve(cwd, value);
	const path = insideWorkspace(target, cwd) ? relative(resolve(cwd), target) || basename(target) : basename(target);
	return sanitizeSystemText(path.length > 240 ? `…${path.slice(-239)}` : path, 240) || "...";
}

function fitPath(path: string, width: number): string {
	const size = visibleWidth(path);
	if (size <= width) return path;
	return width <= 1 ? "…" : `…${sliceByColumn(path, size - width + 1, width - 1, true)}`;
}

function pathArg(args: unknown): unknown {
	if (!isRecord(args)) return undefined;
	return args.path ?? args.file_path ?? args.filePath ?? args.file;
}

function explorationTarget(state: ToolState): string {
	const path = displayPath(pathArg(state.args), state.cwd);
	if (state.name === "read") return `read ${path}`;
	if (state.name === "grep" || state.name === "find") return `search ${path}`;
	return `list ${path}`;
}

function labelFor(name: string): string {
	const known: Record<string, string> = {
		git_finalize: "Git finalize",
		web_research: "Web research",
		aux_summarize: "Summarize",
		web_search: "Web search",
		fetch_content: "Fetch content",
		get_search_content: "Search content",
		subagent: "Subagent",
	};
	if (known[name]) return known[name]!;
	const words = name.replace(/[._-]+/g, " ").trim();
	return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : "Tool";
}

function customSuccess(state: ToolState): string {
	if (state.name === "git_finalize") {
		const first = textOutput(state.result).split(/\r?\n/).map((line) => line.trim()).find(Boolean);
		if (first) return sanitizeSystemText(first, 100);
	}
	return "completed";
}

function artifactDiff(file: FileArtifact, theme: CompatibilityTheme | undefined): string {
	const additions = file.additions ?? 0;
	const deletions = file.deletions ?? 0;
	if (!additions && !deletions) return "";
	const addition = additions ? color(theme, "success", `+${additions}`) : "";
	const deletion = deletions ? color(theme, "error", `-${deletions}`) : "";
	return ` ${addition}${addition && deletion ? color(theme, "muted", "/") : ""}${deletion}`;
}

function artifactOperation(file: FileArtifact, theme: CompatibilityTheme | undefined): string {
	const marker = { added: "A", modified: "M", deleted: "D", unknown: "?" }[file.operation];
	return `${color(theme, "muted", marker)} ${sanitizeSystemText(file.path, 120)}${artifactDiff(file, theme)}`;
}

function artifactSummary(state: PresentationArtifactState, theme: CompatibilityTheme | undefined): string {
	if (state.reverted) {
		return `${color(theme, "warning", "◆")} ${strong(theme, "Files")} · unchanged · net changes reverted`;
	}
	const totalFiles = state.totalFiles ?? state.files.length;
	const additions = state.totalAdditions ?? state.files.reduce((total, file) => total + (file.additions ?? 0), 0);
	const deletions = state.totalDeletions ?? state.files.reduce((total, file) => total + (file.deletions ?? 0), 0);
	const shown = state.files.slice(0, 2).map((file) => artifactOperation(file, theme));
	const more = totalFiles - shown.length;
	const total = `${color(theme, "success", "◆")} ${strong(theme, "Files")} ${totalFiles} changed${artifactDiff({ additions, deletions } as FileArtifact, theme)}`;
	const details = shown.length ? ` · ${shown.join(" · ")}` : "";
	return `${total} · /changes${details}${more > 0 ? color(theme, "muted", ` · +${more} more`) : ""}`;
}

function artifactDetails(state: PresentationArtifactState, theme: CompatibilityTheme | undefined): string[] {
	if (state.reverted) return [color(theme, "warning", "Files unchanged · net changes reverted")];
	const lines = state.files.map((file) => artifactOperation(file, theme));
	if (state.omittedFiles) lines.push(color(theme, "muted", `… ${state.omittedFiles} more files omitted from session storage`));
	return lines;
}

function terminal(state: ToolState): boolean {
	return state.endedAt !== undefined || state.result !== undefined;
}

function runningLine(
	label: string,
	state: ToolState,
	theme: CompatibilityTheme | undefined,
	now: number,
): string {
	const elapsed = state.startedAt === undefined ? 0 : now - state.startedAt;
	const frame = SPINNER[Math.floor(Math.max(0, elapsed) / 200) % SPINNER.length]!;
	return `${color(theme, "accent", frame)} ${strong(theme, "Running")} · ${label} · ${formatDuration(elapsed)}`;
}

function terminalLine(state: ToolState, theme: CompatibilityTheme | undefined): string {
	const label = state.skillName ? `Skill(${state.skillName})` : labelFor(state.name);
	const elapsed = state.startedAt !== undefined && state.endedAt !== undefined
		? ` · ${formatDuration(state.endedAt - state.startedAt)}`
		: "";
	if (state.isError) {
		return `${color(theme, "error", "✗")} ${strong(theme, label)} · failed · ${safeError(state.result)}${elapsed}`;
	}
	return `${color(theme, "success", "◆")} ${strong(theme, label)} · ${state.skillName ? "loaded" : customSuccess(state)}${elapsed}`;
}

function bashLine(state: ToolState, theme: CompatibilityTheme | undefined, now: number): string {
	if (!terminal(state)) {
		if (state.startedAt === undefined) return `${color(theme, "muted", "◆")} ${strong(theme, "Bash")} · pending`;
		return runningLine("Bash", state, theme, now);
	}
	const elapsed = state.startedAt !== undefined && state.endedAt !== undefined
		? ` · ${formatDuration(state.endedAt - state.startedAt)}`
		: "";
	const lines = outputLineCount(state.result);
	const lineText = lines > 0 ? `${lines} line${lines === 1 ? "" : "s"}` : "no output";
	if (state.isError) {
		return `${color(theme, "error", "✗")} ${strong(theme, "Bash")} · failed · ${safeError(state.result)} · ${lineText}${elapsed}`;
	}
	return `${color(theme, "success", "◆")} ${strong(theme, "Bash")} · completed · ${lineText}${elapsed}`;
}

function explorationLine(
	episode: ExplorationEpisode,
	states: Map<string, ToolState>,
	theme: CompatibilityTheme | undefined,
	now: number,
): { representative?: string; line?: string } {
	const members = episode.members.map((id) => states.get(id)).filter((state): state is ToolState => Boolean(state));
	const normal = members.filter((state) => !state.isError);
	const representative = normal.at(-1)?.id;
	if (!representative) return {};
	const active = normal.filter((state) => !terminal(state));
	if (active.length > 0) {
		const current = active.at(-1)!;
		const otherCount = Math.max(0, normal.length - 1);
		const started = normal.map((state) => state.startedAt).filter((value): value is number => value !== undefined);
		const elapsed = started.length > 0 ? ` · ${formatDuration(now - Math.min(...started))}` : "";
		const frame = SPINNER[Math.floor(Math.max(0, now - (started.length > 0 ? Math.min(...started) : now)) / 200) % SPINNER.length]!;
		return {
			representative,
			line: `${color(theme, "accent", frame)} ${strong(theme, "Exploring")} · ${explorationTarget(current)}${otherCount > 0 ? ` · +${otherCount}` : ""}${elapsed}`,
		};
	}
	const reads = normal.filter((state) => state.name === "read").length;
	const searches = normal.filter((state) => state.name === "grep" || state.name === "find").length;
	const lists = normal.filter((state) => state.name === "ls").length;
	const parts: string[] = [];
	if (reads) parts.push(`read ${reads} file${reads === 1 ? "" : "s"}`);
	if (searches) parts.push(`searched ${searches} pattern${searches === 1 ? "" : "s"}`);
	if (lists) parts.push(`listed ${lists} director${lists === 1 ? "y" : "ies"}`);
	const starts = normal.map((state) => state.startedAt).filter((value): value is number => value !== undefined);
	const ends = normal.map((state) => state.endedAt).filter((value): value is number => value !== undefined);
	const elapsed = starts.length > 0 && ends.length > 0 ? ` · ${formatDuration(Math.max(...ends) - Math.min(...starts))}` : "";
	return {
		representative,
		line: `${color(theme, "success", "◆")} ${strong(theme, "Explored")} · ${parts.join(" · ")}${elapsed}`,
	};
}

function explorationSummary(
	episode: ExplorationEpisode, states: Map<string, ToolState>, width: number,
	theme: CompatibilityTheme | undefined, now: number,
): string[] {
	const members = episode.members.map(id => states.get(id)!);
	if (members.some(state => !terminal(state))) {
		const line = explorationLine(episode, states, theme, now).line;
		return line ? [truncateToWidth(line, width, "…")] : [];
	}
	const searches = members.filter(state => SEARCH.has(state.name));
	const reads = members.filter(state => state.name === "read");
	const lists = members.filter(state => state.name === "ls");
	const path = (state: ToolState) => displayPath(pathArg(state.args), state.cwd);
	const parts: string[] = [];
	if (searches.length) {
		const args = searches[0]!.args;
		const pattern = isRecord(args) && typeof args.pattern === "string" ? redactDisplay(args.pattern, true) : "…";
		parts.push(`Search ${truncateToWidth(pattern, Math.max(8, Math.floor(width / 3)), "…")}${searches.length > 1 ? ` +${searches.length - 1}` : ""}`);
	}
	if (reads.length) parts.push(`Read ${reads.length} file${reads.length === 1 ? "" : "s"}`);
	if (lists.length) parts.push(`List ${path(lists[0]!)}${lists.length > 1 ? ` +${lists.length - 1}` : ""}`);
	const header = `${color(theme, "success", "•")} ${parts.join(color(theme, "muted", " · "))}`;
	const lines = [truncateToWidth(header, width, "…")];
	const paths = [...new Set((reads.length ? reads : searches).map(path))];
	if (!paths.length || width < 6) return lines;
	const shown = paths.length <= 2 ? paths : [paths[0]!, paths.at(-1)!];
	const suffix = paths.length > 2 ? ` · +${paths.length - 2}` : "";
	const space = width - 2 - visibleWidth(suffix) - (shown.length - 1) * 3;
	const perPath = Math.floor(space / shown.length);
	const targets = shown.map(value => fitPath(value, perPath));
	if (targets.length === 2 && targets[0] === targets[1] && perPath >= 8) {
		// The shared suffix hid the only meaningful difference (e.g. web vs app).
		const parts = shown.map(value => value.split(sep));
		const split = parts[0]!.findIndex((part, i) => part !== parts[1]![i]);
		for (const [i, path] of parts.entries()) {
			const dir = truncateToWidth(path[split] ?? "…", Math.floor(perPath / 2), "…");
			targets[i] = `${dir}/…/${fitPath(path.at(-1)!, perPath - visibleWidth(dir) - 3)}`;
		}
	}
	lines.push(truncateToWidth(`  ${color(theme, "muted", targets.join(" · ") + suffix)}`, width, "…"));
	return lines;
}

function renderBlock(
	header: string,
	sections: BlockSection[],
	width: number,
	theme: CompatibilityTheme | undefined,
	tone: string,
): string[] {
	const safeWidth = Math.max(0, Math.floor(width));
	if (safeWidth < 8) return safeWidth < 1 ? [] : [truncateToWidth(header, safeWidth, "…")];
	const border = (value: string) => color(theme, tone, value);
	const horizontal = "─";
	const bar = (left: string, right: string, label?: string): string => {
		const prefix = `${left}${horizontal.repeat(3)}`;
		const suffix = right;
		const available = Math.max(0, safeWidth - visibleWidth(prefix) - visibleWidth(suffix));
		const renderedLabel = label ? truncateToWidth(` ${label} `, available, "…") : "";
		const fill = horizontal.repeat(Math.max(0, available - visibleWidth(renderedLabel)));
		return `${border(prefix)}${renderedLabel}${border(`${fill}${suffix}`)}`;
	};
	const innerWidth = Math.max(1, safeWidth - 4);
	const lines = [bar("╭", "╮", header)];
	for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
		const section = sections[sectionIndex]!;
		if (section.label) lines.push(bar("├", "┤", color(theme, "muted", section.label)));
		for (const raw of section.lines) {
			const content = truncateToWidth(raw, innerWidth, "…");
			lines.push(`${border("│")} ${content}${" ".repeat(Math.max(0, innerWidth - visibleWidth(content)))} ${border("│")}`);
		}
	}
	lines.push(bar("╰", "╯"));
	return lines;
}

function numericDetail(result: ToolResultLike | undefined, key: string): number | undefined {
	if (!isRecord(result?.details)) return undefined;
	const value = result.details[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function safePreviewLines(result: ToolResultLike | undefined, limit: number): string[] {
	const allLines = textOutput(result)
		.split(/\r?\n/)
		.filter((line) => line.trim().length > 0);
	if (allLines.length === 0) return ["(no output)"];
	const lines = allLines.slice(0, limit).map((line) => redactDisplay(line, true).trimEnd());
	const hidden = allLines.length - lines.length;
	if (hidden > 0) lines.push(`… ${hidden} more line${hidden === 1 ? "" : "s"}`);
	return lines;
}

function genericBlock(
	state: ToolState,
	width: number,
	theme: CompatibilityTheme | undefined,
	now: number,
	label = labelFor(state.name),
	previewLines = OUTPUT_PREVIEW_LINES,
): string[] {
	const live = !terminal(state);
	const elapsed = state.startedAt === undefined ? 0 : (state.endedAt ?? now) - state.startedAt;
	const marker = live
		? color(theme, "accent", SPINNER[Math.floor(Math.max(0, elapsed) / 200) % SPINNER.length] ?? "⠋")
		: state.isError ? color(theme, "error", "✗") : color(theme, "success", "◆");
	const header = `${marker} ${strong(theme, label)}${elapsed > 0 ? color(theme, "muted", ` · ${formatDuration(elapsed)}`) : ""}`;
	const body = live
		? [color(theme, "dim", "Running…")]
		: state.isError ? [safeError(state.result)] : safePreviewLines(state.result, previewLines).map((line) => color(theme, "toolOutput", line));
	return renderBlock(header, [{ lines: body }], width, theme, "borderMuted");
}

function listBlock(
	state: ToolState,
	width: number,
	theme: CompatibilityTheme | undefined,
	now: number,
): string[] {
	return genericBlock(
		state,
		width,
		theme,
		now,
		`List: ${displayPath(pathArg(state.args), state.cwd)}`,
		SEARCH_PREVIEW_LINES,
	);
}

function editBlock(
	state: ToolState,
	width: number,
	theme: CompatibilityTheme | undefined,
	now: number,
): string[] {
	const live = !terminal(state);
	const elapsed = state.startedAt === undefined ? 0 : (state.endedAt ?? now) - state.startedAt;
	const marker = live
		? color(theme, "accent", SPINNER[Math.floor(Math.max(0, elapsed) / 200) % SPINNER.length] ?? "⠋")
		: state.isError ? color(theme, "error", "✗") : color(theme, "success", "◆");
	const title = state.name === "write" ? "Write" : "Edit";
	const path = displayPath(pathArg(state.args), state.cwd);
	let header = `${marker} ${title}: ${path}`;
	const args = isRecord(state.args) ? state.args : {};
	const details = isRecord(state.result?.details) ? state.result.details : {};
	const source = [details.diff, args.previewDiff, args.diff, args.patch]
		.find((value): value is string => typeof value === "string" && value.trim().length > 0);
	const sourceLines = source?.split(/\r?\n/);
	let body = sourceLines
		?? (live ? [color(theme, "dim", "Preparing preview…")] : safePreviewLines(state.result, 1));
	const hidden = Math.max(0, body.length - DIFF_PREVIEW_LINES);
	body = body.slice(0, DIFF_PREVIEW_LINES).map((line) => sourceLines ? redactDisplay(line, true).trimEnd() : line).map((line) => {
		if (!sourceLines) return state.isError ? line : color(theme, "toolOutput", line);
		if (line.startsWith("+") && !line.startsWith("+++")) return color(theme, "toolDiffAdded", line);
		if (line.startsWith("-") && !line.startsWith("---")) return color(theme, "toolDiffRemoved", line);
		if (line.startsWith("@@")) return color(theme, "muted", line);
		return color(theme, "toolDiffContext", line);
	});
	if (hidden > 0) body.push(color(theme, "dim", `… ${hidden} more lines`));
	// Reserve the frame and label padding (╭─── … ╮) before fitting a failed target.
	if (state.name === "edit" && state.isError && width >= 8 && visibleWidth(header) > width - 7) {
		const file = basename(path);
		const directory = path.slice(0, -file.length);
		if (directory) body.unshift(...wrapTextWithAnsi(directory, width - 4));
		header = `${marker} ${title}: ${file}`;
		if (visibleWidth(header) > width - 7) {
			header = `${marker} ${title}`;
			body.unshift(...wrapTextWithAnsi(file, width - 4));
		}
	}
	if (elapsed > 0) header += color(theme, "muted", ` · ${formatDuration(elapsed)}`);
	return renderBlock(header, [{ lines: body }], width, theme, "borderMuted");
}

function bashBlock(
	state: ToolState,
	width: number,
	theme: CompatibilityTheme | undefined,
	now: number,
): string[] {
	const args = isRecord(state.args) ? state.args : {};
	const rawCommand = typeof args.command === "string" ? args.command : "…";
	const command = truncateToWidth(redactDisplay(rawCommand, true), Math.max(20, width - 6), "…");
	const live = !terminal(state);
	const elapsed = state.startedAt === undefined ? 0 : (state.endedAt ?? now) - state.startedAt;
	const marker = live
		? color(theme, "accent", SPINNER[Math.floor(Math.max(0, elapsed) / 200) % SPINNER.length] ?? "⠋")
		: state.isError ? color(theme, "error", "✗") : color(theme, "success", "◆");
	const exit = exitCode(state.result);
	const meta = [elapsed > 0 ? formatDuration(elapsed) : "", exit !== undefined ? `exit ${exit}` : ""].filter(Boolean).join(" · ");
	const header = `${marker} ${strong(theme, "Bash")}${meta ? color(theme, "muted", ` · ${meta}`) : ""}`;
	const sections: BlockSection[] = [{ lines: [`$ ${command}`] }];
	if (!live) {
		const allOutput = textOutput(state.result)
			.split(/\r?\n/)
			.filter((line) => line.trim().length > 0);
		const output = allOutput.slice(-OUTPUT_PREVIEW_LINES).map((line) => {
			const clean = redactDisplay(line, true).trimEnd();
			return state.isError ? clean : color(theme, "toolOutput", clean);
		});
		if (allOutput.length > output.length) output.unshift(color(theme, "dim", `… ${allOutput.length - output.length} earlier lines`));
		sections.push({ label: "Output", lines: output.length > 0 ? output : [color(theme, "dim", "(no output)")] });
	}
	return renderBlock(header, sections, width, theme, "borderMuted");
}

function searchBlock(
	state: ToolState,
	width: number,
	theme: CompatibilityTheme | undefined,
	now: number,
): string[] {
	const args = isRecord(state.args) ? state.args : {};
	const pattern = typeof args.pattern === "string" ? truncateToWidth(redactDisplay(args.pattern, true), 80, "…") : "…";
	const matches = numericDetail(state.result, "matchCount");
	const files = numericDetail(state.result, "fileCount");
	const meta = matches !== undefined
		? ` · ${matches} match${matches === 1 ? "" : "es"}${files !== undefined ? ` in ${files} file${files === 1 ? "" : "s"}` : ""}`
		: "";
	const elapsed = state.startedAt === undefined ? 0 : (state.endedAt ?? now) - state.startedAt;
	const live = !terminal(state);
	const marker = live
		? color(theme, "accent", SPINNER[Math.floor(Math.max(0, elapsed) / 200) % SPINNER.length] ?? "⠋")
		: state.isError ? color(theme, "error", "✗") : "⌕";
	const header = `${marker} Search: ${pattern}${meta ? color(theme, "muted", meta) : ""}${elapsed > 0 ? color(theme, "muted", ` · ${formatDuration(elapsed)}`) : ""}`;
	const body = live
		? [color(theme, "dim", explorationTarget(state))]
		: state.isError ? [safeError(state.result)] : safePreviewLines(state.result, SEARCH_PREVIEW_LINES).map((line) => color(theme, "toolOutput", line));
	return renderBlock(header, [{ lines: body }], width, theme, "borderMuted");
}

function readTree(
	episode: ExplorationEpisode,
	states: Map<string, ToolState>,
	theme: CompatibilityTheme | undefined,
	now: number,
): { representative?: string; lines: string[] } {
	const members = episode.members
		.map((id) => states.get(id))
		.filter((state): state is ToolState => state?.name === "read");
	const representative = members.at(-1)?.id;
	if (!representative) return { lines: [] };
	const active = members.some((state) => !terminal(state));
	const started = members.map((state) => state.startedAt).filter((value): value is number => value !== undefined);
	const ended = members.map((state) => state.endedAt).filter((value): value is number => value !== undefined);
	const elapsed = started.length > 0
		? active
			? now - Math.min(...started)
			: ended.length > 0 ? Math.max(...ended) - Math.min(...started) : 0
		: 0;
	const marker = active
		? color(theme, "accent", SPINNER[Math.floor(Math.max(0, elapsed) / 200) % SPINNER.length] ?? "⠋")
		: color(theme, members.some((state) => state.isError) ? "warning" : "success", "•");
	const rows: Array<ToolState | string> = members.length <= 7
		? members
		: [...members.slice(0, 5), `… ${members.length - 6} more paths`, members.at(-1)!];
	const lines = [`${marker} ${strong(theme, "Read")} (${members.length})${elapsed > 0 ? color(theme, "dim", ` · ${formatDuration(elapsed)}`) : ""}`];
	for (let index = 0; index < rows.length; index += 1) {
		const row = rows[index]!;
		const connector = color(theme, "borderMuted", index === rows.length - 1 ? "└─ " : "├─ ");
		if (typeof row === "string") {
			lines.push(`${connector}${color(theme, "dim", row)}`);
			continue;
		}
		const status = row.isError ? `${color(theme, "error", "✗")} ` : !terminal(row) ? `${color(theme, "accent", "…")} ` : "";
		lines.push(`${connector}${status}${displayPath(pathArg(row.args), row.cwd)}`);
	}
	return { representative, lines };
}

export function createToolRenderController(options: ToolRenderOptions): ToolRenderController {
	const states = new Map<string, ToolState>();
	const episodes = new Map<number, ExplorationEpisode>();
	const artifactsByRequest = new Map<string, PresentationArtifactState>();
	const artifactsByAnchor = new Map<string, PresentationArtifactState>();
	const supersededArtifactAnchors = new Set<string>();
	let activeEpisode: ExplorationEpisode | undefined;
	let nextEpisodeId = 0;
	let currentTurnId = 0;
	let timer: ReturnType<typeof setInterval> | undefined;

	const stopTimer = (): void => {
		if (timer) clearInterval(timer);
		timer = undefined;
	};

	const resetState = (): void => {
		stopTimer();
		states.clear();
		episodes.clear();
		artifactsByRequest.clear();
		artifactsByAnchor.clear();
		supersededArtifactAnchors.clear();
		activeEpisode = undefined;
		currentTurnId = 0;
		nextEpisodeId = 0;
	};

	const requestRender = (state: ToolState | undefined): void => state?.component?.ui?.requestRender?.();

	const refreshTimer = (): void => {
		const running = options.isEnabled()
			? [...states.values()].filter((state) => state.turnId === currentTurnId && state.name !== "process_update" && state.startedAt !== undefined && !terminal(state) && state.component)
			: [];
		if (running.length === 0) {
			stopTimer();
			return;
		}
		if (timer) return;
		timer = setInterval(() => {
			if (!options.isEnabled()) {
				stopTimer();
				return;
			}
			for (const state of states.values()) {
				if (state.turnId === currentTurnId && state.name !== "process_update" && state.startedAt !== undefined && !terminal(state)) requestRender(state);
			}
		}, 200);
		timer.unref?.();
	};

	const upsertFromInstance = (instance: ToolComponentLike): ToolState | undefined => {
		if (typeof instance.toolName !== "string" || typeof instance.toolCallId !== "string") return undefined;
		let state = states.get(instance.toolCallId);
		if (!state) {
			state = {
				id: instance.toolCallId,
				name: instance.toolName,
				args: instance.args ?? {},
				cwd: typeof instance.cwd === "string" ? instance.cwd : process.cwd(),
				turnId: currentTurnId,
				isError: false,
			};
			states.set(state.id, state);
		}
		state.component = instance;
		state.args = instance.args ?? state.args;
		state.skillName ??= state.name === "read" ? options.resolveSkillName?.(state.args, state.cwd) : undefined;
		if (instance.executionStarted === true && instance.isPartial === true) state.startedAt ??= options.now();
		if (instance.result !== undefined && instance.isPartial === false) {
			state.result = instance.result;
			state.isError ||= instance.result.isError === true;
			if (state.isError && state.groupId) isolateFailure(state);
			state.endedAt ??= options.now();
		}
		return state;
	};

	const applyArtifact = (artifact: PresentationArtifactState): void => {
		const previous = artifactsByRequest.get(artifact.requestId);
		if (previous && previous.revision >= artifact.revision) return;
		if (previous && previous.anchorToolCallId !== artifact.anchorToolCallId) {
			supersededArtifactAnchors.add(previous.anchorToolCallId);
			artifactsByAnchor.delete(previous.anchorToolCallId);
			requestRender(states.get(previous.anchorToolCallId));
		}
		artifactsByRequest.set(artifact.requestId, artifact);
		artifactsByAnchor.set(artifact.anchorToolCallId, artifact);
		supersededArtifactAnchors.delete(artifact.anchorToolCallId);
		requestRender(states.get(artifact.anchorToolCallId));
	};

	const duplicateFailure = (state: ToolState): { representative: string; count: number } => {
		const turn = [...states.values()].filter((candidate) => candidate.turnId === state.turnId);
		const index = turn.findIndex((candidate) => candidate.id === state.id);
		const key = `${state.name}\0${safeError(state.result)}`;
		let first = index;
		let last = index;
		while (first > 0) {
			const candidate = turn[first - 1]!;
			if (!terminal(candidate) || !candidate.isError || `${candidate.name}\0${safeError(candidate.result)}` !== key) break;
			first -= 1;
		}
		while (last + 1 < turn.length) {
			const candidate = turn[last + 1]!;
			if (!terminal(candidate) || !candidate.isError || `${candidate.name}\0${safeError(candidate.result)}` !== key) break;
			last += 1;
		}
		return { representative: turn[last]?.id ?? state.id, count: last - first + 1 };
	};

	// A failure may arrive after the following reads have already started.
	// Split by call order, not completion order, including during session replay.
	const isolateFailure = (state: ToolState): void => {
		const episode = state.groupId && episodes.get(state.groupId);
		if (!episode) return;
		const tail = episode.members.splice(episode.members.indexOf(state.id));
		delete state.groupId;
		if (episode === activeEpisode) activeEpisode = undefined;
		if (!episode.members.length) episodes.delete(episode.id);
		else requestRender(states.get(episode.members.at(-1)!));
		if (tail.length > 1) {
			const next = { id: ++nextEpisodeId, members: tail.slice(1) };
			episodes.set(next.id, next);
			for (const id of next.members) states.get(id)!.groupId = next.id;
		}
	};

	return {
		start(input) {
			const prior = states.get(input.toolCallId);
			const state: ToolState = {
				...(prior ?? {}),
				id: input.toolCallId,
				name: input.toolName,
				args: input.args,
				cwd: input.cwd,
				turnId: prior?.turnId ?? currentTurnId,
				...(input.requestId ? { requestId: input.requestId } : {}),
				...(input.skillName ? { skillName: input.skillName } : {}),
				startedAt: prior?.startedAt ?? input.timestamp ?? options.now(),
				isError: false,
			};
			const groupable = EXPLORATION.has(input.toolName);
			if (groupable && !input.skillName) {
				activeEpisode ??= { id: ++nextEpisodeId, members: [] };
				activeEpisode.members.push(input.toolCallId);
				episodes.set(activeEpisode.id, activeEpisode);
				state.groupId = activeEpisode.id;
				const previous = activeEpisode.members.at(-2);
				requestRender(previous ? states.get(previous) : undefined);
			} else {
				activeEpisode = undefined;
			}
			states.set(input.toolCallId, state);
			refreshTimer();
		},
		end(input) {
			const state = states.get(input.toolCallId) ?? {
				id: input.toolCallId,
				name: input.toolName,
				args: {},
				cwd: process.cwd(),
				turnId: currentTurnId,
				isError: false,
			};
			state.result = input.result as ToolResultLike;
			state.isError = input.isError;
			state.endedAt = input.timestamp ?? options.now();
			states.set(input.toolCallId, state);
			if (input.isError) {
				activeEpisode = undefined;
				isolateFailure(state);
			}
			requestRender(state);
			if (state.groupId) {
				for (const id of episodes.get(state.groupId)?.members ?? []) requestRender(states.get(id));
			}
			if (input.isError) {
				for (const candidate of states.values()) {
					if (candidate.turnId === state.turnId) requestRender(candidate);
				}
			}
			refreshTimer();
		},
		hydrate(entries, cwd) {
			resetState();
			const pendingArtifacts = new Map<string, PresentationArtifactState>();
			for (const entryValue of entries) {
				if (!isRecord(entryValue)) continue;
				if (entryValue.type === "custom" && entryValue.customType === "presentation-artifact-state-v2") {
					if (isArtifactState(entryValue.data)) {
						const artifact = boundArtifactState(entryValue.data);
						const previous = pendingArtifacts.get(artifact.requestId);
						if (!previous || artifact.revision > previous.revision) {
							if (previous && previous.anchorToolCallId !== artifact.anchorToolCallId) {
								supersededArtifactAnchors.add(previous.anchorToolCallId);
							}
							pendingArtifacts.set(artifact.requestId, artifact);
						} else if (previous.anchorToolCallId !== artifact.anchorToolCallId) {
							supersededArtifactAnchors.add(artifact.anchorToolCallId);
						}
					}
					continue;
				}
				if (entryValue.type !== "message" || !isRecord(entryValue.message)) continue;
				const message = entryValue.message;
				if (message.role === "assistant" && Array.isArray(message.content)) {
					currentTurnId += 1;
					activeEpisode = undefined;
					for (const content of message.content) {
						if (!isRecord(content)
							|| content.type !== "toolCall"
							|| typeof content.id !== "string"
							|| typeof content.name !== "string") continue;
						const args = content.arguments ?? {};
						const skillName = content.name === "read" ? options.resolveSkillName?.(args, cwd) : undefined;
						const state: ToolState = {
							id: content.id,
							name: content.name,
							args,
							cwd,
							turnId: currentTurnId,
							...(skillName ? { skillName } : {}),
							isError: false,
						};
						const groupable = EXPLORATION.has(state.name);
						if (groupable && !skillName) {
							activeEpisode ??= { id: ++nextEpisodeId, members: [] };
							activeEpisode.members.push(state.id);
							episodes.set(activeEpisode.id, activeEpisode);
							state.groupId = activeEpisode.id;
						} else {
							activeEpisode = undefined;
						}
						states.set(state.id, state);
					}
					activeEpisode = undefined;
				} else if (message.role === "toolResult" && typeof message.toolCallId === "string") {
					const prior = states.get(message.toolCallId);
					const name = typeof message.toolName === "string" ? message.toolName : prior?.name;
					if (!name) continue;
					const state: ToolState = prior ?? {
						id: message.toolCallId,
						name,
						args: {},
						cwd,
						turnId: currentTurnId,
						isError: false,
					};
					state.result = {
						content: message.content,
						details: message.details,
						isError: message.isError === true,
					};
					state.isError = message.isError === true;
					if (state.isError) isolateFailure(state);
					states.set(state.id, state);
				}
			}
			for (const artifact of pendingArtifacts.values()) {
				if (states.has(artifact.anchorToolCallId)) applyArtifact(artifact);
			}
			activeEpisode = undefined;
		},
		boundary() {
			activeEpisode = undefined;
			currentTurnId += 1;
			stopTimer();
		},
		setArtifact(artifact) {
			applyArtifact(artifact);
		},
		render(instanceValue, width, original) {
			const instance = instanceValue as ToolComponentLike;
			// Stateful tools own their live UI and compact result presentation.
			if (typeof instance.toolName === "string" && NATIVE_TOOLS.has(instance.toolName)) return original.call(instanceValue, width);
			const state = upsertFromInstance(instance);
			refreshTimer();
			const artifactEnabled = options.isArtifactProjectionEnabled?.() ?? options.isEnabled();
			const artifact = artifactEnabled && typeof instance.toolCallId === "string" ? artifactsByAnchor.get(instance.toolCallId) : undefined;
			const compactTools = options.isEnabled();
			const ompStyle = options.isOmpStyleEnabled?.() ?? false;
			const ompCompact = compactTools && ompStyle;
			const projectArtifact = Boolean(artifact);
			const withArtifact = (lines: string[]): string[] => artifact && ompCompact && width > 0
				? [...lines, truncateToWidth(artifactSummary(artifact, options.getTheme()), width, "…")]
				: lines;
			if (!compactTools && !projectArtifact) return original.call(instanceValue, width);
			if (instance.expanded === true) {
				const native = original.call(instanceValue, width);
				if (ompStyle) return native;
				return artifact ? [...native, ...artifactDetails(artifact, options.getTheme()).map((line) => truncateToWidth(line, width, "…"))] : native;
			}
			if (typeof instance.toolCallId === "string" && supersededArtifactAnchors.has(instance.toolCallId)) return [];
			if (artifact && !ompCompact) {
				if (!compactTools) {
					const native = original.call(instanceValue, width);
					return width < 1 ? native : [...native, "", truncateToWidth(artifactSummary(artifact, options.getTheme()), width, "…")];
				}
				return width < 1 ? [] : ["", truncateToWidth(artifactSummary(artifact, options.getTheme()), width, "…")];
			}
			if (!state) return artifact && ompCompact && width > 0
				? ["", truncateToWidth(artifactSummary(artifact, options.getTheme()), width, "…")]
				: original.call(instanceValue, width);
			try {
				if (state.groupId && ompCompact && (options.isExplorationSummaryEnabled?.() ?? true)) {
					const episode = episodes.get(state.groupId)!;
					if (width < 1 || episode.members.at(-1) !== state.id) return [];
					return explorationSummary(episode, states, width, options.getTheme(), options.now());
				}
				if (state.isError && !state.skillName && EXPLORATION.has(state.name)) {
					if (width < 1) return [];
					const label = `✗ ${labelFor(state.name)} failed`;
					const path = displayPath(pathArg(state.args), state.cwd);
					const space = Math.max(12, width - visibleWidth(label) - 15);
					const target = visibleWidth(path) <= space ? path : basename(path);
					const inline = visibleWidth(target) <= space ? target : "";
					const line = `${color(options.getTheme(), "error", label)} · ${inline ? `${inline} · ` : ""}${safeError(state.result)}`;
					const lines = [truncateToWidth(line, width, "…")];
					if (path !== inline && width > 4) {
						const remaining = inline ? path.slice(0, -inline.length) : path;
						for (const row of wrapTextWithAnsi(remaining, width - 2)) lines.push(`  ${row}`);
					}
					return lines;
				}
				const duplicate = state.isError && !EXPLORATION.has(state.name) && !MUTATION.has(state.name) ? duplicateFailure(state) : undefined;
				if (duplicate && duplicate.representative !== state.id) return [];
				let line: string | undefined;
				if (state.groupId && (!options.isOmpStyleEnabled?.() || state.name === "read")) {
					if (options.isOmpStyleEnabled?.()) {
						const episode = episodes.get(state.groupId);
						const group = episode ? readTree(episode, states, options.getTheme(), options.now()) : { lines: [] };
						if (group.representative !== state.id) return [];
						return width < 1 ? [] : withArtifact(["", ...group.lines.map((value) => truncateToWidth(value, width, "…"))]);
					}
					const episode = episodes.get(state.groupId);
					const group = episode ? explorationLine(episode, states, options.getTheme(), options.now()) : {};
					if (group.representative !== state.id) return [];
					line = group.line;
				} else if (options.isOmpStyleEnabled?.() && SEARCH.has(state.name)) {
					return withArtifact(["", ...searchBlock(state, width, options.getTheme(), options.now())]);
				} else if (state.skillName) {
					line = terminal(state)
						? terminalLine(state, options.getTheme())
						: `${color(options.getTheme(), "accent", "◆")} ${strong(options.getTheme(), `Skill(${state.skillName})`)} · loading`;
				} else if (state.name === "bash") {
					if (options.isOmpStyleEnabled?.()) return withArtifact(["", ...bashBlock(state, width, options.getTheme(), options.now())]);
					line = bashLine(state, options.getTheme(), options.now());
				} else if (options.isOmpStyleEnabled?.() && MUTATION.has(state.name)) {
					return withArtifact(["", ...editBlock(state, width, options.getTheme(), options.now())]);
				} else if (options.isOmpStyleEnabled?.() && state.name === "ls") {
					return withArtifact(["", ...listBlock(state, width, options.getTheme(), options.now())]);
				} else if (EXPLORATION.has(state.name)) {
					if (!terminal(state)) line = runningLine(explorationTarget(state), state, options.getTheme(), options.now());
					else line = `${color(options.getTheme(), "success", "◆")} ${strong(options.getTheme(), "Explored")} · ${explorationTarget(state)}`;
				} else {
					if (options.isOmpStyleEnabled?.()) return withArtifact(["", ...genericBlock(state, width, options.getTheme(), options.now())]);
					line = terminal(state)
						? terminalLine(state, options.getTheme())
						: runningLine(labelFor(state.name), state, options.getTheme(), options.now());
				}
				if (line && duplicate && duplicate.count > 1) line += color(options.getTheme(), "muted", ` · ×${duplicate.count}`);
				refreshTimer();
				return !line || width < 1 ? [] : ["", truncateToWidth(line, width, "…")];
			} catch {
				return original.call(instanceValue, width);
			}
		},
		dispose() {
			resetState();
		},
	};
}

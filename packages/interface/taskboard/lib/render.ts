import { Text, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";

import { isProcessSnapshot, isProcessTelemetry, sanitizeProcessText, stepElapsedMs } from "./state.ts";
import type {
	ActivitySnapshot,
	TaskboardRenderState,
	ProcessSnapshot,
	ProcessStatus,
	ProcessStep,
	ProcessStepTelemetry,
	ProcessTelemetry,
	RecentToolOutcome,
	RuntimeStage,
	ToolActivity,
} from "./types.ts";

export type ProcessTone = "accent" | "borderMuted" | "success" | "dim" | "muted" | "error" | "warning" | "text";

export interface ProcessTheme {
	fg(color: ProcessTone, text: string): string;
	bold(text: string): string;
}

interface ToolResultLike {
	content: Array<{ type: string; text?: string }>;
	details?: unknown;
}

const STATUS_META: Record<ProcessStatus, { symbol: string; label: string; tone: ProcessTone }> = {
	running: { symbol: "●", label: "Running", tone: "accent" },
	waiting: { symbol: "·", label: "Waiting", tone: "muted" },
	blocked: { symbol: "!", label: "Blocked", tone: "warning" },
	completed: { symbol: "✓", label: "Done", tone: "success" },
	interrupted: { symbol: "!", label: "Interrupted", tone: "warning" },
};

const STAGE_LABELS: Partial<Record<RuntimeStage, string>> = {
	starting: "Starting",
	analyzing: "Analyzing request",
	preparing_tools: "Preparing tools",
	running_tools: "Running tools",
	analyzing_results: "Analyzing results",
	drafting: "Drafting response",
};

function doneCount(snapshot: ProcessSnapshot): number {
	return snapshot.steps.filter((step) => step.status === "done").length;
}

function currentStep(snapshot: ProcessSnapshot): ProcessStep | undefined {
	return snapshot.steps.find((step) => step.status === "active")
		?? snapshot.steps.find((step) => step.status === "failed")
		?? snapshot.steps.find((step) => step.status === "pending")
		?? snapshot.steps.at(-1);
}

function stepCount(snapshot: ProcessSnapshot, step = currentStep(snapshot)): string {
	const position = snapshot.status === "completed" || !step ? doneCount(snapshot) : snapshot.steps.indexOf(step) + 1;
	return `${position}/${snapshot.steps.length}`;
}

function stepProgress(snapshot: ProcessSnapshot, step = currentStep(snapshot)): string {
	const count = stepCount(snapshot, step);
	return snapshot.status === "completed" || !step ? count : `Step ${count}`;
}

function stepSymbol(step: ProcessStep): string {
	if (step.status === "done") return "✓";
	if (step.status === "active") return "●";
	if (step.status === "failed") return "!";
	return "○";
}

function formatTool(tool: Pick<ToolActivity, "toolName" | "label">): string {
	if (!tool.label || tool.label === tool.toolName) return tool.toolName;
	// Aux updates already include the tool name ("web_research · model").
	if (tool.label.startsWith(`${tool.toolName} `) || tool.label.startsWith(`${tool.toolName} ·`)) return tool.label;
	return `${tool.toolName} ${tool.label}`;
}

function formatOutcome(outcome: RecentToolOutcome): string {
	return `${outcome.isError ? "!" : "✓"} ${formatTool(outcome)}`;
}

function toolFailure(activity: ActivitySnapshot): string | undefined {
	return !activity.activeTools.length && activity.recentOutcome?.isError ? "Latest tool failed" : undefined;
}

function fit(lines: string[], width: number): string[] {
	if (width < 1) return [];
	return lines.map((line) => truncateToWidth(line, width, "…"));
}

function formatElapsed(ms: number | undefined): string {
	if (ms === undefined) return "—";
	const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	const suffix = `${String(minutes).padStart(hours > 0 ? 2 : 1, "0")}m${String(seconds).padStart(2, "0")}s`;
	return hours > 0 ? `${hours}h${suffix}` : suffix;
}

function formatTokens(count: number): string {
	if (count < 1_000) return Math.round(count).toString();
	if (count < 10_000) return `${(count / 1_000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1_000)}k`;
	return `${(count / 1_000_000).toFixed(1)}M`;
}

function detailLine(snapshot: ProcessSnapshot): string | undefined {
	if (snapshot.status === "blocked" && snapshot.blocker) return `Need: ${snapshot.blocker}`;
	if (snapshot.status === "interrupted" && snapshot.update) return `Update: ${snapshot.update}`;
	if (snapshot.status === "completed" && snapshot.verification) return `Verification: ${snapshot.verification}`;
	if (snapshot.update) return `Update: ${snapshot.update}`;
	if (snapshot.artifacts.length > 0) return `Artifacts: ${snapshot.artifacts.map((artifact) => artifact.label).join(" · ")}`;
	return undefined;
}

function passiveLines(state: TaskboardRenderState, theme: ProcessTheme): string[] {
	const label = STAGE_LABELS[state.activity.stage];
	if (!label) return [];
	const count = state.activity.activeTools.length;
	const activity = count ? `Running ${count} tool${count === 1 ? "" : "s"}` : toolFailure(state.activity);
	const suffix = activity ? ` · ${activity}` : "";
	return [`${theme.fg("accent", "●")} ${label}${suffix}`];
}

function telemetryForStep(
	snapshot: ProcessSnapshot,
	telemetry: ProcessTelemetry | undefined,
	step: ProcessStep | undefined,
): ProcessStepTelemetry | undefined {
	if (!step || !telemetry) return undefined;
	const index = snapshot.steps.indexOf(step);
	return telemetry.steps[index]?.text === step.text ? telemetry.steps[index] : undefined;
}

function totalElapsedMs(telemetry: ProcessTelemetry | undefined, now: number): number | undefined {
	if (!telemetry || telemetry.steps.length === 0) return undefined;
	let total = 0;
	let observed = false;
	for (const step of telemetry.steps) {
		const elapsed = stepElapsedMs(step, now);
		if (elapsed === undefined) continue;
		observed = true;
		total += elapsed;
	}
	return observed ? total : undefined;
}

function formatTokenPair(usage: { input: number; output: number }): string {
	return `↑${formatTokens(usage.input)} ↓${formatTokens(usage.output)}`;
}

function compactHeading(snapshot: ProcessSnapshot, current: ProcessStep, width: number, theme: ProcessTheme, elapsed?: number): string {
	const prefix = "▸ ";
	const title = `${prefix}${snapshot.title}`;
	const phase = snapshot.phase ? `阶段 ${snapshot.phase.index} · ` : "";
	const count = stepCount(snapshot, current);
	let suffix = ` · ${phase}步骤 ${count}`;
	if (width < 48 || visibleWidth(title + suffix) > width) suffix = ` · ${phase}${count}`;
	if (snapshot.phase && visibleWidth(title + suffix) > width) suffix = ` · 阶段${snapshot.phase.index} · ${count}`;
	if (visibleWidth(suffix) + 5 > width) suffix = ` · ${count}`;
	if (visibleWidth(suffix) + 3 > width) {
		const clipped = truncateToWidth(snapshot.title, Math.max(0, width - visibleWidth(prefix)), "…");
		return `${theme.fg("muted", prefix)}${theme.fg("text", clipped)}`;
	}
	const timer = elapsed !== undefined && width >= 48 ? ` · ${formatElapsed(elapsed)}` : "";
	const styleSuffix = (raw: string) => raw.split(" · ").map((part, index) =>
		index === 0 ? theme.fg("muted", part) : `${theme.fg("dim", " · ")}${theme.fg("muted", part)}`,
	).join("");
	if (visibleWidth(title + suffix + timer) <= width) {
		return `${theme.fg("muted", prefix)}${theme.fg("text", snapshot.title)}${styleSuffix(suffix + timer)}`;
	}
	const fittedTitle = truncateToWidth(snapshot.title, Math.max(0, width - visibleWidth(prefix) - visibleWidth(suffix)), "…");
	return `${theme.fg("muted", prefix)}${theme.fg("text", fittedTitle)}${styleSuffix(suffix)}`;
}

function compactAction(snapshot: ProcessSnapshot, current: ProcessStep): string {
	switch (snapshot.status) {
		case "running": return current.text;
		case "blocked": return snapshot.blocker ?? current.text;
		case "waiting":
			if (snapshot.waitingForContinuation || snapshot.update === "Waiting for continuation") return "等待继续";
			return snapshot.update ?? "等待继续";
		case "interrupted":
			if (snapshot.update === "Run stopped after an error") return "已中断，运行出错";
			return snapshot.update && snapshot.update !== "Run interrupted" ? snapshot.update : "已中断";
		case "completed":
			return snapshot.verification ?? snapshot.update ?? "已完成";
	}
}

function phaseLabel(snapshot: ProcessSnapshot): string {
	return snapshot.phase ? `第 ${snapshot.phase.index} 阶段` : "";
}

export function goalStatus(state: TaskboardRenderState): string {
	switch (state.goal?.status) {
		case "paused": return "目标已暂停";
		case "budget_limited": return "目标预算用尽";
		case "complete": return "目标已完成";
		case "active": return state.snapshot?.status === "completed" ? "目标继续" : "";
		default: return "";
	}
}

function compactLines(state: TaskboardRenderState, width: number, theme: ProcessTheme): string[] {
	const snapshot = state.snapshot!;
	const current = currentStep(snapshot)!;
	const running = snapshot.status === "running";
	const elapsed = running ? stepElapsedMs(telemetryForStep(snapshot, state.telemetry, current), state.now) : undefined;
	const goal = goalStatus(state);
	const goalIsAction = goal && (snapshot.status === "completed" || snapshot.waitingForContinuation);
	const action = goalIsAction
		? state.goal?.status === "active" ? `本阶段已完成，${goal}` : goal
		: compactAction(snapshot, current);
	const goalAlert = state.goal?.status === "paused" || state.goal?.status === "budget_limited";
	const goalTone: ProcessTone = goalAlert ? "warning" : "muted";
	const fittedAction = fitFact(action, width, action);
	const actionLine = goalIsAction
		? (goalAlert ? theme.bold(theme.fg("warning", fittedAction)) : theme.fg("muted", fittedAction))
		: snapshot.status === "blocked" || snapshot.status === "interrupted"
			? theme.bold(theme.fg("warning", fittedAction))
			: snapshot.status === "running"
				? theme.fg("text", fittedAction)
				: theme.fg("muted", fittedAction);
	const lines = [
		compactHeading(snapshot, current, width, theme, elapsed),
		actionLine,
	];
	const failure = running && state.activityMode === "full" && toolFailure(state.activity);
	if (goal && !goalIsAction) lines.push(theme.fg(goalTone, `  ${goal}`));
	else if (failure) lines.push(theme.fg("error", `  ${failure}`));
	return lines;
}

function modelSummary(models: readonly string[]): string {
	if (models.length === 0) return "—";
	return models.length === 1 ? truncateToWidth(models[0]!, 32, "…") : `${models.length} models`;
}

function alignColumns(left: string, right: string, width: number): string {
	const rightWidth = visibleWidth(right);
	const leftWidth = visibleWidth(left);
	if (!right || leftWidth + rightWidth >= width) return truncateToWidth(left, width, "…");
	return `${left}${" ".repeat(width - leftWidth - rightWidth)}${right}`;
}

function boxRow(content: string, width: number, theme: ProcessTheme): string {
	if (width < 3) return truncateToWidth(content, width);
	const innerWidth = width - 2;
	const body = truncateToWidth(content, innerWidth);
	const padding = " ".repeat(Math.max(0, innerWidth - visibleWidth(body)));
	return `${theme.fg("borderMuted", "│")}${body}${padding}${theme.fg("borderMuted", "│")}`;
}

function boxBorder(kind: "top" | "section" | "bottom", width: number, theme: ProcessTheme, label = ""): string {
	if (width < 2) return truncateToWidth(label, width);
	const [left, right] = kind === "top" ? ["╭", "╮"] : kind === "bottom" ? ["╰", "╯"] : ["├", "┤"];
	const innerWidth = width - 2;
	if (kind === "section" && label) {
		const prefix = truncateToWidth("─ ", innerWidth);
		const labelText = truncateToWidth(`${label} `, Math.max(0, innerWidth - visibleWidth(prefix)));
		const fill = "─".repeat(Math.max(0, innerWidth - visibleWidth(prefix) - visibleWidth(labelText)));
		return `${theme.fg("borderMuted", `${left}${prefix}`)}${theme.fg("muted", labelText)}${theme.fg("borderMuted", `${fill}${right}`)}`;
	}
	const fill = "─".repeat(Math.max(0, innerWidth));
	return theme.fg("borderMuted", `${left}${fill}${right}`);
}

function hasObservedTelemetry(metric: ProcessStepTelemetry | undefined): metric is ProcessStepTelemetry {
	return Boolean(metric && (
		metric.activeSince !== undefined
		|| metric.activeMs > 0
		|| metric.turns > 0
		|| metric.models.length > 0
		|| Object.values(metric.usage).some((value) => value > 0)
	));
}

function taskMetrics(metric: ProcessStepTelemetry | undefined, now: number, width: number): string {
	if (!hasObservedTelemetry(metric)) return "—";
	const elapsed = formatElapsed(stepElapsedMs(metric, now));
	const tokens = formatTokenPair(metric.usage);
	if (width < 62) return elapsed;
	if (width < 88) return `${metric.turns} turns · ${tokens} · ${elapsed}`;
	return `${modelSummary(metric.models)} · ${metric.turns} turns · ${tokens} · ${elapsed}`;
}

function runtimeLine(telemetry: ProcessTelemetry | undefined): string {
	if (!telemetry) return "Runtime: telemetry unavailable";
	const turns = `${telemetry.turns} turn${telemetry.turns === 1 ? "" : "s"}`;
	const usage = telemetry.usage;
	const cost = usage.cost > 0 ? ` · $${usage.cost.toFixed(3)}` : "";
	return `Runtime: ${modelSummary(telemetry.models)} · ${turns} · ${formatTokenPair(usage)} · R${formatTokens(usage.cacheRead)} W${formatTokens(usage.cacheWrite)}${cost}`;
}

function detailedActivity(state: TaskboardRenderState): string | undefined {
	if (state.activity.activeTools.length > 0) {
		const shown = state.activity.activeTools.slice(0, 2).map((tool) =>
			`${formatTool(tool)} ${formatElapsed(Math.max(0, state.now - tool.startedAt))}`);
		const remaining = state.activity.activeTools.length - shown.length;
		if (remaining > 0) shown.push(`+${remaining} tool${remaining === 1 ? "" : "s"}`);
		return `Active: ${shown.join(" · ")}`;
	}
	if (state.activity.recentOutcome) return `Recent: ${formatOutcome(state.activity.recentOutcome)}`;
	const stage = STAGE_LABELS[state.activity.stage];
	return stage ? `Stage: ${stage}` : undefined;
}

interface PanelItem {
	kind: "step" | "detail" | "runtime";
	order: number;
	priority: number;
	text: string;
	status?: ProcessStep["status"];
}

function hiddenPanelSummary(items: readonly PanelItem[]): string {
	const counts = new Map<string, number>();
	for (const item of items) {
		const category = item.status ?? item.kind;
		counts.set(category, (counts.get(category) ?? 0) + 1);
	}
	const order = ["active", "failed", "pending", "done", "detail", "runtime"];
	const categories = order.flatMap((category) => {
		const count = counts.get(category) ?? 0;
		if (count === 0) return [];
		const label = category === "detail" && count !== 1 ? "details" : category;
		return [`${count} ${label}`];
	});
	return `+${items.length} hidden${categories.length > 0 ? ` (${categories.join(", ")})` : ""}`;
}

function fitFact(line: string, width: number, plain: string): string {
	for (const candidate of [`  ${line}`, `  ${plain}`, plain]) {
		if (visibleWidth(candidate) <= width) return candidate;
	}
	return truncateToWidth(plain, width, "…");
}

function pastPhase(item: ProcessSnapshot): string {
	return `✓ ${phaseLabel(item)} · ${item.title} · ${item.verification ?? item.update ?? ""}`;
}

function styleStepRow(step: ProcessStep, metrics: string, width: number, theme: ProcessTheme): string {
	const symbol = stepSymbol(step);
	const left = step.status === "done"
		? ` ${theme.fg("success", symbol)} ${theme.fg("muted", step.text)}`
		: step.status === "active"
			? ` ${theme.fg("accent", symbol)} ${theme.bold(theme.fg("text", step.text))}`
			: step.status === "failed"
				? ` ${theme.fg("error", symbol)} ${theme.fg("error", step.text)}`
				: ` ${theme.fg("muted", `${symbol} ${step.text}`)}`;
	return alignColumns(left, theme.fg("muted", metrics), Math.max(0, width));
}

function smallPanel(state: TaskboardRenderState, width: number, budget: number, theme: ProcessTheme): string[] {
	const snapshot = state.snapshot!;
	const status = goalStatus(state) || (snapshot.status === "running" ? "" : STATUS_META[snapshot.status].label);
	const progress = stepCount(snapshot);
	const metaParts = [status, phaseLabel(snapshot), progress].filter(Boolean).join(" ");
	const heading = `${theme.fg("muted", "▾ ")}${metaParts ? `${theme.fg("muted", metaParts)} ` : ""}${theme.fg("text", snapshot.title)}`;
	const lines = [heading];
	const facts = detailLine(snapshot);
	if (facts && snapshot.status !== "running") {
		const rawFact = fitFact(facts, width, snapshot.blocker ?? snapshot.update ?? snapshot.verification ?? facts);
		lines.push(snapshot.status === "blocked" || snapshot.status === "interrupted"
			? theme.bold(theme.fg("warning", rawFact))
			: theme.fg("muted", rawFact));
	}
	const items = snapshot.steps.map(step => ({
		priority: step.status === "active" || step.status === "failed" ? 0 : step.status === "pending" ? 2 : 3,
		text: step.status === "done"
			? `${theme.fg("success", stepSymbol(step))} ${theme.fg("muted", step.text)}`
			: step.status === "active"
				? `${theme.fg("accent", stepSymbol(step))} ${theme.bold(theme.fg("text", step.text))}`
				: step.status === "failed"
					? `${theme.fg("error", stepSymbol(step))} ${theme.fg("error", step.text)}`
					: theme.fg("muted", `${stepSymbol(step)} ${step.text}`),
	}));
	const previous = state.history ?? [];
	if (previous.length) items.push({ priority: 1, text: theme.fg("muted", `  ${pastPhase(previous[0]!)}`) });
	const hidden = Math.max(0, previous.length - 1);
	const available = budget - lines.length;
	const count = items.length + hidden > available ? Math.max(0, available - 1) : items.length;
	const selected = new Set([...items].sort((a, b) => a.priority - b.priority).slice(0, count));
	for (const item of items) if (selected.has(item)) lines.push(item.text);
	const more = items.length + hidden - count;
	if (more) lines.push(theme.fg("muted", fitFact(`… 另有 ${more} 项 · /taskboard inspect`, width, "… /taskboard inspect")));
	return fit(lines, width);
}

function detailPanelLines(
	state: TaskboardRenderState,
	width: number,
	theme: ProcessTheme,
	maxPanelLines: number,
): string[] {
	if (width < 1) return [];
	const snapshot = state.snapshot!;
	const meta = STATUS_META[snapshot.status];
	const current = snapshot.status === "completed" ? undefined : currentStep(snapshot);
	const progress = stepProgress(snapshot, current);
	const currentMetric = telemetryForStep(snapshot, state.telemetry, current);
	const totalElapsed = formatElapsed(totalElapsedMs(state.telemetry, state.now));
	const currentElapsed = formatElapsed(stepElapsedMs(currentMetric, state.now));
	const fact = (label: string, text: string, tone: ProcessTone = "text", strong = false) => {
		const raw = fitFact(`${label}: ${text}`, width - 2, text);
		return strong ? theme.bold(theme.fg(tone, raw)) : theme.fg(tone, raw);
	};
	const items: PanelItem[] = [
		{ kind: "detail", order: 10, priority: 6, text: theme.fg("muted", ` Time: total ${totalElapsed}${current ? ` · current ${currentElapsed}` : ""}`) },
		...(current ? [{ kind: "detail" as const, order: 11, priority: 6, text: fact("Current", current.text) }] : []),
		...snapshot.steps.map((step, index) => ({
			kind: "step" as const,
			order: 20 + index,
			priority: step === current || step.status === "active" || step.status === "failed"
				? 2
				: step.status === "pending" ? 4 : 5,
			status: step.status,
			text: styleStepRow(step, taskMetrics(state.telemetry?.steps[index], state.now, width), width - 2, theme),
		})),
		...(snapshot.blocker ? [{ kind: "detail" as const, order: 30, priority: 1, text: fact("Need", snapshot.blocker, "warning", true) }] : []),
		...(snapshot.verification ? [{ kind: "detail" as const, order: 31, priority: 3, text: fact("Verification", snapshot.verification, "muted") }] : []),
		...(snapshot.update ? [{ kind: "detail" as const, order: 32, priority: 3, text: fact("Update", snapshot.update, "muted") }] : []),
		...(snapshot.artifacts.length > 0 ? [{
			kind: "detail" as const,
			order: 33,
			priority: 5,
			text: theme.fg("muted", ` Artifacts: ${snapshot.artifacts.map((artifact) => artifact.label).join(" · ")}`),
		}] : []),
		...(state.history ?? []).slice(0, maxPanelLines).map((item, i) => ({
			kind: "detail" as const, order: 34 + i / 100, priority: i === 0 ? 3 : 5, text: theme.fg("muted", ` ${pastPhase(item)}`),
		})),
		{ kind: "runtime", order: 40, priority: 6, text: theme.fg("muted", ` ${runtimeLine(state.telemetry)}`) },
	];
	const activity = state.activityMode === "off" ? undefined : detailedActivity(state);
	if (activity) items.push({ kind: "runtime", order: 41, priority: 6, text: theme.fg("muted", ` ${activity}`) });

	const boundedLines = Number.isInteger(maxPanelLines)
		? Math.max(8, Math.min(20, Math.trunc(maxPanelLines)))
		: 15;
	const selected: PanelItem[] = [];
	const lineCount = (values: readonly PanelItem[]) => {
		const sections = Number(values.some((item) => item.kind === "step"))
			+ Number(values.some((item) => item.kind === "runtime"));
		return 3 + values.length + sections + Number(values.length < items.length);
	};
	for (const item of [...items].sort((left, right) => left.priority - right.priority || left.order - right.order)) {
		const trial = [...selected, item];
		if (lineCount(trial) <= boundedLines) selected.push(item);
	}
	selected.sort((left, right) => left.order - right.order);
	const hidden = items.filter((item) => !selected.includes(item));

	const lines = [boxBorder("top", width, theme)];
	const statusText = goalStatus(state) || meta.label;
	const headerParts = [
		theme.fg("text", theme.bold("▾ Taskboard")),
		theme.fg(meta.tone, statusText),
		...(phaseLabel(snapshot) ? [theme.fg("muted", phaseLabel(snapshot))] : []),
		theme.fg("muted", progress),
		theme.fg("text", snapshot.title),
	];
	lines.push(boxRow(` ${headerParts.join(theme.fg("dim", " · "))}`, width, theme));
	let taskSection = false;
	let runtimeSection = false;
	for (const item of selected) {
		if (item.kind === "step" && !taskSection) {
			lines.push(boxBorder("section", width, theme, "Tasks"));
			taskSection = true;
		}
		if (item.kind === "runtime" && !runtimeSection) {
			lines.push(boxBorder("section", width, theme, "Runtime"));
			runtimeSection = true;
		}
		lines.push(boxRow(item.text, width, theme));
	}
	if (hidden.length > 0) lines.push(boxRow(theme.fg("muted", ` ${hiddenPanelSummary(hidden)}`), width, theme));
	lines.push(boxBorder("bottom", width, theme));
	return lines;
}

export function formatTaskboardLines(
	state: TaskboardRenderState,
	width: number,
	theme: ProcessTheme,
	rows = Infinity,
): string[] {
	if (state.viewMode === "off") return [];
	if (!state.snapshot) return state.activityMode === "full" ? fit(passiveLines(state, theme), width) : [];
	const budget = Math.min(state.maxPanelLines ?? 15, Math.floor(rows / 2));
	if ((state.viewMode === "full" || state.expanded) && budget >= 4) {
		return width < 48 || budget < 8 ? smallPanel(state, width, budget, theme) : detailPanelLines(state, width, theme, budget);
	}
	return fit(compactLines(state, width, theme), width).slice(0, budget < 3 ? 2 : 3);
}

export class TaskboardWidget implements Component {
	private readonly getState: () => TaskboardRenderState;
	private readonly theme: ProcessTheme;

	private headingRows = 0;
	private moreRow = -1;
	private readonly toggle?: () => void;
	private readonly inspect?: () => void;

	constructor(getState: () => TaskboardRenderState, theme: ProcessTheme, toggle?: () => void, inspect?: () => void) {
		this.getState = getState;
		this.theme = theme;
		this.toggle = toggle;
		this.inspect = inspect;
	}

	// Structural typing keeps the widget loadable in hosts predating the Pi mouse API.
	handleMouse(event: { type: string; button: string; y: number; clickCount?: number; ctrl?: boolean; alt?: boolean; shift?: boolean }) {
		if (event.type !== "click" || event.button !== "left" || event.y < 0 || event.ctrl || event.alt || event.shift
			|| (event.clickCount ?? 1) !== 1) return;
		if (event.y === this.moreRow && this.inspect) this.inspect();
		else if (event.y < this.headingRows && this.toggle) this.toggle();
		else return;
		return { handled: true, render: true };
	}

	render(width: number, rows?: number): string[] {
		const state = this.getState();
		const lines = formatTaskboardLines(state, width, this.theme, rows);
		const budget = Math.floor((rows ?? Infinity) / 2);
		const open = state.expanded || state.viewMode === "full";
		this.headingRows = !state.snapshot || budget < 4 || !lines.length ? 0 : !open ? lines.length : width < 48 || budget < 8 ? 1 : 2;
		this.moreRow = open && lines.at(-1)?.trimStart().startsWith("… ") && lines.at(-1)?.includes("/taskboard inspect") ? lines.length - 1 : -1;
		return lines;
	}

	invalidate(): void {}
}

function inspectionMetrics(metric: ProcessStepTelemetry | undefined, now: number): string {
	if (!metric) return "telemetry unavailable";
	const turns = `${metric.turns} turn${metric.turns === 1 ? "" : "s"}`;
	return [
		formatElapsed(stepElapsedMs(metric, now)),
		turns,
		formatTokenPair(metric.usage),
		`R${formatTokens(metric.usage.cacheRead)} W${formatTokens(metric.usage.cacheWrite)}`,
		`$${metric.usage.cost.toFixed(3)}`,
		modelSummary(metric.models),
	].join(" · ");
}

export function formatTaskboardInspectionLines(
	snapshot: ProcessSnapshot,
	telemetry: ProcessTelemetry | undefined,
	now = Date.now(),
): string[] {
	const meta = STATUS_META[snapshot.status];
	const lines = [`${phaseLabel(snapshot)} ${meta.symbol} ${meta.label} · ${stepProgress(snapshot)} ${snapshot.title}`.trimStart()];
	for (let index = 0; index < snapshot.steps.length; index += 1) {
		const step = snapshot.steps[index]!;
		lines.push(`${stepSymbol(step)} ${step.text} · ${inspectionMetrics(telemetry?.steps[index], now)}`);
	}
	if (snapshot.update) lines.push(`Update: ${snapshot.update}`);
	if (snapshot.blocker) lines.push(`Need: ${snapshot.blocker}`);
	if (snapshot.verification) lines.push(`Verification: ${snapshot.verification}`);
	lines.push(runtimeLine(telemetry));
	if (snapshot.artifacts.length > 0) {
		lines.push(`Artifacts: ${snapshot.artifacts.map((artifact) => artifact.label).join(" · ")}`);
	}
	return lines;
}

export function formatToolResultLines(
	result: ToolResultLike,
	expanded: boolean,
	isError: boolean,
	width = Infinity,
): string[] {
	if (isError) {
		const errorText = result.content.find((content) => content.type === "text")?.text;
		return [sanitizeProcessText(errorText ?? "") || "Taskboard update failed"];
	}
	if (!isProcessSnapshot(result.details)) {
		const text = result.content.find((content) => content.type === "text")?.text;
		return [sanitizeProcessText(text ?? "") || "Taskboard update finished"];
	}

	const snapshot = result.details;
	const done = doneCount(snapshot);
	if (!expanded) {
		if (width < 52) {
			const progress = stepCount(snapshot);
			const summary = snapshot.status === "completed"
				? snapshot.update ?? snapshot.verification ?? snapshot.title
				: snapshot.blocker ?? currentStep(snapshot)?.text ?? snapshot.title;
			const prefix = `${[STATUS_META[snapshot.status].symbol, phaseLabel(snapshot), progress].filter(Boolean).join(" ")} · `;
			return [`${prefix}${truncateToWidth(summary, Math.max(0, Math.min(24, width - visibleWidth(prefix))), "…")}`];
		}
		if (snapshot.status === "completed") {
			const summary = snapshot.update ?? snapshot.verification ?? snapshot.title;
			const artifacts = snapshot.artifacts.length > 0
				? ` · ${snapshot.artifacts.length} artifact${snapshot.artifacts.length === 1 ? "" : "s"}`
				: "";
			const label = snapshot.phase ? `${phaseLabel(snapshot)}完成` : "Taskboard done";
			return [`${label} ${done}/${snapshot.steps.length} · ${summary}${artifacts}`];
		}
		return [`Taskboard · ${stepProgress(snapshot)} · ${currentStep(snapshot)?.text ?? snapshot.title}`];
	}

	const meta = STATUS_META[snapshot.status];
	const rawTelemetry = (result.details as { telemetry?: unknown }).telemetry;
	const telemetry = isProcessTelemetry(rawTelemetry, snapshot) ? rawTelemetry : undefined;
	const lines = [`${phaseLabel(snapshot)} ${meta.symbol} ${meta.label} · ${stepProgress(snapshot)} ${snapshot.title}`.trimStart()];
	for (let index = 0; index < snapshot.steps.length; index += 1) {
		const step = snapshot.steps[index]!;
		const metric = telemetry?.steps[index];
		const elapsed = hasObservedTelemetry(metric)
			? ` · ${formatElapsed(stepElapsedMs(metric, snapshot.updatedAt))}`
			: "";
		lines.push(`${stepSymbol(step)} ${step.text}${elapsed}`);
	}
	if (snapshot.update) lines.push(`Update: ${snapshot.update}`);
	if (snapshot.blocker) lines.push(`Need: ${snapshot.blocker}`);
	if (snapshot.verification) lines.push(`Verification: ${snapshot.verification}`);
	if (telemetry) lines.push(runtimeLine(telemetry));
	if (snapshot.artifacts.length > 0) {
		lines.push(`Artifacts: ${snapshot.artifacts.map((artifact) => artifact.label).join(" · ")}`);
	}
	return lines;
}

export function renderToolResult(
	result: ToolResultLike,
	expanded: boolean,
	isError: boolean,
	theme: ProcessTheme,
): Component {
	if (!expanded && !isError) {
		return {
			render: (width) => fit(formatToolResultLines(result, false, false, width), width)
				.map((line) => theme.fg("muted", line)),
			invalidate() {},
		};
	}
	const lines = formatToolResultLines(result, expanded, isError);
	return new Text(theme.fg(isError ? "error" : "muted", lines.join("\n")), 0, 0);
}

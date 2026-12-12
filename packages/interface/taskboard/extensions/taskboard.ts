import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";

import { branchGoal, phaseHistory, restorePhase } from "../lib/goal.ts";
import { ActivityTracker } from "../lib/activity.ts";
import { loadTaskboardConfig, loadTaskboardDefault, updateTaskboardConfig } from "../lib/config.ts";
import { TaskboardWidget, formatTaskboardInspectionLines, goalStatus, renderToolResult } from "../lib/render.ts";
import { selectMenu } from "../lib/select-menu.ts";
import {
	buildContextReminder,
	createPersistedState,
	createTombstone,
	interruptSnapshot,
	isPersistedTaskboardState,
	isProcessSnapshot,
	isProcessUpdateErrorMessage,
	normalizeProcessUpdate,
	recordAssistantUsage,
	restoreProcessState,
	sanitizeProcessText,
	semanticProcessEqual,
	settleSnapshot,
	syncProcessTelemetry,
} from "../lib/state.ts";
import {
	TASKBOARD_CONTEXT_TYPE,
	TASKBOARD_ENTRY_TYPE,
	TASKBOARD_STATUS_KEY,
	TASKBOARD_WIDGET_KEY,
	ProcessUpdateParams,
	type BranchGoal,
	type PersistedTaskboardState,
	type TaskboardActivityMode,
	type TaskboardRenderState,
	type ProcessSnapshot,
	type ProcessTelemetry,
	type TaskboardViewMode,
	type RuntimeControlState,
} from "../lib/types.ts";

const PROCESS_UPDATE_SCHEMA_ERROR_PREFIX = "Validation failed for tool \"process_update\":";

const PROMPT_GUIDELINES = [
	"Use process_update for work with at least three meaningful user-visible steps; skip it for simple answers or one-step work.",
	"Call process_update only when the task starts, a step changes, work blocks, or the task completes; never use it to narrate private reasoning.",
	"For an active thread goal, process_update tracks one phase. When work continues after a completed phase, publish the next plan. Only the goal tracker can complete the overall goal.",
	"In process_update, report the current truthful snapshot; batch completion is accepted atomically.",
	"For process_update, use terminal columns (typically CJK = 2, ASCII = 1). Default/expanded limits: title 16/32, steps[].text 20/40, update 24/60, verification 24/60, blocker 24/72.",
	"In process_update, use the shortest clear wording. Exceed the default only to preserve a key subject, action, outcome, or qualifier. Never omit failures, blockers, or unverified results to fit.",
	"Keep process_update to at most five outcome-oriented steps and mark completed only after requested verification is actually run.",
	"In process_update, use status waiting when paused for a subagent or external process; use blocked when user input is required.",
	"When the presentation file ledger is active, do not repeat ordinary file artifacts in process_update; keep tests, screenshots, URLs, commits, and reports when useful.",
];

function cloneSnapshot(snapshot: ProcessSnapshot): ProcessSnapshot {
	return createPersistedState(snapshot, "compact").snapshot!;
}

function snapshotFingerprint(snapshot: ProcessSnapshot): string {
	const { version, phase, title, status, waitingForContinuation, update, blocker, verification, artifacts, startedAt, updatedAt } = snapshot;
	// Legacy receipts predate the stable IDs assigned when the HUD restores a plan.
	const steps = snapshot.steps.map(({ text, status }) => ({ text, status }));
	return JSON.stringify({ version, phase, title, status, waitingForContinuation, steps, update, blocker, verification, artifacts, startedAt, updatedAt });
}

function taskboardSummary(state: PersistedTaskboardState): string {
	const snapshot = state.snapshot;
	if (!snapshot) return `Taskboard: ${state.viewMode} · no active task`;
	const done = snapshot.steps.filter((step) => step.status === "done").length;
	let current = snapshot.steps.findIndex((step) => step.status === "active");
	if (current < 0) current = snapshot.steps.findIndex((step) => step.status === "failed");
	if (current < 0) current = snapshot.steps.findIndex((step) => step.status === "pending");
	const progress = snapshot.status === "completed" || current < 0
		? `${done}/${snapshot.steps.length}`
		: `Step ${current + 1}/${snapshot.steps.length}`;
	return `Taskboard: ${state.viewMode} · ${snapshot.status} · ${progress} · ${snapshot.title}`;
}

function taskboardInspection(state: PersistedTaskboardState): string {
	if (!state.snapshot) return taskboardSummary(state);
	return formatTaskboardInspectionLines(state.snapshot, state.telemetry).join("\n");
}

const COMMIT_HASH = /^[0-9a-f]{7,64}$/i;

interface GitFinalizeReceipt {
	kind: "git_finalize";
	version: 1;
	status: "committed" | "pushed" | "partial";
	commit: string;
	requestedPush: boolean;
	operationSatisfied: boolean;
	pushError?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGitFinalizeReceipt(value: unknown): value is GitFinalizeReceipt {
	if (!isRecord(value)
		|| value.kind !== "git_finalize"
		|| value.version !== 1
		|| (value.status !== "committed" && value.status !== "pushed" && value.status !== "partial")
		|| typeof value.commit !== "string"
		|| !COMMIT_HASH.test(value.commit)
		|| typeof value.requestedPush !== "boolean"
		|| typeof value.operationSatisfied !== "boolean") return false;
	if (!value.requestedPush && value.status !== "committed") return false;
	if (value.requestedPush && value.status === "committed") return false;
	if (value.status === "partial") return value.operationSatisfied === false;
	return value.operationSatisfied === true;
}

function gitFinalizeEligible(snapshot: ProcessSnapshot | undefined): snapshot is ProcessSnapshot {
	if (!snapshot || snapshot.status !== "running") return false;
	const active = snapshot.steps.findIndex((step) => step.status === "active");
	return active === snapshot.steps.length - 1 && snapshot.steps.slice(0, -1).every((step) => step.status === "done");
}

function gitArtifact(snapshot: ProcessSnapshot, commit: string) {
	const short = commit.slice(0, 12);
	const existing = snapshot.artifacts.filter((artifact) => artifact.kind !== "commit");
	return [...existing, { kind: "commit" as const, label: `Committed ${short}`, ref: commit }].slice(-5);
}

function completeFromGit(snapshot: ProcessSnapshot, receipt: GitFinalizeReceipt, now: number): ProcessSnapshot {
	const short = receipt.commit.slice(0, 12);
	return {
		...snapshot,
		status: "completed",
		steps: snapshot.steps.map((step) => ({ ...step, status: "done" as const })),
		update: `Committed ${short}`,
		artifacts: gitArtifact(snapshot, receipt.commit),
		updatedAt: now,
	};
}

function partialFromGit(snapshot: ProcessSnapshot, receipt: GitFinalizeReceipt, now: number): ProcessSnapshot {
	const short = receipt.commit.slice(0, 12);
	const pushError = receipt.pushError ? sanitizeProcessText(receipt.pushError).slice(0, 160) : "";
	const active = snapshot.steps.findIndex((step) => step.status === "active");
	return {
		...snapshot,
		status: "waiting",
		steps: snapshot.steps.map((step, index) => index === active ? { ...step, status: "failed" as const } : { ...step }),
		update: `推送失败，已提交 ${short}${pushError ? `，${pushError}` : ""}`.slice(0, 180).trimEnd(),
		artifacts: gitArtifact(snapshot, receipt.commit),
		updatedAt: now,
	};
}

export default function taskboard(pi: ExtensionAPI) {
	const initialConfig = loadTaskboardConfig(getAgentDir());
	let state: PersistedTaskboardState = createPersistedState(undefined, "compact");
	let activityMode: TaskboardActivityMode = initialConfig.activityMode;
	let maxPanelLines = initialConfig.maxPanelLines;
	let goal: BranchGoal | undefined;
	let history: ProcessSnapshot[] = [];
	let restoredLegacyReceipt: string | undefined;
	const rejected = new Map<string, { reason: string; count: number; first: string }>();
	let lastRejected: { reason: string; count: number; first: string } | undefined;
	let phaseReminder = "";
	let control: RuntimeControlState = { requestStarted: false };
	const activity = new ActivityTracker();
	let widgetMounted = false;
	let requestWidgetRender: (() => void) | undefined;
	let durationTickTimer: ReturnType<typeof setInterval> | undefined;
	let panelExpanded: boolean | undefined;
	let pendingTelemetry: ProcessTelemetry | undefined;
	let telemetryDirty = false;
	let uiFailureNotified = false;
	let corruptStateNotified = false;
	const expanded = () => panelExpanded ?? state.viewMode === "full";
	const inspection = () => [goalStatus(renderState()), taskboardInspection(state),
		...history.map(item => formatTaskboardInspectionLines(item, undefined).join("\n"))].filter(Boolean).join("\n\n");

	const renderState = (): TaskboardRenderState => ({
		viewMode: state.viewMode === "off" ? "off" : "compact",
		goal: state.snapshot?.phase ? goal : undefined,
		history,
		activityMode,
		maxPanelLines,
		...(state.snapshot ? { snapshot: state.snapshot } : {}),
		...(state.telemetry ? { telemetry: state.telemetry } : {}),
		activity: activity.getSnapshot(),
		expanded: expanded(),
		now: Date.now(),
	});

	const shouldShowWidget = (): boolean => {
		if (state.viewMode === "off") return false;
		if (state.snapshot) {
			return state.snapshot.status !== "completed"
				|| (state.snapshot.phase !== undefined && goal?.status !== "complete")
				|| control.requestStarted
				|| activity.getSnapshot().stage !== "settled";
		}
		return activityMode === "full" && activity.getSnapshot().stage !== "settled";
	};

	const notifyUiFailure = (ctx: ExtensionContext, error: unknown) => {
		if (uiFailureNotified) return;
		uiFailureNotified = true;
		const message = error instanceof Error ? error.message : String(error);
		try {
			ctx.ui.notify(`Taskboard UI unavailable: ${message}`, "warning");
		} catch {}
	};

	const stopDurationTick = () => {
		if (!durationTickTimer) return;
		clearInterval(durationTickTimer);
		durationTickTimer = undefined;
	};

	const reloadFileConfig = () => {
		const config = loadTaskboardConfig(getAgentDir());
		activityMode = config.activityMode;
		maxPanelLines = config.maxPanelLines;
	};

	const syncDurationTick = () => {
		const running = widgetMounted
			&& state.viewMode !== "off"
			&& state.snapshot?.status === "running"
			&& state.telemetry?.steps.some((step) => step.activeSince !== undefined);
		if (!running) {
			stopDurationTick();
			return;
		}
		if (durationTickTimer) return;
		const timer = setInterval(() => {
			if (durationTickTimer === timer) requestWidgetRender?.();
		}, 1_000);
		durationTickTimer = timer;
		durationTickTimer.unref();
	};

	const syncFooterStatus = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		const status = state.snapshot?.status;
		const value = status === "waiting" || status === "blocked" ? status : undefined;
		try {
			ctx.ui.setStatus(TASKBOARD_STATUS_KEY, value);
		} catch (error) {
			notifyUiFailure(ctx, error);
		}
	};

	const refreshWidget = (ctx: ExtensionContext) => {
		syncFooterStatus(ctx);
		if (ctx.mode !== "tui") {
			stopDurationTick();
			return;
		}
		try {
			if (!shouldShowWidget()) {
				if (widgetMounted) ctx.ui.setWidget(TASKBOARD_WIDGET_KEY, undefined);
				widgetMounted = false;
				requestWidgetRender = undefined;
				stopDurationTick();
				return;
			}
			if (!widgetMounted) {
				ctx.ui.setWidget(TASKBOARD_WIDGET_KEY, (tui, theme) => {
					const render = () => tui.requestRender();
					requestWidgetRender = render;
					const widget = new TaskboardWidget(renderState, theme, () => {
						panelExpanded = !expanded();
						render();
					}, () => ctx.ui.notify(inspection(), "info"));
					let lastLeaf: string | null | undefined;
					return {
						handleMouse: widget.handleMouse.bind(widget),
						render: (width: number) => {
							// Idle slash commands can append goal records without an extension message_end.
							if (state.snapshot?.phase && ctx.isIdle() && lastLeaf !== ctx.sessionManager.getLeafId()) {
								lastLeaf = ctx.sessionManager.getLeafId();
								const next = branchGoal(ctx.sessionManager.getBranch());
								if (next?.id !== goal?.id || next?.status !== goal?.status) {
									const owner = control;
									goal = next;
									// Never mutate the session or unmount a widget during paint.
									queueMicrotask(() => {
										if (owner === control && render === requestWidgetRender) { syncGoal(ctx); refreshWidget(ctx); }
									});
								}
								if (goal?.id !== state.snapshot.phase.goalId) return [];
							}
							return widget.render(width, tui.terminal?.rows);
						},
						invalidate: () => widget.invalidate(),
						dispose: () => {
							if (requestWidgetRender === render) requestWidgetRender = undefined;
						},
					};
				});
				widgetMounted = true;
			} else {
				requestWidgetRender?.();
			}
			syncDurationTick();
		} catch (error) {
			stopDurationTick();
			notifyUiFailure(ctx, error);
		}
	};

	const appendState = (next: PersistedTaskboardState) => {
		pi.appendEntry<PersistedTaskboardState>(TASKBOARD_ENTRY_TYPE, next);
		state = next;
		if (!next.snapshot) {
			history = [];
			phaseReminder = "";
		}
		telemetryDirty = false;
	};

	const isCurrentWidgetSnapshot = (details: unknown): boolean => {
		const current = state.snapshot;
		if (!widgetMounted || !current || !isProcessSnapshot(details)) return false;
		const key = snapshotFingerprint(details);
		if (key === snapshotFingerprint(current)) return true;
		return !details.phase && current.phase?.index === 1 && current.phase.goalId === goal?.id
			&& key === restoredLegacyReceipt
			&& details.steps.every((step, index) => !step.id || step.id === current.steps[index]?.id)
			&& key === snapshotFingerprint({ ...current, phase: undefined });
	};

	const appendSystemState = (next: PersistedTaskboardState, ctx: ExtensionContext): boolean => {
		try {
			appendState(next);
			return true;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Taskboard state could not be saved: ${message}`, "error");
			return false;
		}
	};

	const syncGoal = (ctx: ExtensionContext) => {
		const next = branchGoal(ctx.sessionManager.getBranch());
		const snapshot = state.snapshot;
		if (snapshot && (snapshot.phase ? snapshot.phase.goalId !== next?.id : next?.status === "active" && goal?.id !== next.id)) {
			const empty = createTombstone(state.viewMode);
			if (!appendSystemState(empty, ctx)) state = empty;
			control.pendingContextReminder = undefined;
			pendingTelemetry = undefined;
			if (!next && ctx.hasUI) ctx.ui.notify("目标已清除", "info");
		} else if (snapshot?.phase && next?.status !== "active" && snapshot.status === "running") {
			const now = Date.now();
			const paused = settleSnapshot(snapshot, now);
			const frozen = createPersistedState(paused, state.viewMode, syncProcessTelemetry(snapshot, state.telemetry, paused, now));
			if (!appendSystemState(frozen, ctx)) state = frozen;
		}
		goal = next;
		if (goal?.status !== "active") phaseReminder = "";
	};

	const remind = () => {
		const snapshot = state.snapshot;
		if (!snapshot) return;
		if (snapshot.status !== "completed") control.pendingContextReminder = cloneSnapshot(snapshot);
		else if (snapshot.phase && goal?.status === "active") {
			phaseReminder = `Phase ${snapshot.phase.index} completed. Goal still active. Publish a new process_update plan when starting the next phase.`;
		}
	};

	const restore = (ctx: ExtensionContext) => {
		const agentDir = getAgentDir();
		reloadFileConfig();
		const entries = ctx.sessionManager.getBranch();
		const restored = restoreProcessState(entries, loadTaskboardDefault(agentDir));
		state = restored.state;
		phaseReminder = "";
		rejected.clear();
		lastRejected = undefined;
		goal = branchGoal(entries);
		const legacy = state.snapshot && !state.snapshot.phase;
		if (state.snapshot) restorePhase(entries, state.snapshot, goal);
		if (legacy && state.snapshot?.phase) restored.migrated = true;
		// The migration appends a tagged board, but the old tool result stays untagged.
		// Check its original branch owner on every restore, never during rendering.
		restoredLegacyReceipt = undefined;
		if (state.snapshot?.phase?.index === 1) {
			const key = snapshotFingerprint({ ...state.snapshot, phase: undefined });
			for (let i = entries.length - 1; i >= 0; i--) {
				const entry = entries[i]!;
				if (entry.type !== "custom" || entry.customType !== TASKBOARD_ENTRY_TYPE) continue;
				if (!isPersistedTaskboardState(entry.data) || !entry.data.snapshot) break;
				const prior = entry.data.snapshot;
				if (prior.updatedAt !== state.snapshot.updatedAt || prior.startedAt !== state.snapshot.startedAt) break;
				if (prior.phase) continue;
				const owner = branchGoal(entries.slice(0, i));
				if (owner?.status === "active" && owner.id === state.snapshot.phase.goalId && snapshotFingerprint(prior) === key) {
					restoredLegacyReceipt = key;
				}
				break;
			}
		}
		history = phaseHistory(entries, state.snapshot?.phase);
		syncGoal(ctx);
		control = { requestStarted: false };
		activity.reset();
		pendingTelemetry = undefined;
		telemetryDirty = false;
		panelExpanded = undefined;
		uiFailureNotified = false;
		if (!restored.corrupted && restored.migrated && state.snapshot?.status !== "running") {
			appendSystemState(state, ctx);
		}
		if (!restored.corrupted && state.snapshot?.status === "running") {
			const running = state.snapshot;
			const waiting = settleSnapshot(running);
			const paused = createPersistedState(
				waiting,
				state.viewMode,
				syncProcessTelemetry(running, state.telemetry, waiting, running.updatedAt),
			);
			if (!appendSystemState(paused, ctx)) state = paused;
		}
		if (restored.corrupted) {
			try {
				pi.appendEntry<PersistedTaskboardState>(TASKBOARD_ENTRY_TYPE, state);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`Cleared Taskboard state could not be saved: ${message}`, "error");
			}
			if (!corruptStateNotified) {
				corruptStateNotified = true;
				ctx.ui.notify("Taskboard state was invalid and has been cleared", "warning");
			}
		}
		refreshWidget(ctx);
	};

	const isProcessUpdateValidationFailure = (
		result: { content: Array<{ type: string; text?: string }> },
	): boolean => result.content.some((item) => item.type === "text" && (
		isProcessUpdateErrorMessage(item.text)
		|| item.text?.startsWith(PROCESS_UPDATE_SCHEMA_ERROR_PREFIX)
	));

	pi.registerTool({
		name: "process_update",
		label: "Taskboard update",
		description: "Publish a concise structured Taskboard snapshot of user-visible progress for the current task.",
		promptSnippet: "Publish concise user-visible task progress for non-trivial work",
		promptGuidelines: PROMPT_GUIDELINES,
		parameters: ProcessUpdateParams,
		executionMode: "sequential",
		renderShell: "self",

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			syncGoal(ctx);
			const now = Date.now();
			const active = goal?.status === "active" ? goal : undefined;
			const prior = state.snapshot;
			const advance = !!active && prior?.phase?.goalId === active.id && prior.status === "completed";
			const separate = active && !prior?.phase && prior?.status === "completed";
			const previous = advance || separate ? undefined : prior;
			const snapshot = normalizeProcessUpdate(params, previous, now);
			if (active) snapshot.phase = { goalId: active.id, index: (prior?.phase?.index ?? 1) + Number(advance) };
			else if (prior?.phase) snapshot.phase = prior.phase;
			if (!separate && semanticProcessEqual(state.snapshot, snapshot)) {
				return {
					content: [{ type: "text", text: "Taskboard unchanged" }],
					details: {
						...state.snapshot!,
						...(state.telemetry ? { telemetry: state.telemetry } : {}),
					},
				};
			}
			const telemetry = syncProcessTelemetry(
				previous,
				previous ? state.telemetry : pendingTelemetry,
				snapshot,
				now,
			);
			const next = createPersistedState(snapshot, state.viewMode, telemetry);
			appendState(next);
			if (advance && prior) history.unshift(prior);
			phaseReminder = "";
			control.pendingContextReminder = undefined;
			pendingTelemetry = undefined;
			control.requestStarted = true;
			refreshWidget(ctx);
			const done = snapshot.steps.filter((step) => step.status === "done").length;
			return {
				content: [{ type: "text", text: `Taskboard state updated: ${done}/${snapshot.steps.length} ${snapshot.status}${active && snapshot.status === "completed" ? " (phase only, goal still active)" : ""}` }],
				details: { ...snapshot, telemetry },
			};
		},

		renderCall() {
			return new Container();
		},

		renderResult(result, { expanded }, theme, context) {
			if (!expanded && context.isError && isProcessUpdateValidationFailure(result)) {
				const text = result.content.find(item => item.type === "text")?.text ?? "";
				const reason = text.replace(PROCESS_UPDATE_SCHEMA_ERROR_PREFIX, "").replace(/^Taskboard validation:/, "").trim().split("\n")[0];
				return {
					render(width: number) {
						const group = rejected.get(context.toolCallId);
						if (group && group.first !== context.toolCallId) return [];
						const repeats = group && group.count > 1 ? ` ×${group.count}` : "";
						return renderToolResult({ content: [{ type: "text", text: `! 更新被拒${repeats} · ${reason}` }] }, false, true, theme).render(width);
					},
					invalidate() {},
				};
			}
			const rendered = renderToolResult(result, expanded, context.isError, theme);
			if (expanded || context.isError) return rendered;
			return {
				render: (width: number) => isCurrentWidgetSnapshot(result.details) ? [] : rendered.render(width),
				invalidate: () => rendered.invalidate(),
			};
		},
	});

	const saveViewMode = (mode: TaskboardViewMode, ctx: ExtensionContext) => {
		const next = state.snapshot
			? createPersistedState(state.snapshot, mode, state.telemetry)
			: state.cleared
				? createTombstone(mode)
				: createPersistedState(undefined, mode);
		try {
			appendState(next);
			panelExpanded = undefined;
			refreshWidget(ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Taskboard mode could not be saved: ${message}`, "error");
		}
	};

	const clearTaskboard = (ctx: ExtensionContext) => {
		try {
			appendState(createTombstone(state.viewMode));
			control.pendingContextReminder = undefined;
			pendingTelemetry = undefined;
			activity.reset();
			refreshWidget(ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			ctx.ui.notify(`Taskboard state could not be cleared: ${message}`, "error");
		}
	};

	const confirmClearTaskboard = async (ctx: ExtensionContext) => {
		if (!state.snapshot) {
			ctx.ui.notify("No current task to clear", "warning");
			return;
		}
		if (!ctx.hasUI || ctx.mode !== "tui") {
			ctx.ui.notify("/taskboard clear requires TUI confirmation", "warning");
			return;
		}
		const done = state.snapshot.steps.filter((step) => step.status === "done").length;
		const usage = state.telemetry?.usage;
		const tokens = usage ? usage.input + usage.output + usage.cacheRead + usage.cacheWrite : 0;
		const confirmed = await ctx.ui.confirm(
			"Clear current Taskboard task",
			`Clear "${state.snapshot.title}" (${done}/${state.snapshot.steps.length}, ${state.telemetry?.turns ?? 0} turns, ${tokens} tokens)? This removes its saved progress and telemetry.`,
		);
		if (confirmed) clearTaskboard(ctx);
	};

	const setGlobalDefaultViewMode = (ctx: ExtensionContext, mode: TaskboardViewMode) => {
		const result = updateTaskboardConfig(getAgentDir(), mode);
		if (!result.ok) {
			ctx.ui.notify(`Failed to update terrific.json: ${result.error}`, "error");
			return;
		}
		ctx.ui.notify(`Taskboard default for new sessions: ${mode}`, "info");
	};

	const runTaskboardManager = async (ctx: ExtensionContext) => {
		while (true) {
			const expanded = panelExpanded;
			const defaultMode = loadTaskboardDefault(getAgentDir());
			const choice = await selectMenu(ctx, taskboardSummary(state), [
				`View mode: ${state.viewMode}`,
				`Default for new sessions: ${defaultMode}`,
				...(state.viewMode === "compact" ? [`${expanded ? "Collapse" : "Expand"} live panel`] : []),
				...(state.snapshot ? ["Clear current task"] : []),
				"Done",
			]);
			if (!choice || choice === "Done") return;
			if (choice.startsWith("View mode:")) {
				const mode = await selectMenu(ctx, "Taskboard view mode", ["compact", "full", "off"], { cancelAction: "back" });
				if (mode === "compact" || mode === "full" || mode === "off") saveViewMode(mode, ctx);
				continue;
			}
			if (choice.startsWith("Default for new sessions:")) {
				const mode = await selectMenu(ctx, "Default Taskboard mode", ["compact", "full", "off"], { cancelAction: "back" });
				if (mode === "compact" || mode === "full" || mode === "off") setGlobalDefaultViewMode(ctx, mode);
				continue;
			}
			if (choice.endsWith("live panel")) {
				panelExpanded = !expanded;
				refreshWidget(ctx);
				continue;
			}
			if (choice === "Clear current task") await confirmClearTaskboard(ctx);
		}
	};

	const taskboardCommand = {
		description: "Manage Taskboard or use compact | full | off | inspect | clear | default <mode>",
		getArgumentCompletions(prefix: string) {
			const query = prefix.trimStart().toLowerCase();
			const options = query.startsWith("default")
				? ["default compact", "default full", "default off"]
				: ["compact", "full", "off", "inspect", "clear", "default"];
			return options
				.filter((value) => value.startsWith(query))
				.map((value) => ({ value, label: value }));
		},
		handler: async (args: string, ctx: ExtensionContext) => {
			reloadFileConfig();
			if (state.snapshot?.phase) { syncGoal(ctx); refreshWidget(ctx); }
			const parts = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
			const action = parts[0];
			const usage = "Usage: /taskboard [compact|full|off|inspect|clear|default <compact|full|off>]";
			if (!action) {
				if (ctx.mode === "tui") await runTaskboardManager(ctx);
				else ctx.ui.notify(`${taskboardSummary(state)} · global default ${loadTaskboardDefault(getAgentDir())}`, "info");
				return;
			}
			if (action === "default") {
				if (parts.length !== 2) {
					ctx.ui.notify(`Global default: ${loadTaskboardDefault(getAgentDir())}. Usage: /taskboard default <compact|full|off>`, "warning");
					return;
				}
				const mode = parts[1];
				if (mode === "compact" || mode === "full" || mode === "off") setGlobalDefaultViewMode(ctx, mode);
				else ctx.ui.notify(`Global default: ${loadTaskboardDefault(getAgentDir())}. Usage: /taskboard default <compact|full|off>`, "warning");
				return;
			}
			if (parts.length !== 1) {
				ctx.ui.notify(usage, "warning");
				return;
			}
			if (action === "inspect") {
				if (ctx.mode === "print") console.log(inspection());
				else ctx.ui.notify(inspection(), "info");
				return;
			}
			if (action === "clear") {
				await confirmClearTaskboard(ctx);
				return;
			}
			if (action === "compact" || action === "full" || action === "off") {
				saveViewMode(action, ctx);
				return;
			}
			ctx.ui.notify(usage, "warning");
		},
	};
	pi.registerCommand("taskboard", taskboardCommand);

	pi.on("session_start", async (event, ctx) => {
		restore(ctx);
		if (event.reason === "reload" && state.snapshot?.phase) {
			// pi-goal may load after this extension and pause without emitting an event.
			const owner = control;
			setImmediate(() => {
				if (control === owner) { syncGoal(ctx); refreshWidget(ctx); }
			});
		}
	});

	pi.on("session_tree", async (_event, ctx) => restore(ctx));

	pi.on("before_agent_start", async (_event, ctx) => {
		reloadFileConfig();
		lastRejected = undefined;
		control.requestStarted = true;
		control.pendingStopReason = undefined;
		pendingTelemetry = undefined;
		syncGoal(ctx);
		remind();
		if (state.snapshot && !(goal?.status === "active" && state.snapshot.phase?.goalId === goal.id)) {
			appendSystemState(createTombstone(state.viewMode), ctx);
		}
		activity.beginRequest();
		refreshWidget(ctx);
	});

	pi.on("context", async (event) => {
		const snapshot = control.pendingContextReminder;
		if (!snapshot && !phaseReminder) return;
		const content = snapshot ? buildContextReminder(snapshot) : phaseReminder;
		phaseReminder = "";
		control.pendingContextReminder = undefined;
		return {
			messages: [
				...event.messages,
				{
					role: "custom" as const,
					customType: TASKBOARD_CONTEXT_TYPE,
					content,
					display: false,
					timestamp: Date.now(),
				},
			],
		};
	});

	pi.on("session_compact", async () => remind());

	pi.on("agent_start", async () => {
		control.pendingStopReason = undefined;
	});

	pi.on("message_update", async (event, ctx) => {
		activity.handleAssistantEvent(event.assistantMessageEvent.type);
		refreshWidget(ctx);
	});

	pi.on("message_end", async (event, ctx) => {
		if (event.message.role === "custom" && event.message.customType === "pi-goal-event") {
			syncGoal(ctx);
			if (goal?.status === "active") remind();
			refreshWidget(ctx);
			return;
		}
		if (event.message.role !== "assistant") return;
		if (!state.snapshot || (state.snapshot.phase && state.snapshot.status === "completed")) {
			if (control.requestStarted) {
				pendingTelemetry = recordAssistantUsage(pendingTelemetry, undefined, event.message);
			}
			return;
		}
		const telemetry = state.telemetry
			?? syncProcessTelemetry(undefined, undefined, state.snapshot);
		state = createPersistedState(
			state.snapshot,
			state.viewMode,
			recordAssistantUsage(telemetry, state.snapshot, event.message),
		);
		telemetryDirty = true;
		refreshWidget(ctx);
	});

	pi.on("tool_call", async (event) => {
		if (event.toolName !== "git_finalize" || !state.snapshot || state.snapshot.status !== "running") return;
		if (!gitFinalizeEligible(state.snapshot)) {
			return { block: true, reason: "git_finalize can complete Taskboard only when its final active step is ready to commit" };
		}
	});

	pi.on("tool_result", async (event, ctx) => {
		if (event.toolName !== "git_finalize" || event.isError || !isGitFinalizeReceipt(event.details)) return;
		const snapshot = state.snapshot;
		if (!gitFinalizeEligible(snapshot)) return;
		const now = Date.now();
		const nextSnapshot = event.details.status === "partial"
			? partialFromGit(snapshot, event.details, now)
			: completeFromGit(snapshot, event.details, now);
		const next = createPersistedState(
			nextSnapshot,
			state.viewMode,
			syncProcessTelemetry(snapshot, state.telemetry, nextSnapshot, now),
		);
		if (!appendSystemState(next, ctx)) state = next;
		refreshWidget(ctx);
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		activity.startTool(event.toolCallId, event.toolName, event.args, ctx.cwd);
		refreshWidget(ctx);
	});

	pi.on("tool_execution_update", async (event, ctx) => {
		if (activity.updateTool(event.toolCallId, event.toolName, event.partialResult)) {
			refreshWidget(ctx);
		}
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		if (event.toolName === "process_update") {
			const reason = event.isError && event.result?.content?.find((item: { type: string }) => item.type === "text")?.text;
			if (typeof reason === "string" && (isProcessUpdateErrorMessage(reason) || reason.startsWith(PROCESS_UPDATE_SCHEMA_ERROR_PREFIX))) {
				if (lastRejected?.reason !== reason) lastRejected = { reason, count: 0, first: event.toolCallId };
				lastRejected.count++;
				rejected.set(event.toolCallId, lastRejected);
			} else lastRejected = undefined;
		}
		activity.endTool(event.toolCallId, event.toolName, event.isError);
		refreshWidget(ctx);
	});

	pi.on("turn_end", async (event) => {
		if (event.message.role !== "assistant") return;
		if (event.message.stopReason === "aborted" || event.message.stopReason === "error") {
			control.pendingStopReason = event.message.stopReason;
		} else {
			control.pendingStopReason = undefined;
		}
	});

	pi.on("agent_settled", async (_event, ctx) => {
		const snapshot = state.snapshot;
		const now = Date.now();
		if (snapshot && control.pendingStopReason && snapshot.status !== "completed") {
			const interrupted = interruptSnapshot(snapshot, control.pendingStopReason, now);
			appendSystemState(
				createPersistedState(
					interrupted,
					state.viewMode,
					syncProcessTelemetry(snapshot, state.telemetry, interrupted, now),
				),
				ctx,
			);
		} else if (snapshot?.status === "running") {
			const settled = settleSnapshot(snapshot, now);
			appendSystemState(
				createPersistedState(
					settled,
					state.viewMode,
					syncProcessTelemetry(snapshot, state.telemetry, settled, now),
				),
				ctx,
			);
		} else if (snapshot && telemetryDirty) {
			appendSystemState(createPersistedState(snapshot, state.viewMode, state.telemetry), ctx);
		}
		control.pendingStopReason = undefined;
		control.requestStarted = false;
		pendingTelemetry = undefined;
		const finalStatus = state.snapshot?.status;
		activity.settle(finalStatus === "waiting" || finalStatus === "blocked" || finalStatus === "interrupted");
		refreshWidget(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (state.snapshot?.status === "running") {
			const running = state.snapshot;
			const now = Date.now();
			const waiting = settleSnapshot(running, now);
			const paused = createPersistedState(
				waiting,
				state.viewMode,
				syncProcessTelemetry(running, state.telemetry, waiting, now),
			);
			if (!appendSystemState(paused, ctx)) state = paused;
		}
		if (ctx.hasUI) {
			try {
				ctx.ui.setStatus(TASKBOARD_STATUS_KEY, undefined);
				if (ctx.mode === "tui" && widgetMounted) ctx.ui.setWidget(TASKBOARD_WIDGET_KEY, undefined);
			} catch {}
		}
		widgetMounted = false;
		requestWidgetRender = undefined;
		panelExpanded = undefined;
		stopDurationTick();
		activity.reset();
		pendingTelemetry = undefined;
		telemetryDirty = false;
		control = { requestStarted: false };
	});
}

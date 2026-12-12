import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { isPersistedTaskboardState, sanitizeProcessText } from "./state.ts";
import { TASKBOARD_ENTRY_TYPE, type BranchGoal, type ProcessSnapshot } from "./types.ts";

// pi-goal persists a record before notifying the UI. In particular, reload can pause without a message.
export function branchGoal(entries: readonly SessionEntry[]): BranchGoal | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i]!;
		if (entry.type !== "custom" || entry.customType !== "pi-goal") continue;
		const goal = (entry.data as { goal?: Partial<BranchGoal> & { version?: number } } | undefined)?.goal;
		if (goal?.version !== 1 || typeof goal.id !== "string" || !goal.id || goal.id.length > 128
			|| sanitizeProcessText(goal.id) !== goal.id) return;
		const { id, status } = goal;
		if (status === "active" || status === "paused" || status === "budget_limited" || status === "complete") return { id, status };
		return;
	}
}

// Recover old untagged boards only if the same goal was active when the board was written.
export function restorePhase(entries: readonly SessionEntry[], snapshot: ProcessSnapshot, goal?: BranchGoal) {
	if (!goal || snapshot.phase) return;
	let last = entries.length - 1;
	while (last >= 0) {
		const entry = entries[last]!;
		if (entry.type === "custom" && entry.customType === TASKBOARD_ENTRY_TYPE) break;
		last--;
	}
	const owner = branchGoal(entries.slice(0, last));
	if (owner?.status === "active" && owner.id === goal.id) snapshot.phase = { goalId: owner.id, index: 1 };
}

export function phaseHistory(entries: readonly SessionEntry[], phase: ProcessSnapshot["phase"]): ProcessSnapshot[] {
	const history: ProcessSnapshot[] = [];
	if (!phase || phase.index === 1) return history;
	let wanted = phase.index - 1;
	for (let i = entries.length - 1; i >= 0 && wanted > 0; i--) {
		const entry = entries[i]!;
		if (entry.type !== "custom" || entry.customType !== TASKBOARD_ENTRY_TYPE) continue;
		if (!isPersistedTaskboardState(entry.data) || entry.data.cleared) break;
		const previous = entry.data.snapshot;
		if (previous?.status !== "completed" || previous.phase?.goalId !== phase.goalId || previous.phase.index !== wanted) continue;
		history.push(previous);
		wanted--;
	}
	return history;
}

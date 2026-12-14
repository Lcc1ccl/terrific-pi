import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { boundArtifactState, isArtifactState } from "./compat/tool-render.ts";
import { sanitizeSystemText } from "./system-events.ts";
import { PRESENTATION_ARTIFACT_STATE_ENTRY_TYPE, type PresentationArtifactState } from "./types.ts";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Only explicit tool results attest checks. Settling and view changes copy old snapshots.
function evidence(snapshot: unknown): string[] {
	if (!record(snapshot) || snapshot.version !== 1) return [];
	const verification = sanitizeSystemText(snapshot.verification);
	const lines = [verification ? `Reported: ${verification}` : "No verification recorded"];
	if (Array.isArray(snapshot.artifacts)) {
		for (const artifact of snapshot.artifacts.slice(0, 5)) {
			if (!record(artifact) || !["test", "report", "screenshot"].includes(String(artifact.kind))) continue;
			lines.push(`${artifact.kind}: ${sanitizeSystemText(artifact.label, 80)}`);
		}
	}
	if (Array.isArray(snapshot.steps)) {
		for (const step of snapshot.steps.slice(0, 5)) {
			if (!record(step) || step.status === "done") continue;
			const label = step.status === "failed" ? "Failed" : step.status === "active" ? "In progress" : "Pending";
			lines.push(`${label}: ${sanitizeSystemText(step.text, 100)}`);
		}
	}
	return lines;
}

export function requestReview(entries: readonly unknown[]): string[] {
	let receipt: PresentationArtifactState | undefined;
	let checks: string[] | undefined;
	let anchored = false;
	// Walk only this request; never pick up a previous task's tests or a sibling branch.
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (!record(entry)) continue;
		if (entry.type === "message" && record(entry.message)) {
			if (entry.message.role === "user") break;
			if (entry.message.role !== "toolResult") continue;
			if (receipt && entry.message.toolCallId === receipt.anchorToolCallId) anchored = true;
			if (!receipt && entry.message.toolName === "process_update" && entry.message.isError === false) {
				checks ??= evidence(entry.message.details);
			}
		} else if (entry.type === "custom") {
			if (entry.customType === "process-view-state-v1" && record(entry.data) && entry.data.cleared === true) checks ??= [];
			if (entry.customType === PRESENTATION_ARTIFACT_STATE_ENTRY_TYPE) {
				if (!isArtifactState(entry.data)) {
					if (!receipt) return ["Invalid file receipt"];
					continue;
				}
				if (receipt && (entry.data.requestId !== receipt.requestId || entry.data.revision <= receipt.revision)) continue;
				receipt = entry.data;
				anchored = false;
			}
		}
	}
	if (!receipt || !anchored) return ["No file receipt for this request"];
	receipt = boundArtifactState(receipt);
	if (receipt.reverted) return ["No net changes · edits reverted"];
	const rows = [`${receipt.totalFiles ?? receipt.files.length} changed · this request`,
		...(checks?.length ? checks : ["No verification recorded after the last change"]), ""];
	for (const file of receipt.files) {
		const op = { added: "A", modified: "M", deleted: "D", unknown: "?" }[file.operation];
		const stats = [file.additions === undefined ? "" : `+${file.additions}`, file.deletions === undefined ? "" : `-${file.deletions}`].filter(Boolean).join(" ");
		rows.push(`${op}  ${file.path}${file.preExisting ? " · pre-existing edits" : ""}  ${stats || "stats unavailable"}`);
	}
	if (receipt.omittedFiles) rows.push(`${receipt.omittedFiles} files omitted from storage`);
	if (!receipt.gitReconciled) rows.push("Git comparison unavailable");
	rows.push("", "No stored net patch · branch totals excluded");
	return rows;
}

type ReviewKey = "tui.select.up" | "tui.select.down" | "tui.select.pageUp" | "tui.select.pageDown" | "tui.select.cancel";

export function reviewPanel(
	rows: string[], height: () => number,
	theme: { fg(color: "accent" | "borderMuted" | "muted" | "text" | "error" | "success", text: string): string; bold(text: string): string },
	matches: (data: string, action: ReviewKey) => boolean, refresh: () => void, close: () => void,
) {
	let offset = 0;
	let page = 1;
	let cachedWidth = 0;
	let content: string[] = [];
	let starts: number[] = [];
	return {
		invalidate() { cachedWidth = 0; },
		render(width: number) {
			const limit = Math.max(1, height() - 2);
			if (width < 6 || limit < 3) return width > 0 ? [truncateToWidth("Changes", width)] : [];
			const inside = width - 4;
			if (cachedWidth !== width) {
				// Keep the first visible file in view when wrapping changes on resize.
				const first = Math.max(0, starts.filter(start => start <= offset).length - 1);
				content = [];
				starts = [];
				for (const row of rows) {
					starts.push(content.length);
					const gap = row.lastIndexOf("  ");
					if (/^[AMD?]  /.test(row) && gap > 1 && visibleWidth(row) <= inside) {
						content.push(row.slice(0, gap) + " ".repeat(inside - visibleWidth(row)) + row.slice(gap));
					} else content.push(...(row ? wrapTextWithAnsi(row, inside) : [""]));
				}
				offset = starts[first] ?? 0;
				cachedWidth = width;
			}
			page = Math.max(1, limit - 2);
			offset = Math.max(0, Math.min(offset, content.length - page));
			const position = content.length > page ? ` · ${offset + 1}-${Math.min(offset + page, content.length)}/${content.length}` : "";
			const title = truncateToWidth(` Changes${position} `, width - 2, "…");
			const border = (value: string) => theme.fg("borderMuted", value);
			const top = `${border("╭")}${theme.fg("text", theme.bold(title))}${border(`${"─".repeat(width - 2 - visibleWidth(title))}╮`)}`;
			const lines = content.slice(offset, offset + page).map(line => {
				const text = truncateToWidth(line, inside, "…");
				let body = theme.fg(/^(Failed:|Invalid )/.test(line) ? "error" : "text", text);
				if (/^[AMD?]  /.test(text)) {
					const stats = text.match(/(?<=  )(?:\+\d+ -\d+|[+-]\d+)$/)?.[0] ?? "";
					body = theme.fg(text[0] === "D" ? "error" : "accent", theme.bold(text[0]!))
						+ theme.fg("text", text.slice(1, text.length - stats.length))
						+ stats.replace(/[+-]\d+/g, stat => theme.fg(stat.startsWith("+") ? "success" : "error", stat));
				}
				return `${border("│")} ${body}${" ".repeat(inside - visibleWidth(text))} ${border("│")}`;
			});
			return [top, ...lines, border(`╰${"─".repeat(width - 2)}╯`)];
		},
		handleInput(data: string) {
			if (matches(data, "tui.select.cancel")) return close();
			if (matches(data, "tui.select.up")) offset--;
			else if (matches(data, "tui.select.down")) offset++;
			else if (matches(data, "tui.select.pageUp")) offset -= page;
			else if (matches(data, "tui.select.pageDown")) offset += page;
			else return;
			refresh();
		},
	};
}

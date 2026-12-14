import { stripVTControlCharacters } from "node:util";
import { Container, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { tokenLabel } from "./usage.ts";

interface Receipt {
	model?: string;
	tokens?: number;
	chunks?: number;
	sourceCount?: number;
	attempts?: number;
	durationMs?: number;
	cost?: number;
}

export function elapsed(ms: number): string {
	return ms < 1000 ? `${ms}ms` : `${Math.round(ms / 100) / 10}s`;
}

// Keep untrusted output out of the folded row, including restored tool arguments.
export function receiptRenderer(label: string) {
	return {
		renderShell: "self" as const,
		renderCall: () => new Container(),
		renderResult(result: { content: Array<{ type: string; text?: string }>; details?: unknown },
			options: { expanded: boolean; isPartial?: boolean }, theme: Theme, context: { isError: boolean }) {
			const info = (result.details ?? {}) as Receipt;
			const body = stripVTControlCharacters(result.content.map(part => part.text).filter(Boolean).join("\n"));
			const failure = context.isError;
			const pending = options.isPartial;
			const code = body.match(/\b(provider_error|invalid_output|auth_unavailable|aborted|timeout|disabled|model_not_found)\b/)?.[1];
			const glyph = failure ? "✗" : pending ? "…" : "✓";
			const title = failure ? `${label}失败` : label;
			const metaParts: string[] = [];
			if (failure && code) metaParts.push(code);
			if (!pending && !failure) {
				if (Number.isSafeInteger(info.sourceCount)) metaParts.push(`${info.sourceCount} 来源`);
				if (Number.isSafeInteger(info.chunks)) metaParts.push(`${info.chunks} 分块`);
				if (Number.isFinite(info.tokens)) metaParts.push(tokenLabel(info.tokens!, true));
				if (Number.isSafeInteger(info.attempts) && info.attempts! > 1) metaParts.push(`${info.attempts} 次尝试`);
				if (Number.isFinite(info.durationMs)) metaParts.push(elapsed(info.durationMs!));
			}
			const color = failure ? "error" : pending ? "accent" : "success";
			const formatHeader = (parts: string[]) => {
				const head = `${theme.fg(color, glyph)} ${theme.fg("text", title)}`;
				if (parts.length === 0) return head;
				return `${head}${parts.map((part) => `${theme.fg("dim", " · ")}${theme.fg("muted", part)}`).join("")}`;
			};
			if (options.expanded) {
				const meta = [typeof info.model === "string" ? stripVTControlCharacters(info.model) : "",
					!pending && !failure && label === "联网研究" ? "费用未提供" : ""].filter(Boolean).join(" · ");
				return new Text([formatHeader(metaParts), body, meta ? theme.fg("muted", meta) : ""].filter(Boolean).join("\n"), 0, 0);
			}
			return {
				render(width: number) {
					const kept: string[] = [];
					let plain = `${glyph} ${title}`;
					for (const part of metaParts) {
						if (visibleWidth(`${plain} · ${part}`) > width) continue;
						plain += ` · ${part}`;
						kept.push(part);
					}
					return [truncateToWidth(formatHeader(kept), width)];
				},
				invalidate() {},
			};
		},
	};
}

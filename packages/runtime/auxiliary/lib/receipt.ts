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
			const parts = [failure ? `✗ ${label}失败` : pending ? `… ${label}` : `✓ ${label}`];
			if (failure && code) parts.push(code);
			if (!pending && !failure) {
				if (Number.isSafeInteger(info.sourceCount)) parts.push(`${info.sourceCount} 来源`);
				if (Number.isSafeInteger(info.chunks)) parts.push(`${info.chunks} 分块`);
				if (Number.isFinite(info.tokens)) parts.push(tokenLabel(info.tokens!, true));
				if (Number.isSafeInteger(info.attempts) && info.attempts! > 1) parts.push(`${info.attempts} 次尝试`);
				if (Number.isFinite(info.durationMs)) parts.push(elapsed(info.durationMs!));
			}
			const color = failure ? "error" : pending ? "accent" : "success";
			if (options.expanded) {
				const meta = [typeof info.model === "string" ? stripVTControlCharacters(info.model) : "",
					!pending && !failure && label === "联网研究" ? "费用未提供" : ""].filter(Boolean).join(" · ");
				return new Text([theme.fg(color, parts.join(" · ")), body, meta].filter(Boolean).join("\n"), 0, 0);
			}
			return {
				render(width: number) {
					let line = parts[0]!;
					for (const part of parts.slice(1)) if (visibleWidth(`${line} · ${part}`) <= width) line += ` · ${part}`;
					return [theme.fg(color, truncateToWidth(line, width))];
				},
				invalidate() {},
			};
		},
	};
}

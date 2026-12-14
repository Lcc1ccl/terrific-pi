import {
	MAX_WIDGET_SPACING,
	MIN_WIDGET_SPACING,
	WIDGET_SEPARATOR_GLYPHS,
} from "./config.ts";
import { formatSessionName } from "./format.ts";
import type {
	Accent,
	SegmentPart,
	SegmentTone,
	StatuslineConfig,
	StatuslineSeparator,
	WidgetId,
	WidgetLineId,
	WidgetSegment,
} from "./types.ts";
import { WIDGET_LINE_IDS } from "./types.ts";

export type HostThemeColor =
	| "accent"
	| "success"
	| "error"
	| "warning"
	| "muted"
	| "dim"
	| "text"
	| "thinkingOff"
	| "thinkingMinimal"
	| "thinkingLow"
	| "thinkingMedium"
	| "thinkingHigh"
	| "thinkingXhigh"
	| "thinkingMax";

export interface HostTheme {
	fg(color: HostThemeColor, text: string): string;
	bold?(text: string): string;
	name?: string;
	appearance?: "dark" | "light";
	getColorMode?(): "truecolor" | "256color";
}

export function formatWidgetSeparator(
	spacing: number,
	separator: StatuslineSeparator = "dot",
): string {
	const width = Math.max(MIN_WIDGET_SPACING, Math.min(MAX_WIDGET_SPACING, Math.floor(spacing)));
	const gap = " ".repeat(width);
	const glyph = WIDGET_SEPARATOR_GLYPHS[separator] ?? WIDGET_SEPARATOR_GLYPHS.dot;
	return `${gap}${glyph}${gap}`;
}

const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const OSC_PATTERN = /\x1b\][^\x07]*(?:\x07|\x1b\\|$)/g;
const CONTROL_PATTERN = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function stripTerminalControls(text: string): string {
	return text
		.replace(OSC_PATTERN, "")
		.replace(ANSI_PATTERN, "")
		.replace(/[\r\n\t]/g, " ")
		.replace(CONTROL_PATTERN, "");
}

/** Fallback visible width when pi-tui helper is not injected. */
export function plainVisibleWidth(text: string): number {
	return stripTerminalControls(text).length;
}

function segmentsForLine(
	segments: WidgetSegment[],
	config: Pick<StatuslineConfig, "lines">,
	line: WidgetLineId,
): WidgetSegment[] {
	const byId = new Map(segments.map((segment) => [segment.id, segment]));
	return config.lines[line]
		.map((id) => byId.get(id))
		.filter((segment): segment is WidgetSegment => segment !== undefined);
}

export function groupSegmentsByLines(
	segments: WidgetSegment[],
	config: Pick<StatuslineConfig, "lines">,
): WidgetSegment[][] {
	return WIDGET_LINE_IDS.map((line) => segmentsForLine(segments, config, line));
}

function hostThemeColor(accent: Accent, tone: SegmentTone = "value"): HostThemeColor {
	switch (tone) {
		case "thinkingOff":
		case "thinkingMinimal":
		case "thinkingLow":
		case "thinkingMedium":
		case "thinkingHigh":
		case "thinkingXhigh":
		case "thinkingMax":
			return tone;
		case "error":
			return "error";
		case "warn":
			return "warning";
		case "success":
			return "success";
		case "active":
			return "accent";
		case "model":
		case "branch":
		case "cost":
		case "fast":
			return "text";
		case "bar":
		case "label":
		case "icon":
		case "muted":
			return "muted";
		case "dim":
			return "dim";
		case "value":
			return "text";
	}
	return accent === "dim" ? "dim" : accent === "progress" ? "accent" : "text";
}

function resolveFastAppearance(theme: HostTheme): "dark" | "light" | undefined {
	if (theme.appearance === "dark" || theme.appearance === "light") return theme.appearance;
	if (typeof theme.name === "string") {
		if (theme.name === "light" || /(?:^|[-_])light$/i.test(theme.name)) return "light";
		if (theme.name === "dark" || /(?:^|[-_])dark$/i.test(theme.name)) return "dark";
	}
	return undefined;
}

function colorizeFastGold(theme: HostTheme, text: string): string {
	const appearance = resolveFastAppearance(theme);
	if (!appearance) return theme.fg("text", text);
	const mode = typeof theme.getColorMode === "function" ? theme.getColorMode() : undefined;
	const isLight = appearance === "light";
	if (mode === "256color") {
		return `\x1b[38;5;${isLight ? 136 : 221}m${text}\x1b[39m`;
	}
	// Dedicated lightning gold (#e8cb62 dark / #7d5f00 light), isolated from warning amber.
	return `\x1b[38;2;${isLight ? "125;95;0" : "232;203;98"}m${text}\x1b[39m`;
}

function colorizeText(theme: HostTheme, accent: Accent, text: string, tone: SegmentTone = "value"): string {
	const clean = stripTerminalControls(text);
	if (tone === "fast") return colorizeFastGold(theme, clean);
	return theme.fg(hostThemeColor(accent, tone), clean);
}

function colorizeSegment(theme: HostTheme, segment: WidgetSegment): string {
	if (segment.parts && segment.parts.length > 0) {
		return segment.parts
			.map((part) => {
				const colored = colorizeText(theme, segment.accent, part.text, part.tone ?? "value");
				return part.bold && theme.bold ? theme.bold(colored) : colored;
			})
			.join("");
	}
	return colorizeText(theme, segment.accent, segment.text);
}

function colorizeSegments(
	segments: WidgetSegment[],
	config: StatuslineConfig,
	theme: HostTheme,
	indent = "  ",
): string {
	const separator = colorizeText(
		theme,
		"dim",
		formatWidgetSeparator(config.spacing, config.separator ?? "dot"),
		"dim",
	);
	const colored = segments.map((segment) => colorizeSegment(theme, segment));
	return `${indent}${colored.join(separator)}`;
}

function cloneSegments(segments: WidgetSegment[]): WidgetSegment[] {
	return segments.map((segment) => ({
		...segment,
		parts: segment.parts?.map((part) => ({ ...part })),
		bar: segment.bar
			? {
				...segment.bar,
			}
			: undefined,
	}));
}

function pathParts(path: string): SegmentPart[] {
	const split = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	if (split >= 0 && split < path.length - 1) {
		return [
			{ text: path.slice(0, split + 1), tone: "muted" },
			{ text: path.slice(split + 1), tone: "value", bold: true },
		];
	}
	return [{ text: path, tone: "value", bold: true }];
}

function leftEllipsize(text: string, width: number, measure: (text: string) => number): string {
	const clean = stripTerminalControls(text);
	if (measure(clean) <= width) return clean;
	const ellipsis = "…";
	if (measure(ellipsis) > width) return "";
	let suffix = "";
	const graphemes = Array.from(
		GRAPHEME_SEGMENTER.segment(clean),
		({ segment }) => segment,
	);
	for (const grapheme of graphemes.reverse()) {
		const candidate = `${ellipsis}${grapheme}${suffix}`;
		if (measure(candidate) > width) break;
		suffix = `${grapheme}${suffix}`;
	}
	return `${ellipsis}${suffix}`;
}

function shrinkPathSegment(
	segment: WidgetSegment,
	width: number,
	measure: (text: string) => number,
): boolean {
	if (segment.id !== "path" || measure(segment.text) <= width) return false;
	const first = segment.parts?.[0];
	const icon = first?.tone === "icon" && first.text.endsWith(" ") ? first : undefined;
	const prefix = icon?.text ?? "";
	const body = icon ? segment.text.slice(prefix.length) : segment.text;
	const clipped = leftEllipsize(body, Math.max(0, width - measure(prefix)), measure);
	const text = `${prefix}${clipped}`;
	if (!clipped || text === segment.text) return false;
	segment.text = text;
	segment.parts = [...(icon ? [{ ...icon }] : []), ...pathParts(clipped)];
	return true;
}

/**
 * Shrink paths first, then drop lowest-priority complete segments and shrink bars.
 * Never reorders remaining segments.
 */
export function fitSegmentsToWidth(
	segments: WidgetSegment[],
	config: StatuslineConfig,
	theme: HostTheme,
	width: number,
	measure: (text: string) => number,
	indent = "  ",
): WidgetSegment[] {
	const maxWidth = Math.max(1, width);
	let current = cloneSegments(segments);

	const lineWidth = () => measure(colorizeSegments(current, config, theme, indent));
	if (lineWidth() <= maxWidth) return current;

	// 1) Preserve the useful tail of elastic paths before dropping whole widgets.
	for (const segment of current) {
		if (segment.id !== "path" || lineWidth() <= maxWidth) continue;
		const overflow = lineWidth() - maxWidth;
		const first = segment.parts?.[0];
		const prefixWidth = first?.tone === "icon" && first.text.endsWith(" ") ? measure(first.text) : 0;
		const minimum = prefixWidth + measure("…");
		shrinkPathSegment(segment, Math.max(minimum, measure(segment.text) - overflow), measure);
	}
	if (lineWidth() <= maxWidth) return current;

	// 2) Drop high-priority (low importance) segments one by one.
	while (current.length > 1 && lineWidth() > maxWidth) {
		let dropIndex = -1;
		let dropPriority = -1;
		for (let i = 0; i < current.length; i++) {
			const priority = current[i]!.priority ?? 50;
			if (priority > dropPriority) {
				dropPriority = priority;
				dropIndex = i;
			}
		}
		if (dropIndex < 0 || dropPriority < 5) break;
		current = current.filter((_, index) => index !== dropIndex);
	}

	if (lineWidth() <= maxWidth) return current;

	// 3) Shrink bar segments without changing percentages.
	let shrunk = true;
	while (shrunk && lineWidth() > maxWidth) {
		shrunk = false;
		for (const segment of current) {
			if (!segment.bar || segment.bar.width <= segment.bar.minWidth) continue;
			segment.bar.width -= 1;
			const rebuilt = segment.bar.rebuild(segment.bar.width);
			if (typeof rebuilt === "string") {
				segment.text = rebuilt;
				// Drop stale parts after bar rebuild; monochrome rebuild text is fine.
				segment.parts = undefined;
			} else {
				segment.text = rebuilt.text;
				segment.parts = rebuilt.parts;
			}
			shrunk = true;
			if (lineWidth() <= maxWidth) return current;
		}
	}

	return current;
}

const NARROW_FIELDS: Partial<Record<WidgetLineId, readonly (readonly [WidgetId, number])[]>> = {
	line0: [["session", 12], ["path", 13], ["branch", 5], ["branchDiff", 12]],
	line1: [["state", 5], ["progress", 4], ["model", 8], ["fast", 2], ["duration", 5], ["runTtft", 10], ["runTps", 10]],
	line2: [["contextBar", 6], ["context", 6], ["compactions", 6], ["cache", 6], ["tokens", 9], ["cost", 8]],
};

function middleEllipsize(text: string, width: number, measure: (text: string) => number): string {
	if (measure(text) <= width) return text;
	let head = "";
	const headWidth = Math.ceil((width - 1) / 2);
	for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
		if (measure(head + segment) > headWidth) break;
		head += segment;
	}
	return head + leftEllipsize(text.slice(head.length), width - measure(head), measure);
}

function compactSegment(
	segment: WidgetSegment,
	width: number,
	truncate: (text: string, width: number, ellipsis: string) => string,
	measure: (text: string) => number,
): WidgetSegment | undefined {
	const clean = stripTerminalControls(segment.text);
	const icon = segment.parts?.[0]?.tone === "icon" ? segment.parts[0].text : "";
	const body = clean.slice(icon.length);
	let text: string | undefined;
	if (segment.id === "path") {
		if (measure(clean) <= width) return segment;
		const leaf = body.split(/[\\/]/).pop() || body;
		text = measure(body) <= width ? body : measure(icon + leaf) <= width ? icon + leaf : middleEllipsize(leaf, width, measure);
		return { ...segment, text, parts: text.startsWith(icon) && icon
			? [segment.parts![0]!, ...pathParts(text.slice(icon.length))] : pathParts(text) };
	}
	if (segment.id === "branch") text = measure(clean) <= width ? clean : middleEllipsize(body, width, measure);
	else if (segment.id === "session" || segment.id === "progress") text = stripTerminalControls(truncate(clean, width, "…"));
	else if (segment.id === "model") text = middleEllipsize(stripTerminalControls(segment.compact?.[0] ?? clean), width, measure);
	else text = (segment.compact ?? [clean]).find((candidate) => measure(candidate) <= width);
	if (!text) return undefined;
	if (text === clean) return segment;
	const part = segment.parts?.find((item) => item.tone === "model" || item.tone === "cost") ?? segment.parts?.at(-1);
	return { ...segment, text, parts: [{ ...part, text }] };
}

function fitNarrowLine(
	segments: WidgetSegment[], line: WidgetLineId, width: number, config: StatuslineConfig, indent: string,
	truncate: (text: string, width: number, ellipsis: string) => string, measure: (text: string) => number,
): WidgetSegment[] | undefined {
	const fields = NARROW_FIELDS[line];
	if (!fields || width > 48 || !segments.some(({ id }) => fields.some(([field]) => field === id))) return undefined;
	// Mixed custom rows need the normal priority rules, including live tool errors.
	if (segments.some(({ id }) => !(line === "line0" && id === "mode") && !fields.some(([field]) => field === id))) return undefined;
	const separator = measure(formatWidgetSeparator(config.spacing, config.separator));
	const selected = new Map<WidgetId, WidgetSegment>();
	let remaining = width - measure(indent);
	for (const [id, cap] of fields) {
		if (id === "cost" && width < 40 && selected.size > 0) continue;
		const segment = segments.find((item) => item.id === id);
		if (!segment) continue;
		const gap = selected.size ? separator : 0;
		let budget = Math.min(cap, remaining - gap);
		if (id === "session" && segments.some((item) => item.id === "path")) {
			budget = Math.min(budget, Math.floor((remaining - separator) / 2));
		}
		if (id === "progress") {
			// Leave room for model and Fast before using columns for extension text.
			const reserved = segments.reduce((total, item) => {
				const cap = item.id === "model" ? 8 : item.id === "fast" ? 2 : 0;
				if (cap === 0) return total;
				const fitted = compactSegment(item, cap, truncate, measure);
				return fitted ? total + measure(fitted.text) + separator : total;
			}, 0);
			budget = Math.min(budget, remaining - gap - reserved);
		}
		if (id === "cache") {
			const tokens = segments.find((item) => item.id === "tokens");
			const shortPair = tokens?.compact?.at(-1);
			if (shortPair && measure(shortPair) <= 9) budget = Math.min(budget, remaining - gap - separator - measure(shortPair));
		}
		if (budget < 1) continue;
		const fitted = compactSegment(segment, budget, truncate, measure);
		if (!fitted || (id === "progress" && fitted.text === "…")) continue;
		selected.set(id, fitted);
		remaining -= gap + measure(fitted.text);
	}
	// Other configured widgets still get a chance when there is genuine spare space.
	for (const segment of segments) {
		if (fields.some(([id]) => id === segment.id)) continue;
		const gap = selected.size ? separator : 0;
		const size = measure(segment.text);
		if (gap + size > remaining) continue;
		selected.set(segment.id, segment);
		remaining -= gap + size;
	}
	return segments.flatMap(({ id }) => selected.get(id) ?? []);
}

function renderSingleLine(
	segments: WidgetSegment[],
	config: StatuslineConfig,
	theme: HostTheme,
	width: number,
	truncate: (text: string, maxWidth: number, ellipsis: string) => string,
	measure: (text: string) => number,
	indent = "  ",
	lineId: WidgetLineId,
): string {
	const fitted = fitNarrowLine(segments, lineId, width, config, indent, truncate, measure)
		?? fitSegmentsToWidth(segments, config, theme, width, measure, indent);
	const session = lineId === "line0" ? fitted.find((item) => item.id === "session") : undefined;
	if (session?.fullText && session.text !== session.fullText) {
		const spare = width - measure(colorizeSegments(fitted, config, theme, indent));
		if (spare > 0) {
			const text = formatSessionName(session.fullText, measure(session.text) + spare);
			fitted[fitted.indexOf(session)] = { ...session, text, parts: [{ text, tone: "muted" }] };
		}
	}
	const separatorEllipsis = colorizeText(theme, "dim", "…", "dim");
	const line = colorizeSegments(fitted, config, theme, indent);
	return truncate(line, Math.max(1, width), separatorEllipsis);
}

export function renderEditorStatus(
	segments: WidgetSegment[],
	config: StatuslineConfig,
	theme: HostTheme,
	width: number,
	truncate: (text: string, maxWidth: number, ellipsis: string) => string,
	measure: (text: string) => number = plainVisibleWidth,
	line: "line0" | "line1" = "line0",
): string {
	if (width <= 0) return "";
	const source = segmentsForLine(segments, config, line);
	if (source.length === 0) return "";
	return renderSingleLine(source, config, theme, width, truncate, measure, "", line);
}

export function renderStatusLine(
	segments: WidgetSegment[],
	config: StatuslineConfig,
	theme: HostTheme,
	width: number,
	truncate: (text: string, maxWidth: number, ellipsis: string) => string,
	measure: (text: string) => number = plainVisibleWidth,
	startLine: WidgetLineId | boolean = "line1",
): string[] {
	const firstLine = typeof startLine === "boolean" ? (startLine ? "line0" : "line1") : startLine;
	const start = Math.max(0, WIDGET_LINE_IDS.indexOf(firstLine));
	const lines: string[] = [];
	for (const line of WIDGET_LINE_IDS.slice(start)) {
		const source = segmentsForLine(segments, config, line);
		if (source.length === 0) continue;
		const rendered = renderSingleLine(source, config, theme, width, truncate, measure, "  ", line);
		if (rendered.trim().length > 0) lines.push(rendered);
	}
	return lines;
}

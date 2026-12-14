import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");

const REQUIRED_COLORS = [
	"accent", "border", "borderAccent", "borderMuted", "success", "error", "warning",
	"muted", "dim", "text", "thinkingText", "selectedBg", "userMessageBg", "userMessageText",
	"customMessageBg", "customMessageText", "customMessageLabel",
	"toolPendingBg", "toolSuccessBg", "toolErrorBg", "toolTitle", "toolOutput",
	"mdHeading", "mdLink", "mdLinkUrl", "mdCode", "mdCodeBlock", "mdCodeBlockBorder",
	"mdQuote", "mdQuoteBorder", "mdHr", "mdListBullet",
	"toolDiffAdded", "toolDiffRemoved", "toolDiffContext",
	"syntaxComment", "syntaxKeyword", "syntaxFunction", "syntaxVariable", "syntaxString",
	"syntaxNumber", "syntaxType", "syntaxOperator", "syntaxPunctuation",
	"thinkingOff", "thinkingMinimal", "thinkingLow", "thinkingMedium", "thinkingHigh", "thinkingXhigh",
	"thinkingMax", "bashMode", "scrollbarTrack", "scrollbarThumb", "searchMatchBg", "searchMatchText",
] as const;

function resolveColor(theme: { vars?: Record<string, string>; colors: Record<string, string> }, key: string): string {
	let value = theme.colors[key];
	const seen = new Set<string>();
	while (value && theme.vars && Object.hasOwn(theme.vars, value)) {
		assert.equal(seen.has(value), false, `circular var reference: ${value}`);
		seen.add(value);
		value = theme.vars[value];
	}
	assert.match(value ?? "", /^#[0-9a-f]{6}$/i, `${key} must resolve to hex color, got ${value}`);
	return value!;
}

function luminance(hex: string): number {
	const channels = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
	const [r, g, b] = channels.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
	const la = luminance(a);
	const lb = luminance(b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function rgbDistance(a: string, b: string): number {
	const ca = [1, 3, 5].map((index) => Number.parseInt(a.slice(index, index + 2), 16));
	const cb = [1, 3, 5].map((index) => Number.parseInt(b.slice(index, index + 2), 16));
	return Math.hypot(ca[0]! - cb[0]!, ca[1]! - cb[1]!, ca[2]! - cb[2]!);
}

test("bundled dark and light themes satisfy Pi token schema, decoupled semantic colors, and WCAG AA contrast", () => {
	for (const [file, name, appearance] of [
		["themes/ink-paper-dark.json", "ink-paper-dark", "dark"],
		["themes/ink-paper-light.json", "ink-paper-light", "light"],
		["themes/obsidian-mist-dark.json", "obsidian-mist-dark", "dark"],
		["themes/obsidian-mist-light.json", "obsidian-mist-light", "light"],
	] as const) {
		const theme = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
		assert.equal(theme.name, name);
		assert.equal(theme.appearance, appearance);
		for (const token of REQUIRED_COLORS) {
			resolveColor(theme, token);
		}
		const accent = resolveColor(theme, "accent");
		const warning = resolveColor(theme, "warning");
		const error = resolveColor(theme, "error");
		assert.notEqual(resolveColor(theme, "border"), accent);
		assert.notEqual(resolveColor(theme, "borderMuted"), accent);
		assert.notEqual(resolveColor(theme, "mdCode"), warning);
		assert.notEqual(resolveColor(theme, "syntaxNumber"), warning);

		const thinkingTiers = [
			"thinkingOff", "thinkingMinimal", "thinkingLow", "thinkingMedium",
			"thinkingHigh", "thinkingXhigh", "thinkingMax",
		].map((token) => ({ token, color: resolveColor(theme, token) }));
		for (const { token, color } of thinkingTiers) {
			assert.notEqual(color, accent, `${name}.${token} must stay distinct from accent`);
			assert.notEqual(color, warning, `${name}.${token} must stay distinct from warning`);
			assert.notEqual(color, error, `${name}.${token} must stay distinct from error`);
			assert.ok(rgbDistance(color, accent) >= 28, `${name}.${token} too close to accent: ${rgbDistance(color, accent).toFixed(1)}`);
		}
		for (let i = 1; i < thinkingTiers.length; i++) {
			const prev = thinkingTiers[i - 1]!;
			const cur = thinkingTiers[i]!;
			assert.ok(
				rgbDistance(prev.color, cur.color) >= 15,
				`${name}: ${prev.token} -> ${cur.token} step too narrow (${rgbDistance(prev.color, cur.color).toFixed(1)})`,
			);
		}

		const pageBg = theme.vars[theme.export.pageBg] ?? theme.export.pageBg;
		const surfaceBg = resolveColor(theme, "userMessageBg");
		for (const fgToken of [
			"text", "mdHeading", "muted", "dim", "thinkingText",
			"thinkingOff", "thinkingMinimal", "thinkingLow", "thinkingMedium", "thinkingHigh", "thinkingXhigh", "thinkingMax",
			"mdCode", "mdCodeBlockBorder", "mdLinkUrl", "syntaxComment", "syntaxNumber", "toolOutput", "toolDiffContext",
			"accent", "success", "warning", "error",
		]) {
			const fg = resolveColor(theme, fgToken);
			assert.ok(contrast(fg, pageBg) >= 4.5, `${name}.${fgToken} on pageBg contrast ${contrast(fg, pageBg).toFixed(2)} < 4.5`);
			assert.ok(contrast(fg, surfaceBg) >= 4.5, `${name}.${fgToken} on userMessageBg contrast ${contrast(fg, surfaceBg).toFixed(2)} < 4.5`);
		}
	}
});

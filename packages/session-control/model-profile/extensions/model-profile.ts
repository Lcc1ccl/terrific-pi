/**
 * /profile — short-list model + thinking switcher.
 *
 * Session scope restores settings.json after pi.setModel (which always persists).
 * Official /model and Ctrl+P still update global defaults (pi core behavior).
 */

import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import { CONFIG_DIR_NAME, DynamicBorder, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Container, SelectList, Text } from "@earendil-works/pi-tui";
import { selectSearchableOption } from "../lib/searchable-select.ts";

import {
	applyProfile,
	applyResultLevel,
	formatApplySuccess,
	type ApplyDeps,
} from "../lib/apply.ts";
import { patchModelProfileSection } from "../lib/config-write.ts";
import { runProfileConfigurator } from "../lib/configure.ts";
import {
	findProfile,
	findProfileByHotkey,
	isProfileScope,
	loadConfig,
	loadConfigWithSources,
	profileLabel,
	resolveConfigPaths,
} from "../lib/config.ts";
import { findMatchingProfile } from "../lib/match.ts";
import { report } from "../lib/output.ts";
import { ProfileOrderComponent } from "../lib/profile-order.ts";
import {
	restoreSettingsFile,
	snapshotSettingsFile,
	writeSettingsDefaults,
} from "../lib/settings-defaults.ts";
import { formatOfficialDefaultsTip } from "../lib/official-tip.ts";
import {
	CURRENT_SESSION_ENTRY,
	formatManualApplyMessage,
	manualResultLevel,
	readPreviousSessionSelection,
	rememberPendingNewSelection,
	runStartupPicker,
	startupDigitChoice,
	supportedThinkingLevels,
	takePendingNewSelection,
} from "../lib/startup.ts";
import type { ModelProfile, ProfileScope, ThinkingLevel } from "../lib/types.ts";

const SCOPE_SESSION = "session — this chat only";
const SCOPE_GLOBAL = "global — also update defaults";

function makeDeps(pi: ExtensionAPI, ctx: ExtensionContext): ApplyDeps {
	const agentDir = getAgentDir();
	return {
		findModel: (provider, modelId) => {
			const model = ctx.modelRegistry.find(provider, modelId);
			if (!model) return undefined;
			return { provider: model.provider, id: model.id };
		},
		setModel: async (model) => {
			const full = ctx.modelRegistry.find(model.provider, model.id);
			if (!full) return false;
			return pi.setModel(full);
		},
		setThinkingLevel: (level) => {
			pi.setThinkingLevel(level);
		},
		getThinkingLevel: () => pi.getThinkingLevel() as ThinkingLevel,
		snapshotSettingsFile: () => snapshotSettingsFile(agentDir),
		restoreSettingsFile,
		writeSettingsDefaults: (defaults) => writeSettingsDefaults(defaults, agentDir),
	};
}

function load(ctx: ExtensionContext) {
	return loadConfig(ctx.cwd, getAgentDir(), ctx.isProjectTrusted(), CONFIG_DIR_NAME);
}

function formatList(
	profiles: readonly ModelProfile[],
	currentId: string | undefined,
	startup: boolean,
): string {
	if (profiles.length === 0) {
		return "No profiles configured. Add modelProfile.profiles to ~/.pi/agent/terrific.json";
	}
	const lines = profiles.map((p) => {
		const mark = currentId && p.id === currentId ? " *" : "";
		const hotkey = p.hotkey ? `  [${p.hotkey}]` : "";
		return `- ${p.id}${mark} · ${p.alias}: ${p.provider}/${p.model} · ${p.thinking}${hotkey}`;
	});
	return `Profiles (${profiles.length}) · startup=${startup ? "on" : "off"}:\n${lines.join("\n")}`;
}

function formatStatus(
	profiles: readonly ModelProfile[],
	ctx: ExtensionContext,
	thinking: ThinkingLevel,
	startup: boolean,
	startupScope: ProfileScope,
): string {
	const model = ctx.model;
	const modelText = model ? `${model.provider}/${model.id}` : "(none)";
	const match = findMatchingProfile(
		profiles,
		model ? { provider: model.provider, id: model.id } : undefined,
		thinking,
	);
	const matchText = match ? `${match.id} · ${match.alias}` : "(none)";
	return [
		`Current: ${modelText} · ${thinking}`,
		`Matched profile: ${matchText}`,
		`Startup picker: ${startup ? "on" : "off"} (preferred scope: ${startupScope})`,
		"Note: official /model and Ctrl+P still update global defaults (pi core).",
	].join("\n");
}

function displayKey(key: string): string {
	return ({ up: "Up", down: "Down", enter: "Enter", escape: "Esc" }[key] ?? key.replace(/\b[a-z]/g, (char) => char.toUpperCase()));
}

export function selectTuiOption(
	ctx: ExtensionContext,
	title: string,
	options: string[],
	settings: {
		cancelAction: "back" | "cancel";
		directChoice?: (data: string, options: readonly string[]) => string | undefined;
		initialSelectedValue?: string;
	},
): Promise<string | undefined> {
	if (options.length === 0) return Promise.resolve(undefined);
	return ctx.ui.custom<string | undefined>((tui, theme, keybindings, done) => {
		const keys = (id: "tui.select.up" | "tui.select.down" | "tui.select.confirm" | "tui.select.cancel", fallback: string) =>
			displayKey(keybindings.getKeys?.(id)[0] ?? fallback);
		const hint = [
			`${keys("tui.select.up", "up")}/${keys("tui.select.down", "down")} navigate`,
			`${keys("tui.select.confirm", "enter")} select`,
			...(settings.directChoice ? ["0-9 direct"] : []),
			`${keys("tui.select.cancel", "escape")} ${settings.cancelAction}`,
		].join(" · ");
		const selectedBg = (text: string) => typeof theme.bg === "function" ? theme.bg("selectedBg", text) : text;
		const selectedText = (text: string) => selectedBg(text.startsWith("→ ")
			? `${theme.fg("accent", "→ ")}${theme.fg("text", theme.bold(text.slice(2)))}`
			: theme.fg("text", theme.bold(text)));
		const list = new SelectList(
			options.map((value) => ({ value, label: value })),
			Math.min(options.length, 10),
			{
				selectedPrefix: (text) => selectedBg(theme.fg("accent", text)),
				selectedText,
				description: (text) => theme.fg("muted", text),
				scrollInfo: (text) => theme.fg("dim", text),
				noMatch: (text) => theme.fg("warning", text),
			},
		);
		let selectedIndex = settings.initialSelectedValue
			? options.indexOf(settings.initialSelectedValue)
			: 0;
		if (selectedIndex < 0) selectedIndex = 0;
		list.setSelectedIndex(selectedIndex);
		const move = (direction: -1 | 1) => {
			selectedIndex = (selectedIndex + direction + options.length) % options.length;
			list.setSelectedIndex(selectedIndex);
		};

		return {
			render: (width) => {
				const container = new Container();
				container.addChild(new DynamicBorder((text: string) => theme.fg("borderMuted", text)));
				container.addChild(new Text(theme.fg("text", theme.bold(title)), 1, 0));
				container.addChild(list);
				container.addChild(new Text(theme.fg("dim", hint), 1, 0));
				container.addChild(new DynamicBorder((text: string) => theme.fg("borderMuted", text)));
				return container.render(width);
			},
			invalidate: () => list.invalidate(),
			handleInput: (data) => {
				if (keybindings.matches?.(data, "tui.select.up")) move(-1);
				else if (keybindings.matches?.(data, "tui.select.down")) move(1);
				else if (keybindings.matches?.(data, "tui.select.confirm") || data === "\n" || data === "\r") done(options[selectedIndex]);
				else if (keybindings.matches?.(data, "tui.select.cancel")) done(undefined);
				else {
					const directChoice = settings.directChoice?.(data, options);
					if (directChoice !== undefined) done(directChoice);
				}
				tui.requestRender();
			},
		};
	});
}

function selectStartupOption(
	ctx: ExtensionContext,
	title: string,
	options: string[],
): Promise<string | undefined> {
	return selectTuiOption(ctx, title, options, {
		cancelAction: "cancel",
		directChoice: startupDigitChoice,
	});
}

function selectScopeOption(
	ctx: ExtensionContext,
	title: string,
	options: string[],
): Promise<string | undefined> {
	return selectTuiOption(ctx, title, options, { cancelAction: "back" });
}

export default function (pi: ExtensionAPI, platform: NodeJS.Platform = process.platform) {
	const registeredHotkeys = new Set<string>();
	/** Serialize applies so snapshot/restore cannot interleave. */
	let applyQueue: Promise<void> = Promise.resolve();
	/** While >0, ignore model_select/thinking tips (our own setModel/setThinking). */
	let suppressDefaultsTip = 0;

	async function withSuppressedDefaultsTip<T>(fn: () => Promise<T>): Promise<T> {
		suppressDefaultsTip += 1;
		try {
			return await fn();
		} finally {
			suppressDefaultsTip -= 1;
		}
	}

	function enqueueApply(task: () => Promise<void>): Promise<void> {
		const run = applyQueue.then(task, task);
		applyQueue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	async function runApply(
		ctx: ExtensionContext,
		profile: ModelProfile,
		scope: ProfileScope,
	): Promise<void> {
		await enqueueApply(async () => {
			await withSuppressedDefaultsTip(async () => {
				const result = await applyProfile(profile, scope, makeDeps(pi, ctx));
				if (!result.ok) {
					report(ctx, result.reason, "error");
					return;
				}
				report(ctx, formatApplySuccess(result), applyResultLevel(result));
			});
		});
	}

	function parseArgs(args: string): {
		cmd?: "list" | "status" | "help" | "startup";
		startupValue?: boolean;
		id?: string;
		scope?: ProfileScope;
		error?: string;
	} {
		const parts = args.trim().split(/\s+/).filter(Boolean);
		if (parts.length === 0) return {};

		const head = parts[0]!.toLowerCase();
		if (head === "list" || head === "status" || head === "help") {
			if (parts.length !== 1) {
				return { error: "Usage: /profile [list|status|help|startup [on|off]|<id|alias> [session|global]]" };
			}
			return { cmd: head };
		}

		if (head === "startup") {
			if (parts.length > 2) return { error: "Usage: /profile startup [on|off]" };
			if (parts.length === 1) return { cmd: "startup" };
			const value = parts[1]!.toLowerCase();
			if (value === "on" || value === "true" || value === "1") {
				return { cmd: "startup", startupValue: true };
			}
			if (value === "off" || value === "false" || value === "0") {
				return { cmd: "startup", startupValue: false };
			}
			return { error: "Usage: /profile startup [on|off]" };
		}

		const id = parts[0];
		if (parts.length === 1) return { id };

		const scopeRaw = parts[1]!.toLowerCase();
		if (!isProfileScope(scopeRaw)) {
			return { error: `Unknown scope "${parts[1]}". Use session or global.` };
		}
		if (parts.length > 2) {
			return { error: "Usage: /profile [list|status|help|startup| <id> [session|global]]" };
		}
		return { id, scope: scopeRaw };
	}

	async function interactivePick(ctx: ExtensionContext): Promise<void> {
		const { config, warnings } = load(ctx);
		for (const warning of warnings) report(ctx, warning, "warning");

		if (config.profiles.length === 0) {
			report(
				ctx,
				"No profiles configured. Add modelProfile.profiles to ~/.pi/agent/terrific.json (see extension examples/config.json).",
				"warning",
			);
			return;
		}

		if (!ctx.hasUI || ctx.mode !== "tui") {
			const thinking = pi.getThinkingLevel() as ThinkingLevel;
			const matched = findMatchingProfile(
				config.profiles,
				ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
				thinking,
			);
			report(ctx, formatList(config.profiles, matched?.id, config.startup));
			report(ctx, "Usage: /profile <id|alias> [session|global]  (interactive select requires TUI)");
			return;
		}

		const thinking = pi.getThinkingLevel() as ThinkingLevel;
		const matched = findMatchingProfile(
			config.profiles,
			ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
			thinking,
		);
		const options = config.profiles.map((profile) => {
			const current = matched?.id === profile.id ? " (current)" : "";
			return `${profileLabel(profile)}${current}`;
		});
		while (true) {
			const choice = await selectTuiOption(ctx, "Model profile", options, { cancelAction: "cancel" });
			if (!choice) return;

			const profile = config.profiles[options.indexOf(choice)];
			if (!profile) return;

			const scope = await selectScopeOption(ctx, "Apply scope", [SCOPE_SESSION, SCOPE_GLOBAL]);
			if (!scope) continue;
			await runApply(ctx, profile, scope.startsWith("global") ? "global" : "session");
			return;
		}
	}

	async function runProfileManager(ctx: ExtensionContext): Promise<void> {
		try {
			await ctx.modelRegistry.refresh();
		} catch (error) {
			report(ctx, `Could not refresh models: ${error instanceof Error ? error.message : String(error)}`, "warning");
		}
		const modelRefs = [...new Set(ctx.modelRegistry.getAvailable().map((model) => `${model.provider}/${model.id}`))].sort();
		await runProfileConfigurator({
			agentDir: getAgentDir(),
			...(ctx.isProjectTrusted() ? { projectDir: join(ctx.cwd, CONFIG_DIR_NAME), cwd: ctx.cwd, configDirName: CONFIG_DIR_NAME } : {}),
			currentModel: ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
			currentThinking: pi.getThinkingLevel() as ThinkingLevel,
			getCurrentSession: () => ({
				model: ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
				thinking: pi.getThinkingLevel() as ThinkingLevel,
			}),
			getThinkingLevels: (ref) => {
				const slash = ref.indexOf("/");
				if (slash <= 0 || slash === ref.length - 1) return ["off"];
				const model = ctx.modelRegistry.find(ref.slice(0, slash), ref.slice(slash + 1));
				return model ? supportedThinkingLevels(model) : ["off"];
			},
			modelRefs,
			quickApply: () => interactivePick(ctx),
			getEffectiveConfig: () => {
				const effective = loadConfigWithSources(ctx.cwd, getAgentDir(), ctx.isProjectTrusted(), CONFIG_DIR_NAME);
				return {
					config: effective.config,
					source: resolveConfigPaths(ctx.cwd, getAgentDir(), ctx.isProjectTrusted(), CONFIG_DIR_NAME).join(" → "),
					profileSources: effective.profileSources,
				};
			},
			ui: {
				select: (title, options, initialSelectedValue) => selectTuiOption(ctx, title, options, {
					cancelAction: options.includes("Done") ? "cancel" : "back",
					...(initialSelectedValue ? { initialSelectedValue } : {}),
				}),
				input: (title, placeholder) => ctx.ui.input(title, placeholder),
				confirm: (title, message) => ctx.ui.confirm(title, message),
				pickModel: async (title, current, refs) => {
					const providers = [...new Set(refs.map((ref) => ref.slice(0, ref.indexOf("/"))).filter(Boolean))].sort();
					if (providers.length === 0) {
						report(ctx, "No authenticated models are available", "warning");
						return undefined;
					}
					const currentProvider = current?.slice(0, current.indexOf("/"));
					const providerOptions = providers.map((provider) => {
						const count = refs.filter((ref) => ref.startsWith(`${provider}/`)).length;
						return `${provider} (${count})${provider === currentProvider ? " [current]" : ""}`;
					});
					const providerChoice = await selectTuiOption(ctx, `${title}: provider`, providerOptions, {
						cancelAction: "back",
						initialSelectedValue: providerOptions.find((option) => option.endsWith("[current]")),
					});
					const providerIndex = providerChoice ? providerOptions.indexOf(providerChoice) : -1;
					if (providerIndex < 0) return undefined;
					const provider = providers[providerIndex]!;
					const providerRefs = refs.filter((ref) => ref.startsWith(`${provider}/`));
					const items = providerRefs.map((ref) => {
						const modelId = ref.slice(provider.length + 1);
						const model = ctx.modelRegistry.find(provider, modelId);
						const currentMark = ref === current ? " [current]" : "";
						const name =
							model && typeof model.name === "string" && model.name !== modelId ? model.name : undefined;
						return {
							value: ref,
							label: `${ref}${currentMark}`,
							searchText: `${modelId} ${provider} ${ref}${name ? ` ${name}` : ""}`,
						};
					});
					return selectSearchableOption(ctx, `${title}: ${provider}`, items, {
						cancelAction: "back",
						initialSelectedValue: current && current.startsWith(`${provider}/`) ? current : undefined,
					});
				},
				reorderProfiles: (profiles) => ctx.ui.custom<ModelProfile[] | undefined>((tui, theme, keybindings, done) =>
					new ProfileOrderComponent({
						profiles,
						theme,
						keybindings,
						done,
						requestRender: () => tui.requestRender(),
					}),
				),
				notify: (message, level) => ctx.ui.notify(message, level),
			},
		});
	}

	async function dispatchHotkey(
		ctx: ExtensionContext,
		hotkey: string,
		fallbacks: readonly string[] = [],
	): Promise<void> {
		const { config: latest, warnings } = load(ctx);
		for (const warning of warnings) report(ctx, warning, "warning");
		for (const candidate of [hotkey, ...fallbacks]) {
			if (latest.openHotkey === candidate) {
				await interactivePick(ctx);
				return;
			}
			const target = findProfileByHotkey(latest.profiles, candidate);
			if (target) {
				await runApply(ctx, target, "session");
				return;
			}
		}
		report(ctx, `Hotkey ${hotkey} is no longer bound in terrific.json`, "warning");
	}

	function registerHotkey(hotkey: string, description: string, fallbacks: readonly string[] = []): void {
		if (registeredHotkeys.has(hotkey)) return;
		registeredHotkeys.add(hotkey);
		pi.registerShortcut(hotkey as Parameters<ExtensionAPI["registerShortcut"]>[0], {
			description,
			handler: async (shortcutCtx) => dispatchHotkey(shortcutCtx, hotkey, fallbacks),
		});
	}

	async function ensureHotkeys(ctx: ExtensionContext): Promise<void> {
		const { config } = load(ctx);

		const openHotkey = config.openHotkey;
		if (openHotkey) {
			registerHotkey(openHotkey, "model-profile: open picker");
			if (platform === "darwin" && openHotkey === "ctrl+alt+l") {
				registerHotkey("ctrl+shift+l", "model-profile: open picker (macOS)", [openHotkey]);
			}
		}

		for (let digit = 1; digit <= 9; digit += 1) {
			const hotkey = `alt+${digit}`;
			registerHotkey(hotkey, `model-profile: profile ${digit}`);
			if (platform === "darwin") {
				registerHotkey(`ctrl+${digit}`, `model-profile: profile ${digit} (macOS)`, [hotkey]);
			}
		}

		for (const profile of config.profiles) {
			const hotkey = profile.hotkey;
			if (!hotkey) continue;
			if (registeredHotkeys.has(hotkey)) {
				if (openHotkey === hotkey || config.profiles.some((p) => p.id !== profile.id && p.hotkey === hotkey)) {
					report(
						ctx,
						`model-profile: hotkey ${hotkey} is assigned more than once; profile ${profile.id} (${profile.alias}) skipped. Fix terrific.json.`,
						"warning",
					);
				}
				continue;
			}
			registerHotkey(hotkey, `model-profile: ${profile.id}`);
		}
	}

	pi.registerCommand("profile", {
		description:
			"Manage or switch model+thinking profiles. /profile [list|status|startup| <id|alias> [session|global]]",
		getArgumentCompletions(prefix) {
			const query = prefix.trimStart().toLowerCase();
			return ["list", "status", "help", "startup", "startup on", "startup off"]
				.filter((value) => value.startsWith(query))
				.map((value) => ({ value, label: value }));
		},
		handler: async (args, ctx) => {
			const { config, warnings } = load(ctx);
			for (const warning of warnings) report(ctx, warning, "warning");
			await ensureHotkeys(ctx);

			const parsed = parseArgs(args);
			if (parsed.error) {
				report(ctx, parsed.error, "error");
				return;
			}

			const thinking = pi.getThinkingLevel() as ThinkingLevel;
			const matched = findMatchingProfile(
				config.profiles,
				ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined,
				thinking,
			);

			if (parsed.cmd === "help") {
				report(
					ctx,
					[
						"Usage:",
						"  /profile                      open manager (Quick apply / Create / Edit / startup)",
						"  /profile list                 list profiles",
						"  /profile status               current match + startup flag",
						"  /profile startup [on|off]     cold-start /new short-list picker",
						"  /profile <id|alias>           session apply (e.g. 1 or default)",
						"  /profile <id|alias> session|global",
						platform === "darwin"
							? "  ctrl+N                       jump to profile N on macOS (alt+N remains registered)"
							: "  alt+N                        jump to profile N (session-only)",
						platform === "darwin"
							? "  ctrl+shift+l                 opens the picker on macOS when openHotkey uses its default"
							: "  openHotkey (default ctrl+alt+l) opens the picker",
						"",
						"Session apply restores settings.json defaults after switch (pi setModel persists otherwise).",
						"Global apply keeps the new defaults.",
						"Official /model and Ctrl+P still update global defaults — use /profile for session-only.",
						"Config: ~/.pi/agent/terrific.json → modelProfile.",
						platform === "darwin"
							? "Profile targets update immediately; macOS Ctrl+1..9 aliases avoid terminal Option-key text mappings; custom bindings require /reload."
							: "Profile targets and the default alt+1..9 bindings update immediately from terrific.json; custom bindings require /reload.",
					].join("\n"),
				);
				return;
			}

			if (parsed.cmd === "list") {
				report(ctx, formatList(config.profiles, matched?.id, config.startup));
				return;
			}

			if (parsed.cmd === "status") {
				report(
					ctx,
					formatStatus(config.profiles, ctx, thinking, config.startup, config.startupScope),
				);
				return;
			}

			if (parsed.cmd === "startup") {
				if (parsed.startupValue === undefined) {
					report(
						ctx,
						`Startup picker is ${config.startup ? "on" : "off"} (preferred scope: ${config.startupScope}). Use /profile startup on|off`,
					);
					return;
				}
				const written = patchModelProfileSection(
					{ startup: parsed.startupValue },
					getAgentDir(),
				);
				if (!written.ok) {
					report(ctx, `Failed to update terrific.json: ${written.error}`, "error");
					return;
				}
				report(ctx, `Startup picker ${parsed.startupValue ? "enabled" : "disabled"} (${written.path})`);
				return;
			}

			if (parsed.id) {
				const profile = findProfile(config.profiles, parsed.id);
				if (!profile) {
					report(ctx, `Unknown profile "${parsed.id}" (id or alias). Try /profile list`, "error");
					return;
				}
				const scope = parsed.scope ?? "session";
				await runApply(ctx, profile, scope);
				return;
			}

			if (ctx.hasUI && ctx.mode === "tui") await runProfileManager(ctx);
			else await interactivePick(ctx);
		},
	});

	pi.on("session_shutdown", async (event, ctx) => {
		if (event.reason !== "new" || !ctx.model || !load(ctx).config.startup) return;
		const selection = {
			model: { provider: ctx.model.provider, id: ctx.model.id },
			thinking: pi.getThinkingLevel() as ThinkingLevel,
		};
		rememberPendingNewSelection(event.targetSessionFile, selection);
		pi.appendEntry(CURRENT_SESSION_ENTRY, selection);
	});

	pi.on("session_start", async (event: SessionStartEvent, ctx) => {
		const { config, warnings } = load(ctx);
		for (const warning of warnings) report(ctx, warning, "warning");
		await ensureHotkeys(ctx);

		const previous = event.reason === "new"
			? takePendingNewSelection(ctx.sessionManager.getSessionFile())
				?? readPreviousSessionSelection(event.previousSessionFile)
			: undefined;
		const startup = await withSuppressedDefaultsTip(() =>
			runStartupPicker({
				reason: event.reason,
				hasUI: ctx.hasUI && ctx.mode === "tui",
				config,
				deps: makeDeps(pi, ctx),
				currentModel: previous?.model ?? (ctx.model
					? { provider: ctx.model.provider, id: ctx.model.id }
					: null),
				currentThinking: previous?.thinking ?? (pi.getThinkingLevel() as ThinkingLevel),
				getAvailable: () =>
					ctx.modelRegistry.getAvailable().map((m) => ({
						provider: m.provider,
						id: m.id,
						name: typeof m.name === "string" ? m.name : undefined,
						reasoning: Boolean(m.reasoning),
						thinkingLevelMap: m.thinkingLevelMap,
					})),
				disableStartup: () => {
					const written = patchModelProfileSection({ startup: false }, getAgentDir());
					if (!written.ok) {
						report(ctx, `Failed to disable startup picker: ${written.error}`, "error");
						return false;
					}
					report(ctx, `Startup picker disabled for future sessions (${written.path})`);
					return true;
				},
				ui: {
					select: (title, options, initialSelectedValue) => selectTuiOption(ctx, title, options, {
						cancelAction: "back",
						...(initialSelectedValue ? { initialSelectedValue } : {}),
					}),
					selectStartup: (title, options) => selectStartupOption(ctx, title, options),
					selectScope: (title, options) => selectScopeOption(ctx, title, options),
					selectSearchable: (title, items, settings) =>
						selectSearchableOption(ctx, title, items, settings),
				},
			}),
		);

		if (startup.action === "skipped") return;
		if (startup.action === "cancelled") {
			if (startup.reason.startsWith("No API key")) {
				report(ctx, startup.reason, "error");
			}
			return;
		}

		if (startup.source !== "profile") {
			report(ctx, formatManualApplyMessage(startup), manualResultLevel(startup));
			return;
		}

		if (!startup.result.ok) {
			report(ctx, startup.result.reason, "error");
			return;
		}
		report(ctx, formatApplySuccess(startup.result), applyResultLevel(startup.result));
	});

	// Official /model, Ctrl+P, Shift+Tab: pi persists defaults — surface a clear tip.
	// Our own /profile and startup applies suppress this tip.
	pi.on("model_select", async (event, ctx) => {
		if (suppressDefaultsTip > 0) return;
		if (event.source === "restore") return;
		const detail = `${event.model.provider}/${event.model.id}`;
		const kind = event.source === "cycle" ? "cycle" : "model";
		report(ctx, formatOfficialDefaultsTip(kind, detail), "warning");
	});
	pi.on("thinking_level_select", async (event, ctx) => {
		if (suppressDefaultsTip > 0) return;
		report(ctx, formatOfficialDefaultsTip("thinking", String(event.level)), "warning");
	});
}

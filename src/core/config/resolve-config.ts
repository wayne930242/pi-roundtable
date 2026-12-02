import { tmpdir } from "node:os";
import { join } from "node:path";
import { CATALOG, type Hex } from "../../characters/index.ts";
import { ConfigError } from "../domain/errors.ts";
import { type ModelRef, parseModelRef } from "../domain/models.ts";
import { runnerSettings } from "../runner/settings.ts";
import { PRIMARY_CHARS } from "../runtime/interim-text.ts";
import { accessOf } from "./access.ts";
import { liftAdapters, resolvedDiscord } from "./adapters.ts";
import {
	checkAgentGuild,
	checkAgentServerOff,
	checkAgentTeamKeys,
} from "./agent-team.ts";
import type { ResolvedConfig, RoundtableConfig } from "./config.ts";
import { configSchema, DRAIN_LIMIT_MS } from "./config-schema.ts";
import { helpersOf } from "./helpers.ts";
import { limitsOf } from "./limits.ts";
import { opsOf, opsOfPlace } from "./ops.ts";
import { presetValues } from "./preset.ts";
import { profileRulesOf } from "./profiles.ts";
import { routingOf } from "./routing.ts";
import { teamOf } from "./team.ts";

/** Logged once when the top-level `ops` is set: it is an alias of the `ops` place. */
export const OPS_DEPRECATION =
	"`ops` is an alias of `routing.places.ops` since 0.27 and goes away in 1.0; move it there";

/** Logged once when `avatar` is set: agents are composed characters and no picture is drawn from it. */
export const AVATAR_DEPRECATION =
	"agents are composed characters since 0.23; `avatar` is ignored";

function modelOf(value: string, path: string): ModelRef {
	const parsed = parseModelRef(value);
	if (!parsed)
		throw new ConfigError(
			`config ${path}: expected <provider>/<id>, got ${JSON.stringify(value)}. Write it like anthropic/claude-sonnet-5-5.`,
		);
	return parsed;
}

/** The skin tones the configuration chose, or the package's own. */
function skinsOf(skins: readonly string[] | undefined): readonly Hex[] {
	return (skins as readonly Hex[] | undefined) ?? CATALOG.skins;
}

/** The configuration checked against its schema, defaults filled; throws a ConfigError naming the key and the fix. */
export function resolveConfig(input: unknown): ResolvedConfig {
	const config = configSchema.check(
		liftAdapters(input),
		"",
	) as RoundtableConfig;
	const name = config.name ?? "Roundtable";
	const model = modelOf(config.model, "model");
	const thinking = config.thinking ?? "medium";
	const { discord, http } = config;
	const agentServer = config.agentServer !== false;
	if (!agentServer) checkAgentServerOff(config);
	// Whether the agents have Discord channels: with `discord.guild`, else they live in the app's rooms.
	const agentGuild = checkAgentGuild(config, agentServer);
	checkAgentTeamKeys(config, agentGuild);
	const slug =
		discord?.rootCommand ?? name.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
	const routing = routingOf(config.routing, {
		withDiscord: agentGuild,
		agentServer:
			agentServer && (agentGuild || (config.agents?.length ?? 0) > 0),
		topLevelOps: config.ops !== undefined,
	});
	const ops = opsOf(config.ops, agentGuild) ?? opsOfPlace(routing?.places.ops);
	const access = accessOf(config, discord !== undefined);
	const { primaryOwner } = access;
	const { imageTool, toolTiers, preset } = presetValues(config);
	return {
		name,
		slug,
		...(preset ? { preset } : {}),
		...access,
		profiles: profileRulesOf(config.profiles),
		deprecations: [
			...access.deprecations,
			...(config.avatar ? [AVATAR_DEPRECATION] : []),
			...(config.ops ? [OPS_DEPRECATION] : []),
		],
		owner: {
			id: primaryOwner.id,
			name: primaryOwner.name,
			pronouns: primaryOwner.pronouns,
		},
		...(discord ? { discord: resolvedDiscord(discord, slug) } : {}),
		databaseUrl: config.database.url,
		dataDir: config.dataDir,
		attachments: config.attachments?.retention
			? { retention: config.attachments.retention }
			: {},
		conversations: {
			keepDays: { ...config.conversations?.keepDays },
			...(config.conversations?.keep
				? { keep: config.conversations.keep }
				: {}),
		},
		agentDir: config.agentDir ?? `${config.dataDir}/pi`,
		model,
		thinking,
		judge: {
			model: config.judge?.model
				? modelOf(config.judge.model, "judge.model")
				: model,
			threshold: config.judge?.threshold ?? 0.6,
		},
		...(config.effortPolicy ? { effortPolicy: config.effortPolicy } : {}),
		delegation: {
			model: config.delegation?.model
				? modelOf(config.delegation.model, "delegation.model")
				: model,
			thinking: config.delegation?.thinking ?? "medium",
		},
		locale: config.locale ?? "en",
		timeZone: config.timeZone ?? "UTC",
		speakers: {
			...(config.speakers?.admins ? { admins: config.speakers.admins } : {}),
			...(config.speakers?.members ? { members: config.speakers.members } : {}),
		},
		background: { perPrincipal: { ...config.background?.perPrincipal } },
		imageTool,
		...(config.runner ? { runner: runnerSettings(config.runner) } : {}),
		toolTiers,
		prompts: config.prompts ?? {},
		agents: config.agents ?? [],
		agentServer:
			agentServer && (agentGuild || (config.agents?.length ?? 0) > 0),
		agentTools:
			typeof config.agentServer === "object"
				? config.agentServer.tools
				: "full",
		...(!agentGuild && config.agents?.[0]
			? { coordinator: config.coordinator ?? config.agents[0].name }
			: {}),
		team: teamOf(config.team),
		characters: {
			skins: skinsOf(config.characters?.skins),
			refreshAvatars: config.characters?.refreshAvatars ?? false,
		},
		...(http
			? {
					http: {
						...(http.publicUrl ? { publicUrl: http.publicUrl } : {}),
						port: http.port ?? 3000,
						...(http.hostname ? { hostname: http.hostname } : {}),
						...(http.socketPath ? { socketPath: http.socketPath } : {}),
						...(http.socketMode === undefined
							? {}
							: { socketMode: http.socketMode }),
					},
				}
			: {}),
		...(config.avatar ? { avatar: config.avatar } : {}),
		workDir: config.workDir ?? `${config.dataDir}/work`,
		scratchDir: config.scratchDir ?? join(tmpdir(), `${slug}-scratch`),
		// Without Discord and without agents there is no one to carry skills, so the addon is off.
		skills: agentServer
			? (config.skills ?? (discord || config.agents?.length ? {} : false))
			: false,
		memory: config.memory ?? true,
		...(ops ? { ops } : {}),
		opsKey: config.ops ? "ops" : "routing.places.ops",
		...(routing ? { routing } : {}),
		helpers: agentServer ? helpersOf(config.helpers) : false,
		drainMs: (config.drainSeconds ?? DRAIN_LIMIT_MS / 1_000) * 1_000,
		...limitsOf(config),
		interimText: config.interimText ?? "on",
		interimPrimaryChars: config.interimPrimaryChars ?? PRIMARY_CHARS,
		plugins: config.plugins ?? [],
	};
}

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISCORD, type DiscordServices } from "../builtin/discord.ts";
import type { RoundtableConfig } from "../config/config.ts";
import type { ChannelClaim, InboundMessage } from "../contract/channels.ts";
import type { ChatSurface } from "../contract/surface.ts";
import { discordPlaceProvider } from "../discord/agent-places.ts";
import { discord as discordAdapter } from "../discord/discord-adapter.ts";
import { silentLogger } from "../kernel/log.ts";
import type { RoundtablePlugin } from "../plugin-api/plugin.ts";
import {
	AGENT_INBOX,
	AGENTS,
	BACKGROUND_TURNS,
	DELEGATION,
	MEMORY,
	SCHEDULES,
	SKILLS,
} from "../plugin-api/services.ts";
import { describeDb, testDatabaseUrl } from "../testing/database.ts";
import { defineRoundtable } from "./define-roundtable.ts";
import { Roundtable } from "./host.ts";

const dataDir = mkdtempSync(join(tmpdir(), "roundtable-host-"));

const config = {
	owner: { id: "100000000000000001", name: "Ada" },
	discord: {
		token: "token",
		guild: "900000000000000001",
		entryChannel: "900000000000000002",
	},
	database: { url: testDatabaseUrl },
	dataDir,
	model: "anthropic/claude-sonnet-5-5",
	http: {
		publicUrl: "https://bot.example.com",
		socketPath: join(dataDir, "public.sock"),
	},
	agents: [
		{
			name: "librarian",
			displayName: "Librarian",
			prompt: "You keep the reading list.",
			avatarPrompt: "A calm librarian",
		},
	],
} satisfies RoundtableConfig;

/** A Discord that connects to nothing, standing in for the built-in plugin that does. */
function quietDiscord(
	seen: {
		created: string[];
		dashboards: number;
		deliver?: (message: InboundMessage) => void;
	} = { created: [], dashboards: 0 },
	/** The agent guild: with one, the stand-in contributes Discord's place provider, as the built-in plugin does; `false` leaves the host's Discord without one. */
	guild: string | false = config.discord.guild,
): RoundtablePlugin {
	const surface: ChatSurface = {
		surface: "discord",
		start: async (deliver) => {
			seen.deliver = deliver;
		},
		sendReply: async () => undefined,
		startTyping: () => () => undefined,
		showStop: () => () => undefined,
	};
	return {
		name: "quiet-discord",
		provides: [DISCORD],
		replaces: [DISCORD],
		setup: ({ services }) => {
			// SAFETY: the built-in plugins after it hand these to the team and the tools, which read them only when a turn or a command runs.
			const agentChannels = () => ({
				post: async () => undefined,
				createChannel: async (name: string) => {
					seen.created.push(name);
					return "900000000000000010";
				},
				placeIn: async () => false,
				layout: async () => [],
				arrange: async () => undefined,
				setTopic: async () => undefined,
				removeWebhook: async () => undefined,
				exists: async () => true,
				read: async () => [],
			});
			const connection = {
				agentChannels,
				agentDashboard: () => ({
					show: async () => {
						seen.dashboards += 1;
					},
				}),
				onChannelDeleted: () => undefined,
				ownerChannel: async () => "discord:owner",
				ownerOperations: () => ({}),
			};
			services.provide(DISCORD, {
				connection,
				commands: { add: () => undefined },
				threads: { open: async () => undefined, sweep: async () => undefined },
				guard: {},
			} as unknown as DiscordServices);
			return {
				surfaces: [surface],
				places:
					guild !== false
						? [
								discordPlaceProvider({
									guild,
									// SAFETY: the provider is read for keys; nothing asks the channels.
									connection: connection as never,
									logger: silentLogger(),
								}),
							]
						: [],
			};
		},
	};
}

/** A runtime that answers nothing, so the agent server builds no Pi session. */
const quietRuntime: RoundtablePlugin = {
	name: "quiet-runtime",
	providers: {
		runtime: () => ({
			runTurn: async () => ({ ok: true, text: "" }),
			steer: async () => false,
			stop: () => false,
			startFresh: async () => undefined,
			deleteConversation: async () => undefined,
			pendingConfirmation: () => undefined,
			heldActions: async () => undefined,
			recentTranscript: async () => [],
		}),
	},
	setup: () => ({}),
};

let roundtable: Roundtable | undefined;
afterEach(async () => {
	await roundtable?.shutdown("test");
	roundtable = undefined;
});

/** The default delegation worker reads pi-web-access, which a checkout has and the exported package does not list. */
function hasWebAccess(): boolean {
	try {
		import.meta.resolve("pi-web-access/package.json");
		return true;
	} catch {
		return false;
	}
}

// Runs against a real PostgreSQL, only when ROUNDTABLE_TEST_DATABASE_URL is set and the delegation worker can load.
(hasWebAccess() ? describeDb : describe.skip)(
	"a host built by defineRoundtable",
	() => {
		test("boots over PostgreSQL with the built-in plugins, Discord replaced, and every service reads through its key", async () => {
			const seen: Record<string, unknown> = {};
			const probe: RoundtablePlugin = {
				name: "probe",
				setup: async ({ services }) => {
					const schedules = services.get(SCHEDULES);
					const agents = services.get(AGENTS);
					seen.schedules = await schedules.all();
					seen.memory = await services.get(MEMORY).forSpeaker("1").list();
					seen.agents = agents.directory.agents();
					seen.skills = services
						.get(SKILLS)
						.catalog()
						.map((skill) => skill.name);
					seen.inbox = typeof services.get(AGENT_INBOX).deliver;
					seen.background = typeof services.get(BACKGROUND_TURNS).runScheduled;
					seen.delegation = services.get(DELEGATION).runningChannels();
					seen.team = agents.team.guildId;
					return { services: [{ name: "probe" }] };
				},
			};
			const { options, plugins } = await defineRoundtable(
				{ ...config, plugins: [quietDiscord(), quietRuntime, probe] },
				{ logger: silentLogger() },
			);
			roundtable = new Roundtable(options, plugins);
			await roundtable.run();
			expect(seen).toMatchObject({
				schedules: expect.any(Array),
				memory: expect.any(Array),
				agents: expect.any(Array),
				skills: expect.arrayContaining(["writing-skills"]),
				inbox: "function",
				background: "function",
				delegation: [],
				team: config.discord.guild,
			});
			expect(await roundtable.shutdown("test")).toBe(0);
		});

		test("boots with Discord configured and no agents to seed", async () => {
			for (const agents of [undefined, []]) {
				const { agents: _, ...rest } = config;
				const { options, plugins } = await defineRoundtable(
					{
						...rest,
						...(agents ? { agents } : {}),
						plugins: [quietDiscord(), quietRuntime],
					},
					{ logger: silentLogger() },
				);
				roundtable = new Roundtable(options, plugins);
				await roundtable.run();
				expect(await roundtable.shutdown("test")).toBe(0);
				roundtable = undefined;
			}
		});

		test("agentServer: false creates no dashboard or agent channel, provides no agent service, and leaves guild messages to the plugins' claims", async () => {
			const { agents: _agents, http: _http, ...rest } = config;
			const guild = config.discord.guild;
			const message: InboundMessage = {
				channel: "discord:900000000000000020",
				messageId: "m1",
				authorId: "100000000000000001",
				authorName: "Ada",
				authorIsBot: false,
				isDirect: false,
				space: guild,
				mentionsBot: true,
				repliesToBot: false,
				text: "hello",
				attachments: [],
			};
			const run = async (extra: Partial<RoundtableConfig>) => {
				const seen = {
					created: [] as string[],
					dashboards: 0,
					deliver: undefined as ((m: InboundMessage) => void) | undefined,
				};
				const admitted: string[] = [];
				let agents: unknown;
				const guest: RoundtablePlugin = {
					name: "guest-claim",
					setup: ({ services }) => {
						agents = services.find(AGENTS);
						return {
							channels: [
								{
									name: "guest-claim",
									priority: 5,
									owns: (_channel, space) => space === guild,
									admit: (inbound) => {
										admitted.push(inbound.text);
										return undefined;
									},
									startFresh: async () => "",
								},
							],
						};
					},
				};
				const { options, plugins } = await defineRoundtable(
					{
						...rest,
						...extra,
						plugins: [quietDiscord(seen), quietRuntime, guest],
					},
					{ logger: silentLogger() },
				);
				const claims: string[] = [];
				const watched = plugins.map((plugin) => {
					const { setup } = plugin;
					if (!setup) return plugin;
					return {
						...plugin,
						setup: async (context: Parameters<typeof setup>[0]) => {
							const contribution = await setup(context);
							for (const claim of contribution?.channels ?? [])
								claims.push(claim.name);
							return contribution;
						},
					};
				});
				roundtable = new Roundtable(options, watched);
				await roundtable.run();
				seen.deliver?.(message);
				await new Promise((resolve) => setTimeout(resolve, 200));
				const provided = agents !== undefined;
				await roundtable.shutdown("test");
				roundtable = undefined;
				return { seen, admitted, provided, claims };
			};
			const off = await run({
				agentServer: false,
				discord: { token: "token", guild },
			});
			expect(off.seen.created).toEqual([]);
			expect(off.seen.dashboards).toBe(0);
			expect(off.provided).toBe(false);
			expect(off.claims).not.toContain("agent-server");
			expect(off.admitted).toEqual(["hello"]);
			// Left out, the agent server and its claim are there.
			const on = await run({
				agents: [
					{
						name: "librarian",
						displayName: "Librarian",
						prompt: "You keep the reading list.",
					},
				],
				http: config.http,
			});
			expect(on.provided).toBe(true);
			expect(on.claims).toContain("agent-server");
		});

		test("agentServer: false stops startup for a plugin that needs the agent server, saying so", async () => {
			const { agents: _agents, http: _http, ...rest } = config;
			const needy: RoundtablePlugin = {
				name: "needs-agents",
				requires: [AGENTS],
				setup: () => ({}),
			};
			const { options, plugins } = await defineRoundtable(
				{
					...rest,
					agentServer: false,
					discord: { token: "token", guild: config.discord.guild },
					plugins: [quietDiscord(), quietRuntime, needy],
				},
				{ logger: silentLogger() },
			);
			roundtable = new Roundtable(options, plugins);
			await expect(roundtable.run()).rejects.toThrow("agentServer: false");
			roundtable = undefined;
		});

		test("refuses to start when a replacement DISCORD leaves the agent guild without a place provider, naming the guild and the helper to spread", async () => {
			const { options, plugins } = await defineRoundtable(
				{ ...config, plugins: [quietDiscord(undefined, false), quietRuntime] },
				{ logger: silentLogger() },
			);
			roundtable = new Roundtable(options, plugins);
			await expect(roundtable.run()).rejects.toThrow(
				`the agent guild ${config.discord.guild} has Discord channels for the agents, but no plugin contributes the place provider of the "discord" surface, so the team cannot read them. A plugin that replaces DISCORD must contribute Discord's side of the agent guild, the place provider with its tools and dashboard: spread discordAgentGuild(context, { guild, connection }) from pi-roundtable/discord into what its setup returns.`,
			);
			roundtable = undefined;
		});

		test("discord.agentMemory reaches the sessions the agent server hands the runtime", async () => {
			const memories: unknown[] = [];
			for (const [form, agentMemory] of [
				["key", "owners"],
				["adapter", "owners"],
				["key", undefined],
			] as const) {
				let current: { readonly agents?: { memory?: string } } | undefined;
				const spy: RoundtablePlugin = {
					...quietRuntime,
					providers: {
						runtime: (deps) => {
							current = deps;
							// SAFETY: the agent server builds no Pi session over this runtime, which answers nothing.
							return quietRuntime.providers?.runtime?.(deps) as never;
						},
					},
				};
				const { discord: _, ...rest } = config;
				const { options, plugins } = await defineRoundtable(
					{
						...rest,
						...(form === "key"
							? { discord: { ...config.discord, agentMemory } }
							: {
									adapters: [
										discordAdapter({ ...config.discord, agentMemory }),
									],
								}),
						plugins: [quietDiscord(), spy],
					},
					{ logger: silentLogger() },
				);
				roundtable = new Roundtable(options, plugins);
				await roundtable.run();
				memories.push(current?.agents?.memory);
				await roundtable.shutdown("test");
				roundtable = undefined;
			}
			expect(memories).toEqual(["owners", "owners", undefined]);
		});
		test("discord.agentSpeakers reaches the agent server's claim, from the key and from the adapter", async () => {
			const answers: (string | undefined)[] = [];
			for (const [form, agentSpeakers] of [
				["key", "owners"],
				["adapter", "owners"],
				["key", undefined],
			] as const) {
				let claim: ChannelClaim | undefined;
				const { discord: _, ...rest } = config;
				const { options, plugins } = await defineRoundtable(
					{
						...rest,
						...(form === "key"
							? { discord: { ...config.discord, agentSpeakers } }
							: {
									adapters: [
										discordAdapter({ ...config.discord, agentSpeakers }),
									],
								}),
						plugins: [quietDiscord(), quietRuntime],
					},
					{ logger: silentLogger() },
				);
				// Watch what the agent server's plugin hands the host.
				const watched = plugins.map((plugin) => {
					const { setup } = plugin;
					if (!setup) return plugin;
					return {
						...plugin,
						setup: async (context: Parameters<typeof setup>[0]) => {
							const contribution = await setup(context);
							const found = contribution?.channels?.find(
								(c) => c.name === "agent-server",
							);
							if (found) claim = found;
							return contribution;
						},
					};
				});
				roundtable = new Roundtable(options, watched);
				await roundtable.run();
				if (!claim) throw new Error("the agent server claimed no channel");
				const channel = "discord:900000000000000010" as const;
				const say = (authorId: string, tier: "owner" | "admin") =>
					claim?.admit({
						channel,
						messageId: "m1",
						authorId,
						authorName: "Bo",
						authorIsBot: false,
						isDirect: false,
						space: config.discord.guild,
						mentionsBot: false,
						repliesToBot: false,
						text: "hello",
						attachments: [],
						speaker: {
							id: authorId,
							name: "Bo",
							tier,
							principalId: `p_${authorId}`,
						},
					});
				// The team starts in the background: the owner is answered once the agent's channel is its own.
				for (
					let i = 0;
					i < 100 && say(config.owner.id, "owner")?.kind !== "turn";
					i++
				)
					await new Promise((resolve) => setTimeout(resolve, 50));
				expect(say(config.owner.id, "owner")?.kind).toBe("turn");
				const admission = say("100000000000000002", "admin");
				answers.push(admission?.kind);
				await roundtable.shutdown("test");
				roundtable = undefined;
			}
			expect(answers).toEqual([undefined, undefined, "turn"]);
		});
	},
);

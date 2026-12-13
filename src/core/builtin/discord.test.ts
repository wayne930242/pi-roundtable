import { expect, jest, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Interaction, REST } from "discord.js";
import {
	checkAgentGuild,
	ENTRY_CHANNEL_WITHOUT_GUILD,
} from "../config/agent-team.ts";
import type { ConversationPort } from "../contract/channels.ts";
import type { PlaceProvider } from "../contract/places.ts";
import type { ChatSurface } from "../contract/surface.ts";
import { discordAgentGuild } from "../discord/agent-guild.ts";
import type { ComposedCommands } from "../discord/compose-commands.ts";
import { DiscordSurface } from "../discord/discord-surface.ts";
import type {
	InteractionContribution,
	InteractionModule,
} from "../discord/interaction-module.ts";
import { fakeChannel } from "../discord/owner-cards-fixture.ts";
import { STOP_BUTTON_ID } from "../discord/stop-button.ts";
import { messages } from "../i18n/index.ts";
import { speakerPolicy } from "../identity/speakers.ts";
import { PluginError } from "../kernel/errors.ts";
import { silentLogger } from "../kernel/log.ts";
import type { PluginContext } from "../plugin-api/plugin.ts";
import { IDENTITY, THREADS } from "../plugin-api/services.ts";
import { DiscordEmulator } from "../testing/discord-api-emulator.ts";
import { mapIdentity } from "../testing/map-identity.ts";
import type { DispatchThreads } from "../threads/dispatch-threads.ts";
import { DISCORD, type DiscordServices, discordPlugin } from "./discord.ts";

/** The host's dispatch threads, which the Discord plugin hands out as its own. */
const HOST_THREADS = {
	open: async () => undefined,
	sweep: async () => undefined,
} as unknown as DispatchThreads;

/** The services of a host that has the threads plugin and, when given, the identity service. */
const hostServices = (identity?: ReturnType<typeof mapIdentity>) => ({
	provide: () => undefined,
	find: (key: { id: string }) =>
		key.id === IDENTITY.id ? identity : undefined,
	get: (key: { id: string }) => {
		if (key.id === THREADS.id) return HOST_THREADS;
		throw new Error(`unexpected service ${key.id}`);
	},
});

const OPTIONS = {
	token: "token",
	ownerId: "1",
	ownerName: "Ada",
	speakers: speakerPolicy({ owners: ["1"] }),
	rootCommand: "bot",
};

/** The Discord plugin set up alone; `compose` runs its preflight, which hands the commands to its surface. */
async function setUp(
	conversations: Partial<ConversationPort> = {},
	options: {
		refusalHint?: string;
		channelContext?: false;
		formatting?: string | false;
	} = {},
	identity?: ReturnType<typeof mapIdentity>,
): Promise<{
	services: string[];
	surfaces: string[];
	surface: ChatSurface & {
		setCommands(composed: ComposedCommands): void;
	};
	provided: DiscordServices;
	modules(): InteractionModule[];
	preflight(): Promise<void>;
}> {
	let provided: DiscordServices | undefined;
	const plugin = discordPlugin({
		...OPTIONS,
		dataDir: mkdtempSync(join(tmpdir(), "roundtable-discord-")),
		...options,
	});
	const contribution = await plugin.setup({
		logger: silentLogger(),
		queue: {},
		conversations,
		services: {
			...hostServices(identity),
			provide: (key: { id: string }, value: DiscordServices) => {
				if (key.id === DISCORD.id) provided = value;
			},
		},
	} as unknown as PluginContext);
	if (!provided) throw new Error("the discord plugin provided no DISCORD");
	const surface = contribution.surfaces?.[0] as ChatSurface & {
		setCommands(composed: ComposedCommands): void;
	};
	let composed: ComposedCommands | undefined;
	surface.setCommands = (given) => {
		composed = given;
	};
	return {
		services: (contribution.services ?? []).map(({ name }) => name),
		surfaces: (contribution.surfaces ?? []).map(({ surface }) => surface),
		surface,
		provided,
		modules: () => composed?.modules ?? [],
		preflight: async () => plugin.preflight?.(),
	};
}

test("the plugin contributes the Discord surface, which hosts dispatch threads, and no threads service of its own", async () => {
	const { services, surfaces, surface } = await setUp();
	expect(surfaces).toEqual(["discord"]);
	expect(services).toEqual(["card-copies"]);
	expect(typeof surface.threads?.open).toBe("function");
	expect(typeof surface.threads?.send).toBe("function");
});

test("the Discord surface tells the model that tables do not render, unless the host says otherwise", async () => {
	const told = (await setUp()).surface.formatting;
	expect(told).toContain("Discord");
	expect(told).toContain("except tables");
	expect(told).toContain("2,000");
	expect(told?.length).toBeLessThan(400);
	expect(
		(await setUp({}, { formatting: "Only haiku." })).surface.formatting,
	).toBe("Only haiku.");
	expect(
		(await setUp({}, { formatting: false })).surface.formatting,
	).toBeUndefined();
});

test("a Discord formatting text with nothing in it is refused, not read as none", async () => {
	await expect(setUp({}, { formatting: "  " })).rejects.toThrow(
		"formatting is empty",
	);
});

test("an attachment read cap outside 1 byte to 100 MiB is refused, as the config file refuses it", () => {
	for (const maxBytes of [0, -1, 1.5, Number.NaN, 100 * 1024 * 1024 + 1])
		expect(() =>
			discordPlugin({
				...OPTIONS,
				dataDir: "/nowhere",
				attachmentRead: { maxBytes },
			}),
		).toThrow("discord.attachmentRead.maxBytes");
	expect(() =>
		discordPlugin({
			...OPTIONS,
			dataDir: "/nowhere",
			attachmentRead: { maxBytes: 100 * 1024 * 1024 },
		}),
	).not.toThrow();
});

test("the Discord surface hands out the owner's cards for its channels", async () => {
	const { surface } = await setUp();
	expect(typeof surface.prompts?.("discord:555")?.confirm).toBe("function");
});

test("the plugin provides the connection, the registrar, the guard and the threads, and no cards", async () => {
	const { provided } = await setUp();
	expect(Object.keys(provided).sort()).toEqual([
		"channelContext",
		"commands",
		"connection",
		"guard",
		"poster",
		"readAttachment",
		"threads",
	]);
	// The host's instance, so a plugin that reads either service sees the same threads.
	expect(provided.threads).toBe(HOST_THREADS);
	expect(provided.guard.root).toBe("bot");
	expect(provided.guard.isOwner({ user: { id: "1" } })).toBe(true);
	expect(provided.guard.isOwner({ user: { id: "2" } })).toBe(false);
});

const ADDRESSED = {
	channel: "discord:77",
	messageId: "50",
	authorId: "1",
	authorName: "Ada",
	authorIsBot: false,
	isDirect: false,
	space: "g1",
	mentionsBot: true,
	repliesToBot: false,
	text: "hello",
	attachments: [],
} as const;

test("channel context fails open before the surface is connected, so the turn runs without it", async () => {
	const { provided } = await setUp();
	expect(
		await provided.channelContext({ ...ADDRESSED, attachments: [] }),
	).toBeUndefined();
});

test("channel context turned off reads nothing", async () => {
	const { provided } = await setUp({}, { channelContext: false });
	expect(
		await provided.channelContext({ ...ADDRESSED, attachments: [] }),
	).toBeUndefined();
});

test("with the identity service, the guard lets every owner use the owner's commands, and no member", async () => {
	const { provided } = await setUp(
		{},
		{},
		mapIdentity({ owners: ["1", "6"], members: { users: ["3"] } }),
	);
	expect(await provided.guard.allows({ user: { id: "1" } })).toBe(true);
	expect(await provided.guard.allows({ user: { id: "6" } })).toBe(true);
	expect(await provided.guard.allows({ user: { id: "3" } })).toBe(false);
	// The deprecated check stays the primary owner's.
	expect(provided.guard.isOwner({ user: { id: "6" } })).toBe(false);
	const alone = (await setUp()).provided.guard;
	expect(await alone.allows({ user: { id: "1" } })).toBe(true);
	expect(await alone.allows({ user: { id: "6" } })).toBe(false);
});

const module = (commands: string[] = []): InteractionModule => ({
	commands: () =>
		commands.map((name) => ({ name, description: name, type: 1 as const })),
	handle: async () => false,
});

test("commands added during setup are composed under the root in the preflight, after the plugin's own", async () => {
	const { provided, surface, preflight } = await setUp();
	let composed: ComposedCommands | undefined;
	surface.setCommands = (given) => {
		composed = given;
	};
	const add: InteractionContribution = {
		module: module(["roll"]),
		rootOptions: [{ type: 1, name: "help", description: "help" }],
	};
	provided.commands.add(add);
	await preflight();
	expect(composed?.commands.map((command) => command.name)).toEqual([
		"roll",
		"bot",
	]);
	// The owner's cards, the stop button and the agents' message cards answer first.
	expect(composed?.modules).toHaveLength(4);
	expect(composed?.modules[3]).toBe(add.module);
});

test("the preflight refuses a clash before any service starts, and a late add is refused", async () => {
	const { provided, preflight } = await setUp();
	provided.commands.add({ module: module(["roll"]) });
	provided.commands.add({ module: module(["roll"]) });
	await expect(preflight()).rejects.toThrow("/roll is registered twice");
	expect(() => provided.commands.add({ module: module(["late"]) })).toThrow(
		PluginError,
	);
});

test("a module that registers the root itself is refused in the preflight", async () => {
	const { provided, preflight } = await setUp();
	provided.commands.add({ module: module(["bot"]) });
	await expect(preflight()).rejects.toThrow(
		"/bot is composed from subcommands; a module may not register it",
	);
});

test("adding after the preflight names the fix", async () => {
	const { provided, preflight } = await setUp();
	await preflight();
	expect(() => provided.commands.add({ module: module() })).toThrow(
		"commands can be added only while plugins set up",
	);
});

test("the guard carries the refusal hint it was given", async () => {
	const { provided } = await setUp({}, { refusalHint: " Dice: /roll." });
	expect(provided.guard.refusalHint).toBe(" Dice: /roll.");
	expect((await setUp()).provided.guard.refusalHint).toBeUndefined();
});

/** A press of a button by a user in channel 555, recording how it was answered. */
function press(userId: string, customId: string, id = "panel") {
	const replies: string[] = [];
	const interaction = {
		isButton: () => true,
		customId,
		message: { id },
		user: { id: userId },
		channelId: "555",
		reply: async (answer: { content: string }) => {
			replies.push(answer.content);
		},
	} as unknown as Interaction;
	return { interaction, replies };
}

/** Whichever of the modules answers the interaction, as the surface asks them in order. */
async function answered(
	modules: InteractionModule[],
	interaction: Interaction,
): Promise<boolean> {
	for (const module of modules)
		if (await module.handle(interaction)) return true;
	return false;
}

test("the stop button core posts is answered by the Discord built-in, for the owner only", async () => {
	const stopped: string[] = [];
	const {
		modules: composedModules,
		preflight,
		surface,
	} = await setUp({
		stop: (channel) => {
			stopped.push(channel);
			return true;
		},
	});
	await preflight();
	const modules = composedModules();

	if (!(surface instanceof DiscordSurface)) throw new Error("missing surface");
	jest.useFakeTimers();
	try {
		surface.panels.show(
			"discord:555",
			{},
			async () => ({
				send: async () => ({
					id: "panel",
					edit: async () => {},
					delete: async () => {},
				}),
			}),
			() => {},
		);
		jest.advanceTimersByTime(5000);
		await Promise.resolve();
		await Promise.resolve();
		const stranger = press("2", STOP_BUTTON_ID);
		await answered(modules, stranger.interaction);
		expect(stranger.replies).toEqual([messages().stopOwnerOnly]);
		const stale = press("1", STOP_BUTTON_ID, "old");
		await answered(modules, stale.interaction);
		expect(stale.replies).toEqual([messages().stopIdle]);
		expect(stopped).toEqual([]);
		const owner = press("1", STOP_BUTTON_ID);
		expect(await answered(modules, owner.interaction)).toBe(true);
		expect(stopped).toEqual(["discord:555"]);
		expect(owner.replies).toEqual(["Stopped."]);

		const again = press("1", STOP_BUTTON_ID);
		await answered(modules, again.interaction);
		expect(again.replies).toEqual(["Nothing is running right now."]);

		expect(stopped).toHaveLength(1);
	} finally {
		surface.panels.close();
		jest.useRealTimers();
	}
});

test("another button is not the stop button's", async () => {
	const { modules: composedModules, preflight } = await setUp({
		stop: () => true,
	});
	await preflight();
	const modules = composedModules();
	const other = press("1", "somebody:else");
	expect(await answered(modules, other.interaction)).toBe(false);
	expect(other.replies).toEqual([]);
});

test("the open button of an agents' message card is answered by the Discord built-in", async () => {
	const { modules: composedModules, preflight } = await setUp({
		stop: () => true,
	});
	await preflight();
	const card = press("2", "roundtable:intercom:unknown");
	expect(await answered(composedModules(), card.interaction)).toBe(true);
	expect(card.replies).toEqual([messages().intercomGone]);
});

test("the copy text of a card is on disk once the host has stopped the plugin's services", async () => {
	const fake = fakeChannel();
	const spy = spyOn(DiscordSurface.prototype, "cardChannel").mockImplementation(
		fake.channel as never,
	);
	try {
		const dataDir = mkdtempSync(join(tmpdir(), "roundtable-discord-"));
		const plugin = discordPlugin({ ...OPTIONS, dataDir });
		const contribution = await plugin.setup({
			logger: silentLogger(),
			queue: {},
			conversations: {},
			services: hostServices(),
		} as unknown as PluginContext);
		const surface = contribution.surfaces?.[0] as ChatSurface;
		void surface
			.prompts?.("discord:555")
			?.confirm("t", "m", undefined, undefined, undefined, {
				action: "run it",
				tool: "bash",
				input: {},
				copy: { text: "ssh host 'uptime'" },
			});
		await new Promise((resolve) => setTimeout(resolve, 10));
		for (const service of contribution.services ?? []) await service.stop?.();
		expect(readFileSync(join(dataDir, "card-copies.json"), "utf8")).toContain(
			"ssh host 'uptime'",
		);
	} finally {
		spy.mockRestore();
	}
});

test("cardCopies false removes the file an earlier run left, and its temporary file", async () => {
	const dataDir = mkdtempSync(join(tmpdir(), "roundtable-discord-"));
	const files = [
		"card-copies.json",
		"card-copies.json.tmp",
		"intercom-texts.json",
		"intercom-texts.json.tmp",
	];
	for (const name of files) writeFileSync(join(dataDir, name), "{}");
	await discordPlugin({ ...OPTIONS, dataDir, cardCopies: false }).setup({
		logger: silentLogger(),
		queue: {},
		conversations: {},
		services: hostServices(),
	} as unknown as PluginContext);
	for (const name of files) expect(existsSync(join(dataDir, name))).toBe(false);
});

test("DISCORD.poster is made over the surface's own REST queue, usable before the gateway is up, and sends nothing until called", async () => {
	const request = spyOn(REST.prototype, "request");
	const emulator = new DiscordEmulator();
	emulator.token = OPTIONS.token;
	emulator.start();
	try {
		const { provided, surface } = await setUp();
		expect(request).not.toHaveBeenCalled();
		// The surface's REST client is the one the poster uses: point it at the emulated Discord.
		const rest = (surface as unknown as DiscordSurface).rest();
		(rest.options as { api: string }).api = emulator.api;
		expect(await provided.poster.botUserId()).toBe("960000000000000009");
		expect(emulator.log.map((r) => r.authorization)).toEqual(["Bot token"]);
		expect(request).toHaveBeenCalledTimes(1);
	} finally {
		emulator.stop();
		request.mockRestore();
	}
});

test("an entry channel needs the agent guild, in the words the configuration gives", () => {
	const options = {
		token: "t",
		ownerId: "1",
		ownerName: "Ada",
		dataDir: "/tmp",
		rootCommand: "roundtable",
	};
	const refusal = (build: () => unknown) => {
		try {
			build();
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	};
	// The plugin and the configuration check refuse in one text, not two that can drift.
	expect(refusal(() => discordPlugin({ ...options, entryChannel: "9" }))).toBe(
		ENTRY_CHANNEL_WITHOUT_GUILD,
	);
	expect(
		refusal(() => checkAgentGuild({ discord: { entryChannel: "9" } }, true)),
	).toBe(ENTRY_CHANNEL_WITHOUT_GUILD);
	expect(ENTRY_CHANNEL_WITHOUT_GUILD).toStartWith(
		"config discord.entryChannel: the coordinator's channel is in the agent guild, and discord.guild is left out",
	);
	expect(() =>
		discordPlugin({ ...options, agentGuild: "8", entryChannel: "9" }),
	).not.toThrow();
});

test("with an agent guild the plugin contributes what discordAgentGuild gives a plugin that replaces DISCORD", async () => {
	const context = {
		logger: silentLogger(),
		queue: {},
		conversations: {},
		dashboard: () => [],
		services: hostServices(),
	} as unknown as PluginContext;
	const shape = (contribution: {
		places?: readonly PlaceProvider[];
		tools?: readonly { name: string }[];
		services?: readonly { name: string }[];
		events?: object;
	}) => ({
		places: (contribution.places ?? []).map((provider) => ({
			surface: provider.surface,
			space: provider.space,
			coordinatorPlace: provider.coordinatorPlace,
			members: Object.keys(provider).sort(),
		})),
		tools: (contribution.tools ?? []).map((tool) => tool.name),
		events: Object.keys(contribution.events ?? {}),
	});
	const builtin = await discordPlugin({
		...OPTIONS,
		dataDir: mkdtempSync(join(tmpdir(), "roundtable-discord-")),
		agentGuild: "8",
		entryChannel: "9",
	}).setup(context);
	const connection = contributionSurface(builtin);
	const helper = discordAgentGuild(context, {
		guild: "8",
		connection,
		client: connection.client(),
		entryChannel: "9",
	});
	expect(shape(builtin)).toEqual(shape(helper));
	expect(shape(builtin)).toMatchObject({
		places: [{ surface: "discord", space: "8", coordinatorPlace: "9" }],
		tools: ["channel_arrange", "channel_read"],
		events: ["serviceStarted"],
	});
	expect((builtin.services ?? []).map(({ name }) => name)).toEqual([
		...helper.services.map(({ name }) => name),
		"card-copies",
	]);
	// Without the guild it contributes none of them.
	const plain = await discordPlugin({
		...OPTIONS,
		dataDir: mkdtempSync(join(tmpdir(), "roundtable-discord-")),
	}).setup(context);
	expect(shape(plain)).toEqual({ places: [], tools: [], events: [] });
});

/** The Discord surface a set-up plugin contributed, which is its connection. */
function contributionSurface(contribution: {
	surfaces?: readonly ChatSurface[];
}): DiscordSurface {
	const surface = contribution.surfaces?.[0];
	if (!(surface instanceof DiscordSurface))
		throw new Error("the discord plugin contributed no Discord surface");
	return surface;
}

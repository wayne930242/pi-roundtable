import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Interaction } from "discord.js";
import { DISCORD, discordPlugin } from "../builtin/discord.ts";
import type { BackgroundTurn } from "../contract/channels.ts";
import type { ChatSurface, TurnApproval } from "../contract/surface.ts";
import { PgConversationRegistry } from "../conversations/conversation-store.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { PgIdentityService } from "../identity/identity-service.ts";
import { PgPrincipalStore } from "../identity/principal-store.ts";
import {
	PRINCIPAL_TABLES,
	PRINCIPALS_CLAIMABLE,
} from "../identity/principal-tables.ts";
import { silentLogger } from "../kernel/log.ts";
import type { ManagedAdmission } from "../plugin-api/managed-approvals.ts";
import type { PluginContext } from "../plugin-api/plugin.ts";
import {
	AGENTS,
	CONVERSATIONS,
	IDENTITY,
	THREADS,
} from "../plugin-api/services.ts";
import { describeDb } from "../testing/database.ts";
import { managedFixture, press, required } from "../testing/managed-fixture.ts";
import type { ComposedCommands } from "./compose-commands.ts";
import { DiscordSurface } from "./discord-surface.ts";

const ownerId = "100000000000000001";
const channel = "discord:100000000000000002";
const guild = "discord:100000000000000003";
const speaker = {
	id: ownerId,
	principalId: ownerId,
	tier: "owner",
	name: "Ada",
} as const;
const webId = "oidc:example:subject";
const tool = "deliver_bundle";
const logger = silentLogger();

interface Edit {
	embeds: { description?: string }[];
	components: { components: { custom_id?: string }[] }[];
}

describeDb("one owner schedule, original private reply only", () => {
	const fixture = managedFixture();
	async function host() {
		const f = await fixture();
		const { sql, state } = f;
		await PRINCIPAL_TABLES(sql);
		await PRINCIPALS_CLAIMABLE(sql);
		await PgConversationRegistry.migration.up(sql);
		const registry = await PgConversationRegistry.attach(sql);
		const identity = new PgIdentityService(
			await PgPrincipalStore.attach(sql),
			{
				owners: [
					{
						name: speaker.name,
						principal: ownerId,
						identities: [`discord:${ownerId}`, webId],
					},
				],
				provisioning: "linked",
				backgroundStaleDays: 1,
			},
			{ logger },
		);
		await identity.syncConfig();
		await registry.register({
			key: channel,
			kind: "owner",
			visibility: "private",
			principalId: ownerId,
		});
		const service = f.service();
		const issued = new WeakSet<ManagedAdmission>();
		const login = (
			identity = webId,
			principalId = ownerId,
			current = () => true,
		) => {
			const admission = Object.freeze({
				surface: "app",
				identity,
				principalId,
				current,
			});
			issued.add(admission);
			return admission;
		};
		service.adapter("app", (a) => issued.has(a));
		const web = login();
		const status: { active: boolean; dm: ChannelKey; guard: boolean } = {
			active: true,
			dm: channel,
			guard: true,
		};
		const plugin = discordPlugin({
			token: "inert",
			ownerId,
			ownerName: speaker.name,
			rootCommand: "bot",
			dataDir: tmpdir(),
		});
		const services = new Map<string, unknown>([
			[IDENTITY.id, identity],
			[AGENTS.id, { runtime: f.runtime() }],
			[THREADS.id, {}],
			[CONVERSATIONS.id, registry],
		]);
		const context = {
			logger,
			services: {
				find: (key: { id: string }) => services.get(key.id),
				get: (key: { id: string }) => required(services.get(key.id)),
				provide: (key: { id: string }, value: unknown) =>
					services.set(key.id, value),
			},
			database: () => sql,
			directChannels: {
				providers: () => [{ name: "discord", reaches: async () => status.dm }],
			},
		} as unknown as PluginContext;
		const parts = await plugin.setup(context);
		const surface = required(parts.surfaces?.[0]);
		if (!(surface instanceof DiscordSurface))
			throw new Error("No Discord surface");
		const discord = context.services.get(DISCORD);
		const posts: { id: string; content: string; edits: Edit[] }[] = [];
		const edits: Edit[] = [];
		let modules: ComposedCommands["modules"] = [];
		surface.setCommands = (c) => {
			modules = c.modules;
		};
		surface.ownerChannel = async () => status.dm;
		surface.channelInfo = async (id) =>
			`discord:${id}` === channel ? { kind: "dm", name: "" } : undefined;
		discord.guard.allows = async ({ user }) =>
			status.guard && user.id === ownerId;
		Object.assign(surface.client().channels, {
			fetch: async () => ({
				isSendable: () => true,
				send: async ({ content }: { content: string }) => {
					const id = String(posts.length + 1);
					posts.push({ id, content, edits });
					return {
						id,
						edit: async (p: Edit) => {
							edits.push(JSON.parse(JSON.stringify(p)));
						},
					};
				},
			}),
		});
		const enable = discord.ownerSchedules;
		expect(typeof enable).toBe("function");
		const schedules = required(enable)({
			principalId: ownerId,
			webSurface: "app",
			tools: [tool],
			active: () => status.active,
		});
		await plugin.preflight?.();
		await schedules.start();
		state.named = async () => [ownerId];
		const claims = new Set<string>();
		service.occasion("schedule", async (_, call) => {
			const id = JSON.stringify([call.turnId, call.occasion?.proof]);
			return { current: () => claims.has(id) };
		});
		const hook = (surface as ChatSurface).approvals?.bind(surface);
		const input = () => ({
			kind: "schedule" as const,
			channel: channel as typeof channel,
			speaker,
			turnId: crypto.randomUUID(),
			occasion: { kind: "schedule" as const, proof: crypto.randomUUID() },
		});
		async function issue(count = 1) {
			const request = input();
			const binding = required(hook?.(request));
			const approval = { ...binding, occasion: request.occasion };
			const turn: BackgroundTurn = {
				...request,
				approval,
				author: speaker,
				target: "owner",
				text: "Deliver",
				tier: "owner",
			};
			claims.add(JSON.stringify([turn.turnId, approval.occasion.proof]));
			expect(binding.originalReply).toBe(true);
			expect(await validate(binding)).toBe(true);
			const origin = await schedules.begin(turn);
			f.core.setResponses([
				fauxAssistantMessage(
					Array.from({ length: count }, () =>
						fauxToolCall(tool, { items: '["box"]' }),
					),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Waiting."),
			]);
			expect(
				await f.runtime().runTurn({
					channel,
					speaker,
					conversation: { visibility: "private", principalId: ownerId },
					text: "Deliver",
					selection: { id: "deliver", tools: [tool], groups: [] },
					approvalOrigin: origin,
				}),
			).toMatchObject({ ok: true });
			expect(await service.list(web)).toHaveLength(0);
			expect(f.runtime().pendingConfirmation(channel)).toBeUndefined();
			await origin.commit();
			const refs = required(schedules.reply(origin));
			expect(refs).toHaveLength(count);
			const post = () =>
				surface.sendReply(channel, {
					chunks: ["Waiting."],
					scheduledApprovals: refs,
				});
			return { post, refs, origin, turn };
		}
		const button = (choice: string) =>
			required(
				edits
					.at(-1)
					?.components.flatMap((r) => r.components)
					.find((b) => b.custom_id?.endsWith(`:${choice}`))?.custom_id,
			);
		const click = async (
			customId: string,
			overrides: Record<string, unknown> = {},
		) => {
			const action = {
				isButton: () => true,
				customId,
				channelId: channel.slice(8),
				guildId: null,
				message: { id: "1" },
				user: { id: ownerId },
				deferUpdate: async () => {},
				...overrides,
			} as unknown as Interaction;
			for (const mod of modules) if (await mod.handle(action)) return;
			throw new Error("DM control not handled");
		};
		return {
			f,
			service,
			web,
			login,
			status,
			claims,
			posts,
			edits,
			hook,
			input,
			issue,
			button,
			click,
			surface,
			schedules,
			registry,
			drain: () => f.queue.run(channel, async () => {}),
		};
	}
	test("a button and a linked Web press race on one committed operation", async () => {
		const h = await host();
		const { post, refs } = await h.issue();
		await post();
		const card = required((await h.service.list(h.web))[0]);
		expect(card.ref).toBe(required(refs[0]).ref);
		expect(h.posts).toHaveLength(1);
		expect(h.edits.at(-1)?.embeds[0]?.description).toContain(card.message);
		expect(JSON.stringify(h.edits)).not.toContain(card.ref);
		const models = h.f.state.models;
		await Promise.all([
			h.click(h.button("approve")),
			h.service.decide(h.web, press(card)),
		]);
		await h.drain();
		expect(h.f.effects).toHaveLength(1);
		expect(h.f.state.models).toBe(models);
		expect(h.posts).toHaveLength(1);
		await h.schedules.stop();
	});
	for (const race of [false, true]) {
		test(`the original button survives a DM lookup outage during another publication${race ? " and races Web" : ""}`, async () => {
			const h = await host();
			try {
				const { post, refs } = await h.issue();
				await post();
				const approve = h.button("approve");
				const key = required(refs[0]);
				const info = h.surface.channelInfo;
				const read = h.service.read.bind(h.service);
				const failed = Promise.withResolvers<void>();
				const fault = new Error("DM lookup unavailable");
				h.surface.channelInfo = async () => {
					throw fault;
				};
				h.service.read = async (admission, ref) => {
					try {
						return await read(admission, ref);
					} catch (error) {
						// Let the failed watcher's promise chain settle before recovery.
						if (error === fault && ref === key.ref)
							setImmediate(failed.resolve);
						throw error;
					}
				};
				await h.f.issue();
				await failed.promise;
				h.surface.channelInfo = info;
				h.service.read = read;
				const card = required(await h.service.read(h.web, key.ref));
				expect(card.phase).toBe("open");
				expect(h.button("approve")).toBe(approve);
				const models = h.f.state.models;
				await Promise.all([
					h.click(approve),
					race && h.service.decide(h.web, press(card)),
				]);
				await h.click(approve);
				await h.drain();
				expect(h.f.effects).toHaveLength(1);
				if (!race)
					expect(h.f.effects[0]?.turn.approvedBy?.speakerId).toBe(ownerId);
				expect((await h.service.read(h.web, key.ref))?.decision?.choice).toBe(
					"approve",
				);
				expect(h.f.state.models).toBe(models);
				expect(h.posts).toHaveLength(1);
			} finally {
				await h.schedules.stop();
			}
		});
	}
	test("only the prepared original private schedule can begin once", async () => {
		const h = await host();
		const input = h.input();
		expect(h.hook?.({ ...input, kind: "agent" })).toBeUndefined();
		expect(h.hook?.({ ...input, kind: "group" })).toBeUndefined();
		expect(h.hook?.({ ...input, channel: guild })).toBeUndefined();
		expect(h.hook?.({ ...input, channel: "external:1" })).toBeUndefined();
		for (const actor of [
			{ ...speaker, id: "linked-but-not-original" },
			{ ...speaker, principalId: "another" },
			{ ...speaker, tier: "member" as const },
		])
			expect(() => h.hook?.({ ...input, speaker: actor })).toThrow();
		const binding = required(h.hook?.(input));
		const approval = { ...binding, occasion: input.occasion };
		const turn: BackgroundTurn = {
			...input,
			approval,
			author: speaker,
			speaker,
			target: "owner",
			text: "Deliver",
			tier: "owner",
		};
		expect(h.schedules.accepts(turn)).toBe(true);
		for (const override of [
			{ channel: guild },
			{ approval: undefined },
			{ turnId: "another" },
			{ report: true },
			{ provenance: "handoff" as const },
			{ target: "another-agent" },
			{ speaker: { ...speaker, id: "other" } },
			{
				approval: {
					...approval,
					occasion: { ...input.occasion, proof: "other" },
				},
			},
			{ approval: { ...approval, producer: { ...approval.producer } } },
			{ approval: { ...approval, proof: "other" } },
		] satisfies Partial<BackgroundTurn>[])
			expect(h.schedules.accepts({ ...turn, ...override })).toBe(false);
		h.status.guard = false;
		expect(await validate(binding)).toBe(false);
		h.status.guard = true;
		h.status.dm = guild;
		expect(await validate(binding)).toBe(false);
		h.status.dm = channel;
		h.status.active = false;
		expect(await validate(binding)).toBe(false);
		h.status.active = true;
		const origin = await h.schedules.begin(turn);
		origin.discard();
		await expect(h.schedules.begin(turn)).rejects.toThrow();
		expect(h.posts).toHaveLength(0);
		await h.schedules.stop();
	});
	test("no bare ref replay, late text turn, group projection or duplicate post", async () => {
		const h = await host();
		const { refs, post, origin } = await h.issue();
		expect(h.schedules.reply(origin)).toBeUndefined();
		expect(h.posts).toHaveLength(0);
		await h.surface.sendReply(channel, {
			chunks: ["status only"],
			scheduledApprovals: [...refs],
		});
		expect(h.edits).toHaveLength(0);
		await post();
		expect(h.edits).toHaveLength(1);
		await post();
		expect(h.edits).toHaveLength(1);
		const id = h.button("approve");
		await h.click(id, { message: { id: "2" } });
		await h.drain();
		expect(h.f.effects).toHaveLength(1);
		expect(h.f.effects[0]?.turn.speaker).toMatchObject(speaker);
		expect(h.f.effects[0]?.turn.approvedBy).toMatchObject({
			speakerId: ownerId,
			principalId: ownerId,
		});
		expect(h.posts).toHaveLength(3);
		await h.schedules.stop();
	});
	test("only the configured linked Web actor or original DM user and message can act", async () => {
		const h = await host();
		const { post, refs } = await h.issue();
		await post();
		const card = required((await h.service.list(h.web))[0]);
		for (const login of [
			Object.freeze({ ...h.web }),
			h.login("oidc:example:another"),
			h.login(webId, "someone"),
			h.login(webId, ownerId, () => false),
		]) {
			expect(await h.service.list(login)).toEqual([]);
			expect(await h.service.read(login, card.ref)).toBeUndefined();
			expect(await h.service.decide(login, press(card))).toBeUndefined();
			expect(await h.service.control(login, card)).toBeUndefined();
		}
		for (const change of [
			{ user: { id: "other" } },
			{ user: { id: ownerId, bot: true } },
			{ guildId: "guild" },
			{ channelId: guild.slice(8) },
			{ message: { id: "other" } },
		])
			await h.click(h.button("approve"), change);
		expect((await h.service.read(h.web, card.ref))?.phase).toBe("open");
		await h.service.decide(h.web, press(card));
		await h.drain();
		expect(h.f.effects[0]?.turn.approvedBy).toMatchObject({
			speakerId: webId,
			principalId: ownerId,
		});
		expect(h.f.effects[0]?.turn.speaker).toMatchObject(speaker);
		expect(h.posts).toHaveLength(1);
		expect(h.posts[0]?.content).not.toContain(required(refs[0]).ref);
		await h.schedules.stop();
	});
	test("a queued invocation remains stoppable only by its exact DM control", async () => {
		const h = await host();
		const { post } = await h.issue();
		await post();
		const unblock = Promise.withResolvers<void>();
		const busy = h.f.queue.run(channel, () => unblock.promise);
		try {
			const card = required((await h.service.list(h.web))[0]);
			const stop = h.button("stop");
			expect(
				(await h.service.decide(h.web, press(card)))?.decision?.choice,
			).toBe("approve");
			await h.click(stop);
			expect((await h.service.read(h.web, card.ref))?.stoppedAt).toBeNumber();
		} finally {
			unblock.resolve();
			await busy;
			await h.drain();
		}
		expect(h.f.effects).toHaveLength(0);
		await h.schedules.stop();
	});
	test("withdrawal before posting reveals nothing and no later firing inherits the decision", async () => {
		const h = await host();
		const first = await h.issue();
		const card = required((await h.service.list(h.web))[0]);
		h.f.state.withdraw.abort();
		await first.post();
		expect(
			h.edits.flatMap((e) => e.embeds).map((e) => e.description),
		).not.toContain(card.message);
		await h.service.decide(h.web, press(card));
		await h.drain();
		expect(h.f.effects).toHaveLength(0);
		await h.schedules.stop();
	});
	test("a declined sibling and its stale buttons never release a different occurrence", async () => {
		const h = await host();
		const { post } = await h.issue(2);
		await post();
		const old = h.button("approve");
		await h.click(h.button("decline"));
		expect(h.f.state.declines).toBe(1);
		await h.click(h.button("next"));
		await h.click(old);
		await h.drain();
		expect(h.f.effects).toHaveLength(0);
		expect(await h.service.list(h.web)).toHaveLength(1);
		await h.click(h.button("approve"));
		await h.drain();
		expect(h.f.effects).toHaveLength(1);
		await h.schedules.stop();
	});
	test("no discovery after link, DM, private record, owner, active claim or occasion loss", async () => {
		const h = await host();
		const { post } = await h.issue();
		const { sql } = h.f;
		const card = required((await h.service.list(h.web))[0]);
		const denied = async () => {
			expect(await h.service.read(h.web, card.ref)).toBeUndefined();
			expect(await h.service.decide(h.web, press(card))).toBeUndefined();
			expect(await h.service.control(h.web, card)).toBeUndefined();
		};
		h.status.guard = false;
		await denied();
		h.status.guard = true;
		h.status.active = false;
		await denied();
		h.status.active = true;
		h.status.dm = guild;
		await denied();
		h.status.dm = channel;
		await sql`UPDATE principals SET disabled_at=now() WHERE id=${ownerId}`;
		await denied();
		await sql`UPDATE principals SET disabled_at=NULL WHERE id=${ownerId}`;
		await sql`UPDATE principal_identities SET subject='changed' WHERE provider='discord' AND principal_id=${ownerId}`;
		await denied();
		await sql`UPDATE principal_identities SET subject=${ownerId} WHERE provider='discord' AND principal_id=${ownerId}`;
		await sql`UPDATE principal_identities SET subject='unlinked' WHERE provider='oidc:example' AND principal_id=${ownerId}`;
		await denied();
		await sql`UPDATE principal_identities SET subject='subject' WHERE provider='oidc:example' AND principal_id=${ownerId}`;
		await sql`UPDATE conversations SET visibility='shared' WHERE key=${channel}`;
		await denied();
		await sql`UPDATE conversations SET visibility='private' WHERE key=${channel}`;
		h.claims.clear();
		await denied();
		await post();
		expect(h.edits).toHaveLength(0);
		await h.schedules.stop();
	});
	test("Web decline closes the very same original controls, without a new message", async () => {
		const h = await host();
		const { post } = await h.issue();
		await post();
		const card = required((await h.service.list(h.web))[0]);
		const edited = Promise.withResolvers<void>();
		const first = h.edits.length;
		const original = h.edits.push.bind(h.edits);
		h.edits.push = (...edits) => {
			const size = original(...edits);
			edited.resolve();
			return size;
		};
		const old = h.button("approve");
		await h.service.decide(h.web, press(card, "decline"));
		await edited.promise;
		expect(h.edits.length).toBeGreaterThan(first);
		expect(h.edits.at(-1)?.components).toEqual([]);
		await h.click(old);
		await h.drain();
		expect(h.f.effects).toHaveLength(0);
		expect(h.posts).toHaveLength(1);
		expect(h.f.state.declines).toBe(1);
		await h.schedules.stop();
	});
	test("a revoked DM at the last tool hook prevents the effect", async () => {
		const h = await host();
		const { post } = await h.issue();
		await post();
		let checked = false;
		h.f.state.before = async () => {
			checked = true;
			h.status.guard = false;
		};
		await h.click(h.button("approve"));
		await h.drain();
		expect(checked).toBe(true);
		expect(h.f.effects).toHaveLength(0);
		await h.schedules.stop();
	});
	test("a later occurrence never spends the old receipt or Stop", async () => {
		const h = await host();
		const first = await h.issue();
		await first.post();
		const old = h.button("approve");
		const stop = h.button("stop");
		await h.click(old);
		await h.drain();
		const second = await h.issue();
		await second.post();
		expect(first.refs).not.toEqual(second.refs);
		await h.click(old);
		await h.click(stop);
		await h.drain();
		expect(h.f.effects).toHaveLength(1);
		expect((await h.service.list(h.web)).map((c) => c.ref)).toEqual(
			second.refs.map((k) => k.ref),
		);
		await h.schedules.stop();
	});
	test("lost Web login while queued prevents effect without retry", async () => {
		const h = await host();
		await h.issue();
		const card = required((await h.service.list(h.web))[0]);
		const unblock = Promise.withResolvers<void>();
		const busy = h.f.queue.run(channel, () => unblock.promise);
		let live = true;
		try {
			await h.service.decide(
				h.login(webId, ownerId, () => live),
				press(card),
			);
			live = false;
		} finally {
			unblock.resolve();
			await busy;
			await h.drain();
		}
		expect(h.f.effects).toHaveLength(0);
		expect(h.posts).toHaveLength(0);
		await h.schedules.stop();
	});
});
function validatable(
	binding: TurnApproval,
): binding is TurnApproval & { validateSchedule(): Promise<boolean> } {
	return (
		"validateSchedule" in binding &&
		typeof binding.validateSchedule === "function"
	);
}
function validate(binding: TurnApproval) {
	if (!validatable(binding)) throw new Error("Missing validator");
	return binding.validateSchedule();
}

import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Interaction } from "discord.js";
import { DISCORD, discordPlugin } from "../builtin/discord.ts";
import type { BackgroundTurn } from "../contract/channels.ts";
import type { ChatSurface, TurnApproval } from "../contract/surface.ts";
import { PgConversationRegistry } from "../conversations/conversation-store.ts";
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
		const status = { active: true, dm: channel, guard: true };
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
		const surface = parts.surfaces?.[0];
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
				await f
					.runtime()
					.runTurn({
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
		expect(card.ref).toBe(refs[0]?.ref);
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

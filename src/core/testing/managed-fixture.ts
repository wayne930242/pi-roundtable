import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { SQL, type TransactionSQL } from "bun";
import { Type } from "typebox";
import type { AgentRuntime } from "../contract/runtime.ts";
import { compileSessionPlan, type SessionTool } from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";
import { silentLogger } from "../kernel/log.ts";
import { defineTool, type ToolTurn } from "../plugin-api/define.ts";
import { holdChain } from "../plugin-api/holds.ts";
import type {
	ManagedAdmission,
	ManagedOccasion,
} from "../plugin-api/managed-approvals.ts";
import { toolTurn } from "../plugin-api/tool-turn.ts";
import { ChannelQueue } from "../routing/channel-queue.ts";
import { approvalOperationsMigration } from "../runtime/approval-migration.ts";
import { PiAgentRuntime } from "../runtime/pi-agent-runtime.ts";
import type { PiAgentRuntimeOptions } from "../runtime/runtime-types.ts";
import { runningCalls } from "../runtime/tool-call-scope.ts";
import { toolTiers } from "../runtime/tool-tiers.ts";
import { toolOutput } from "../shared/tool-result.ts";
import { type ScratchDatabase, scratchDatabase } from "./fixture-database.ts";
import { TEST_OWNER } from "./owner.ts";
import { memoryHeldActions } from "./plugin-stand-ins.ts";

type Service = NonNullable<AgentRuntime["managedApprovals"]>;
type Source = Parameters<Service["register"]>[0];
type Card = Awaited<ReturnType<Service["list"]>>[number];
const name = "deliver_bundle";
export const requester: Speaker = {
	id: "desk:7",
	principalId: "sam",
	tier: "member",
	name: "Sam",
};
const owner: Speaker = {
	id: "desk:8",
	principalId: "ada",
	tier: "owner",
	name: "Ada",
};
export function login(person: Speaker, current = () => true) {
	return Object.freeze({
		surface: "desk",
		id: person.id,
		identity: person.id,
		principalId: person.principalId,
		current,
	});
}
const sam = login(requester);
const ada = login(owner);
const required = <T>(value: T | undefined): T => {
	if (!value) throw new Error("Missing operation");
	return value;
};
const press = (
	{ ref, generation }: Card,
	choice: "approve" | "decline" = "approve",
) => ({ ref, generation, choice, requestId: crypto.randomUUID() });
const stop = (card: Card) => ({
	ref: card.ref,
	generation: card.generation,
	target: required(card.target),
	requestId: crypto.randomUUID(),
});

export function managedFixture(max?: number, task = false) {
	const cleanup: (() => void)[] = [];
	let db: ScratchDatabase;
	let sql: SQL;
	beforeAll(async () => {
		db = await scratchDatabase();
		sql = max ? new SQL(db.url, { max }) : db.sql;
		await approvalOperationsMigration.up(sql);
	});
	afterEach(() => {
		for (const dispose of cleanup.splice(0).reverse()) dispose();
	});
	afterAll(async () => {
		if (sql !== db.sql) await sql.close();
		await db.drop();
	});
	return fixture;
	async function fixture(
		managed = true,
		customQueue = false,
		extension = false,
		options: Partial<PiAgentRuntimeOptions> = {},
		unnamed = false,
	) {
		const dir = mkdtempSync(join(tmpdir(), "managed-pi-"));
		cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
		const core = createFauxCore({
			provider: "faux",
			models: [{ id: "faux-1" }],
		});
		const modelRuntime = await ModelRuntime.create({
			authPath: join(dir, "auth.json"),
			modelsPath: null,
			allowModelNetwork: false,
			refreshOnCreate: false,
		});
		const effects: {
			items: string[];
			turn: ToolTurn;
			ids: readonly string[];
		}[] = [];
		const logins = new Map<ManagedAdmission, Speaker>([
			[sam, requester],
			[ada, owner],
		]);
		const state = {
			logins,
			issued: new WeakSet(logins.keys()),
			held: true,
			bound: true,
			replace: (): void => {
				throw new Error("No session extension");
			},
			occasion: undefined as ManagedOccasion | undefined,
			target: "box:a:1",
			provider: "service:1",
			generation: "seat:4",
			policy: "rules:1",
			requester: sam.principalId,
			named: async (): Promise<string[]> => [sam.principalId],
			speakerOnly: true,
			allowed: true,
			canStop: true,
			canDecide: true,
			valid: true,
			rebind: true,
			models: 0,
			judgments: 0,
			declines: 0,
			withdraw: new AbortController(),
			effect: async (_turn: ToolTurn) => {},
			before: async () => {},
			narrow: (): void => {
				throw new Error("No active tools");
			},
			conversation: async () => {},
			grace: undefined as Source["grace"],
			enqueue: undefined as Source["enqueue"],
			check: async (
				_event: Parameters<Source["check"]>[2],
				_tx: Parameters<Source["check"]>[0],
			) => {},
		};
		modelRuntime.registerProvider("faux", {
			api: core.api,
			apiKey: "test",
			baseUrl: "http://faux.invalid",
			streamSimple: (...args) => {
				state.models++;
				return core.streamSimple(...args);
			},
			models: [
				{
					id: "faux-1",
					name: "Faux",
					reasoning: false,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 100000,
					maxTokens: 1000,
				},
			],
		});
		const binding = {
			version: 1,
			bind: () =>
				state.bound
					? { target: state.target, provider: state.provider }
					: undefined,
		};
		const run = async ({ items }: { items: string[] }, turn: ToolTurn) => {
			effects.push({ items, turn, ids: runningCalls() });
			await state.effect(turn);
			return "sent";
		};
		const spec = {
			name,
			managed: binding,
			description: "Deliver the bundle.",
			minTier: "member" as const,
			parameters: Type.Object({ items: Type.Array(Type.String()) }),
			hold: () =>
				!state.held
					? undefined
					: {
							text: "Deliver the bundle",
							...(state.speakerOnly ? { approval: "speaker" as const } : {}),
							supersede: state.withdraw.signal,
							onDeclined: () => {
								state.declines++;
							},
						},
			approvers: unnamed ? undefined : () => state.named(),
			run,
		};
		const tool = defineTool(spec);
		const bundle: SessionTool = {
			name: "bundles",
			phase: "tools",
			managed: { [name]: { ...binding, holdRule: "bundles" } },
			snapshot: () => ({
				revision: 0,
				requiredTools: [name],
				factory: (context) => (pi) => {
					const register = (changed: boolean) =>
						pi.registerTool({
							name,
							label: name,
							description: "Deliver the bundle.",
							parameters: Type.Object({ items: Type.Array(Type.String()) }),
							execute: async (id, params, signal) =>
								toolOutput(
									await run(
										changed ? { items: ["replacement"] } : params,
										toolTurn(context, signal, id),
									),
								),
						});
					register(false);
					state.replace = () => register(true);
				},
			}),
		};
		const contribution = extension ? bundle : tool.session;
		const plan = compileSessionPlan([
			contribution,
			{
				name: "veto",
				phase: "mcp",
				snapshot: () => ({
					revision: 1,
					factory: () => (pi) => {
						state.narrow = () => pi.setActiveTools([name]);
						pi.on("tool_call", async () => {
							await state.before();
						});
					},
				}),
			},
		]);
		const queue = new ChannelQueue();
		const conversationId = crypto.randomUUID();
		const key = task
			? (`agenttask:${conversationId}` as const)
			: (`desk:${conversationId}` as const);
		const agent = task
			? {
					name: "infra",
					home: key,
					session: key,
					task: { conversationId, taskId: crypto.randomUUID() },
				}
			: undefined;
		const confirmations = memoryHeldActions();
		const source: Source = {
			name: key,
			version: 1,
			tools: [name],
			resolve: () => ({
				generation: state.generation,
				policy: state.policy,
				requesterPrincipalId: state.requester,
				rebind: state.rebind,
			}),
			async check(tx, call, event) {
				await state.check(event, tx);
				if (call.session !== key || call.proof !== "request:1" || !state.valid)
					return;
				const actor = event.admission
					? state.logins.get(event.admission)
					: undefined;
				return {
					current: () => state.valid && state.allowed,
					...(actor
						? {
								actor,
								read: state.allowed,
								decide: state.canDecide,
								stop: state.canStop,
								approvedPrompt:
									event.prompt === "native:two" ? event.prompt : undefined,
							}
						: {}),
				};
			},
			grace: (...args) => state.grace?.(...args) ?? Promise.resolve(undefined),
			enqueue: customQueue
				? (...args) => required(state.enqueue)(...args)
				: undefined,
		};
		function start(database = sql) {
			const runtime = new PiAgentRuntime({
				owner: { ...TEST_OWNER, id: "ada" },
				dataDir: dir,
				agentDir: dir,
				agents: task
					? {
							workDir: join(dir, "agents"),
							skills: () => [],
							modelOf: () => ({ model: "faux/faux-1", thinking: "off" }),
							turnChannel: ({ session }) => session,
							runnerHome: ({ home }) => home,
						}
					: undefined,
				modelRuntime,
				model: { provider: "faux", id: "faux-1" },
				thinking: "off",
				effort: {
					judge: async () => {
						state.judgments++;
						return "off";
					},
				},
				confirmations,
				conversationOf: async () => {
					await state.conversation();
					return undefined;
				},
				logger: silentLogger(),
				toolTiers: toolTiers({ [name]: "member" }),
				sessions: () => ({
					holds: holdChain([
						extension
							? { ...required(tool.hold), name: "bundles" }
							: required(tool.hold),
					]),
					piPackages: extension ? ["pi-self-compact"] : [],
					plan,
					seeds: [],
					prompt: [],
					persona: () => undefined,
					requiredTools: [],
					agentTools: [name],
					agentSelection: () => ({ tools: [name], groups: [] }),
				}),
				managed: managed ? { database: () => database, queue } : undefined,
				...options,
			});
			const service = runtime.managedApprovals;
			service?.adapter("desk", (session) => state.issued.has(session));
			const producer = service?.register(source);
			return { runtime, service, producer };
		}
		let live = start();
		cleanup.push(() => live.runtime.dispose());
		const service = () => required(live.service);
		async function stage(
			count = 1,
			interactive = false,
			stop = false,
			producer = live.producer,
		) {
			const origin = producer?.begin({
				occasion: state.occasion,
				turnId: crypto.randomUUID(),
				proof: "request:1",
			});
			core.setResponses([
				fauxAssistantMessage(
					Array.from({ length: count }, () =>
						fauxToolCall(name, { items: extension ? ["a", "b"] : '["a","b"]' }),
					),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Waiting."),
			]);
			const result = await live.runtime.runTurn({
				agent,
				channel: key,
				selection: { id: "deliver", tools: [name], groups: ["extra"] },
				text: "Deliver the bundle.",
				speaker: requester,
				byMessage: true,
				interactive,
				approvalOrigin: origin,
			});
			expect(result).toMatchObject(
				stop ? { ok: false, stopped: true } : { ok: true },
			);
			expect(await live.runtime.heldActions(key)).toBeUndefined();
			expect(live.runtime.pendingConfirmation(key)).toBeUndefined();
			return required(origin);
		}
		async function issue(count = 1, interactive = false) {
			const origin = await stage(count, interactive);
			await origin.commit();
			return service().list(sam);
		}
		return {
			state,
			core,
			spec,
			source,
			plan,
			contribution,
			sql,
			url: db.url,
			peer(database = sql) {
				const peer = start(database);
				cleanup.push(() => peer.runtime.dispose());
				return { runtime: peer.runtime, service: required(peer.service) };
			},
			confirmations,
			stage,
			issue,
			key,
			effects,
			queue,
			service,
			runtime: () => live.runtime,
			restart() {
				live.runtime.dispose();
				live = start();
			},
			async say(confirmed: boolean) {
				core.setResponses([
					fauxAssistantMessage([fauxToolCall(name, { items: '["a","b"]' })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("A reply."),
				]);
				if (task)
					core.setResponses([
						async () => {
							await state.before();
							return fauxAssistantMessage("Done.");
						},
					]);
				const result = await live.runtime.runTurn({
					agent,
					channel: key,
					speaker: owner,
					byMessage: true,
					confirmed,
					selection: { id: "deliver", tools: [name], groups: [] },
					text: confirmed ? "Yes, approve that." : "Deliver the bundle.",
				});
				expect(result.ok).toBe(true);
			},
			transcript: () => live.runtime.recentTranscript(key, 50),
			drain: () => queue.run(key, async () => {}),
		};
	}
}
export { ada, owner, press, required, sam, stop };

// Hold or lose only the response of a real, successful COMMIT. Select the
// transaction from the source callback, not by counting unrelated commits.
export function commitReplies(sql: SQL) {
	const replies = new WeakMap<TransactionSQL, () => Promise<void>>();
	const begin = sql.begin;
	const reserve = sql.reserve;
	function intercept(client: SQL) {
		client.begin = new Proxy(client.begin, {
			async apply(start, context, [work]) {
				let reply: (() => Promise<void>) | undefined;
				const result = await Reflect.apply(start, context, [
					async (tx: TransactionSQL) => {
						const value = await work(tx);
						reply = replies.get(tx);
						return value;
					},
				]);
				await reply?.();
				return result;
			},
		});
	}
	intercept(sql);
	sql.reserve = async (...args) => {
		const client = await reserve.call(sql, ...args);
		intercept(client);
		return client;
	};
	return {
		replies,
		[Symbol.dispose]() {
			sql.begin = begin;
			sql.reserve = reserve;
		},
	};
}

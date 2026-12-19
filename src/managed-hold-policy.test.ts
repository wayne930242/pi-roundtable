import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	connectorHoldRule,
	connectorTools,
} from "../packages/mcp/src/connectors/connector-tools.ts";
import { CONNECTOR_MESSAGES } from "../packages/mcp/src/connectors/messages.ts";
import {
	compileSessionPlan,
	type SessionTool,
} from "./core/domain/sessions.ts";
import type { Speaker, Tier } from "./core/identity/speakers.ts";
import { silentLogger } from "./core/kernel/log.ts";
import { setTimeZone } from "./core/kernel/time.ts";
import { DEFAULT_AUTONOMY } from "./core/modes/autonomy.ts";
import type { AutoApproval } from "./core/modes/conversation-modes.ts";
import { precheckScriptHoldRule } from "./core/modules/schedules/precheck-tools.ts";
import { PgScheduleStore } from "./core/modules/schedules/schedule-store.ts";
import { schedulesExtension } from "./core/modules/schedules/schedules.ts";
import { defineTool, type ToolTurn } from "./core/plugin-api/define.ts";
import { type HoldRule, holdChain } from "./core/plugin-api/holds.ts";
import type {
	ManagedCheck,
	ManagedTool,
} from "./core/plugin-api/managed-approvals.ts";
import { ChannelQueue } from "./core/routing/channel-queue.ts";
import { approvalOperationsMigration } from "./core/runtime/approval-migration.ts";
import { ApprovalOperationStore } from "./core/runtime/approval-operation-store.ts";
import { managedSource } from "./core/runtime/managed-record.ts";
import { PiAgentRuntime } from "./core/runtime/pi-agent-runtime.ts";
import { toolTiers } from "./core/runtime/tool-tiers.ts";
import { describeDb } from "./core/testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "./core/testing/fixture-database.ts";
import { useTestLocale } from "./core/testing/locale.ts";
import {
	ada,
	press,
	requester,
	required,
	sam,
} from "./core/testing/managed-fixture.ts";
import { TEST_OWNER } from "./core/testing/owner.ts";
import { memoryHeldActions } from "./core/testing/plugin-stand-ins.ts";
import { fakePrechecks, fakeScriptRunner } from "./core/testing/prechecks.ts";

const owner: Speaker = {
	id: ada.identity,
	name: "Ada",
	tier: "owner",
	principalId: ada.principalId,
};
const operations = new ApprovalOperationStore(managedSource);
const cleanup: (() => void)[] = [];
let db: ScratchDatabase;
interface Scenario {
	name: string;
	input: Parameters<typeof fauxToolCall>[1];
	tool: SessionTool;
	rules: HoldRule[];
	tier?: Tier;
	speaker?: Speaker;
}
async function session({
	name,
	input,
	tool,
	rules,
	tier = "member",
	speaker = owner,
}: Scenario) {
	const dir = mkdtempSync(join(tmpdir(), "policy-pi-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const core = createFauxCore({ provider: "faux", models: [{ id: "local" }] });
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const state = {
		models: 0,
		judgments: 0,
		auto: [] as AutoApproval[],
		yolo: false,
		allow: [] as string[],
		card: [] as string[],
		before: () => {},
		check: (_e: ManagedCheck) => {},
		current: true,
		occasion: false,
		claim: true,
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
				id: "local",
				name: "local",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100000,
				maxTokens: 1000,
			},
		],
	});
	const channel = `desk:${crypto.randomUUID()}` as const;
	const queue = new ChannelQueue();
	const plan = compileSessionPlan([
		tool,
		{
			name: "last",
			phase: "mcp",
			snapshot: () => ({
				revision: 0,
				factory: () => (pi) => {
					pi.on("tool_call", () => state.before());
				},
			}),
		},
	]);
	const start = () => {
		const runtime = new PiAgentRuntime({
			owner: { ...TEST_OWNER, id: ada.principalId },
			dataDir: dir,
			agentDir: dir,
			modelRuntime,
			model: { provider: "faux", id: "local" },
			thinking: "off",
			effort: {
				judge: async () => {
					state.judgments++;
					return "off";
				},
			},
			logger: silentLogger(),
			confirmations: memoryHeldActions(),
			toolTiers: toolTiers({ [name]: tier }),
			managed: { database: () => db.sql, queue },
			modes: {
				peek: () => ({ yolo: state.yolo, longRunning: false }),
				autoApproved: (entry) => void state.auto.push(entry),
			},
			autonomy: {
				...DEFAULT_AUTONOMY,
				yolo: { allow: state.allow, card: state.card },
			},
			sessions: () => ({
				holds: holdChain(rules),
				piPackages: [],
				plan,
				seeds: [],
				prompt: [],
				persona: () => undefined,
				requiredTools: [],
				agentTools: [name],
				agentSelection: () => ({ tools: [name], groups: [] }),
			}),
		});
		const api = required(runtime.managedApprovals);
		api.adapter("desk", (a) => a === ada || a === sam);
		api.occasion("schedule", async (_tx, call) =>
			call.occasion?.proof === "slot"
				? { current: () => state.claim }
				: undefined,
		);
		const producer = api.register({
			name: channel,
			version: 1,
			tools: [name],
			resolve: () => ({
				generation: "room:1",
				policy: "test:1",
				requesterPrincipalId: speaker.principalId,
				rebind: true,
			}),
			async check(_tx, call, event) {
				state.check(event);
				if (call.channel !== channel) return;
				return {
					current: () => state.current,
					read: true,
					decide: true,
					stop: true,
					actor: event.admission === ada ? owner : requester,
				};
			},
		});
		return { runtime, api, producer };
	};
	let live = start();
	cleanup.push(() => live.runtime.dispose());
	return {
		state,
		channel,
		api: () => live.api,
		restart() {
			live.runtime.dispose();
			live = start();
		},
		async issue(handoff = false) {
			const origin = live.producer.begin({
				turnId: crypto.randomUUID(),
				proof: "request",
				...(state.occasion
					? { occasion: { kind: "schedule" as const, proof: "slot" } }
					: {}),
			});
			core.setResponses([
				fauxAssistantMessage([fauxToolCall(name, input)], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("Done."),
			]);
			const result = await live.runtime.runTurn({
				channel,
				selection: { id: "test", tools: [name], groups: [] },
				speaker,
				byMessage: !handoff,
				...(handoff ? { provenance: "handoff" as const } : {}),
				text: "Do it.",
				approvalOrigin: origin,
			});
			expect(result.ok).toBe(true);
			expect(live.runtime.pendingConfirmation(channel)).toBeUndefined();
			await origin.commit();
			return live.api.list(speaker === requester ? sam : ada);
		},
		drain: () => queue.run(channel, async () => {}),
	};
}
const bind = () => ({ target: "notes:1", provider: "service:1" });

const first = "tool:deliver";
const second = "review";
async function delivery(speaker = owner, declared = [first, second]) {
	const effects: ToolTurn[] = [];
	const config = {
		audience: undefined as string[] | undefined,
		later: undefined as string[] | undefined,
		extra: undefined as string[] | undefined,
		tier: undefined as Tier | undefined,
		text: "Review delivery",
		speakerOnly: false,
		fail: "",
		hold: true,
		withdraw: new AbortController(),
		firstWithdraw: new AbortController(),
		declines: 0,
		provider: "service:1",
		target: "box:1",
		className: "review.send",
	};
	const managed: ManagedTool = {
		version: 1,
		...(declared.length === 1
			? { holdRule: declared[0] }
			: { holdRules: declared }),
		bind: () => ({ target: config.target, provider: config.provider }),
	};
	const tool = defineTool({
		name: "deliver",
		description: "Deliver a note",
		managed,
		minTier: "member",
		parameters: Type.Object({ item: Type.String() }),
		hold: () =>
			config.hold
				? {
						text: "Deliver a note",
						classes: [`${first}.send`],
						supersede: config.firstWithdraw.signal,
						onDeclined: () => {
							config.declines++;
						},
					}
				: undefined,
		run: (_, turn) => {
			effects.push(turn);
			return "Sent";
		},
	});
	const primary = {
		...required(tool.hold),
		approversInTurn: () => config.audience,
	};
	const review: HoldRule = {
		name: second,
		describe: () => undefined,
		describeInTurn: async () => {
			if (config.fail === "describe") throw new Error("offline");
			if (!config.hold) return;
			return {
				text: config.text,
				...(config.speakerOnly ? { approval: "speaker" as const } : {}),
				supersede: config.withdraw.signal,
				onDeclined: () => {
					config.declines++;
				},
			};
		},
		holdClasses: () => {
			if (config.fail === "classes") throw new Error("offline");
			return [config.className];
		},
		approversInTurn: async () => {
			if (config.fail === "audience") throw new Error("offline");
			return config.later;
		},
	};
	const restriction: HoldRule = {
		name: "audit",
		describe: () => undefined,
		approversInTurn: () => config.extra,
		approvalTier: () => {
			if (config.fail === "tier") throw new Error("offline");
			return config.tier;
		},
	};
	const rules: HoldRule[] = [primary, review, restriction];
	if (declared.length === 1) rules.splice(1, 1);
	const f = await session({
		name: tool.name,
		tool: tool.session,
		rules,
		speaker,
		input: { item: "letter" },
	});
	return { ...f, config, effects, rules, review };
}

describeDb("managed hold policy on installed session tools", () => {
	beforeAll(async () => {
		setTimeZone("UTC");
		db = await scratchDatabase();
		await approvalOperationsMigration.up(db.sql);
		for (const migration of PgScheduleStore.migrations())
			await migration.up(db.sql);
	});
	afterEach(() => {
		for (const dispose of cleanup.splice(0).reverse()) dispose();
	});
	afterAll(async () => {
		await db.drop();
		useTestLocale();
	});
	test("single rule: connector_remove keeps connector.yolo-never and spends only the press", async () => {
		const removed: string[] = [];
		const options = {
			connectors: () => [
				{
					name: "notes",
					url: "https://notes.example.test/mcp",
					description: "Notes",
					gatewayId: "g",
					serverId: "s",
					createdAt: new Date(0),
				},
			],
			text: CONNECTOR_MESSAGES,
			requests: () => undefined,
			command: () => undefined,
			remove: async (name: string) => void removed.push(name),
		};
		const tool = required(
			connectorTools(options).find((t) => t.name === "connector_remove"),
		);
		expect(tool.session.managed).toBeUndefined();
		const rule = connectorHoldRule(options);
		const f = await session({
			name: tool.name,
			tool: {
				...tool.session,
				managed: { [tool.name]: { version: 1, holdRule: rule.name, bind } },
			},
			rules: [rule],
			tier: tool.minTier,
			input: { name: "notes" },
		});
		f.state.yolo = true;
		const card = required((await f.issue())[0]);
		expect(
			(await operations.locate(db.sql, card.ref))?.binding.payload.policy,
		).toContain("connector.yolo-never");
		expect(removed).toEqual([]);
		f.restart();
		await f.api().decide(ada, press(card));
		await f.drain();
		expect(removed).toEqual(["notes"]);
		expect(f.state.auto).toEqual([]);
	});
	test("single rule: installed schedule_create saves a held precheck only after approval", async () => {
		const store = await PgScheduleStore.attach(db.sql);
		const prechecks = fakePrechecks();
		prechecks.useScriptRunner(fakeScriptRunner({ wake: false }));
		const rule = precheckScriptHoldRule({
			prechecks: () => prechecks,
			holds: () => holds,
		});
		let unavailable = false;
		const rules: HoldRule[] = [
			{
				name: "mail",
				approversInTurn: async (tool) => {
					if (unavailable && tool === "desk-send") throw new Error("offline");
					return undefined;
				},
				yolo: "never",
				describe: (t) => (t === "desk-send" ? "Send mail" : undefined),
			},
			rule,
		];
		const holds = holdChain(rules);
		const name = "schedule_create";
		const tool: SessionTool = {
			name: "schedules",
			phase: "tools",
			managed: { [name]: { version: 1, holdRule: rule.name, bind } },
			snapshot: () => ({
				revision: 0,
				requiredTools: [name],
				factory: (ctx) =>
					schedulesExtension(
						{
							store,
							prechecks,
							holds: () => holds,
							channelFor: async (c) => c,
						},
						ctx.homeChannel,
						undefined,
						ctx.speaker,
					),
			}),
		};
		const script =
			'export default async ({mcp}) => {await mcp.call("desk", "send", {to: "Ada"});return {wake:false};}';
		const f = await session({
			name,
			tool,
			rules,
			tier: "admin",
			input: {
				title: "check",
				prompt: "check",
				time: "09:00",
				precheck_script: script,
			},
		});
		f.state.yolo = true;
		const card = required((await f.issue())[0]);
		expect(
			(await operations.locate(db.sql, card.ref))?.binding.payload.policy,
		).toContain("mail.yolo-never");
		expect(await store.forChannel(f.channel)).toEqual([]);
		await f.api().decide(ada, press(card));
		await f.drain();
		expect((await store.forChannel(f.channel))[0]?.precheckScript).toBe(script);
		expect(f.state.auto).toEqual([]);
		unavailable = true;
		expect(await f.issue()).toEqual([]);
		expect(await store.forChannel(f.channel)).toHaveLength(1);
	});
	test("later speaker-only, all named contributors and both withdrawals survive a cold spend", async () => {
		const f = await delivery(requester);
		Object.assign(f.config, {
			speakerOnly: true,
			audience: ["sam", "other"],
			later: ["sam", "third"],
			extra: ["sam", "other"],
		});
		const card = required((await f.issue())[0]);
		expect(
			(await operations.locate(db.sql, card.ref))?.binding.audience,
		).toMatchObject({ speakerOnly: true, approverIds: ["sam"] });
		f.restart();
		expect(await f.api().decide(ada, press(card))).toBeUndefined();
		const counts = [f.state.models, f.state.judgments];
		const answer = press(card);
		await f.api().decide(sam, answer);
		await f.drain();
		await f.api().decide(sam, answer);
		await f.drain();
		expect(f.effects).toHaveLength(1);
		expect(f.effects[0]).toMatchObject({
			speaker: requester,
			approvedBy: { principalId: "sam" },
		});
		expect(f.effects[0]?.approvedPrompt).toBeUndefined();
		expect([f.state.models, f.state.judgments]).toEqual(counts);
	});
	test("unnamed differs from disjoint named rules and the highest tier counts even without a description", async () => {
		for (const restriction of [
			{},
			{ audience: ["sam"], later: ["other"] },
			{ tier: "admin" },
		]) {
			const f = await delivery(requester);
			Object.assign(f.config, restriction);
			const mine = await f.issue();
			const card = required((await f.api().list(ada))[0]);
			const row = required(await operations.locate(db.sql, card.ref));
			expect(row.binding.audience.approverIds).toEqual(
				"later" in restriction ? [] : null,
			);
			expect(mine.length).toBe(Object.keys(restriction).length === 0 ? 1 : 0);
			await f.api().decide(ada, press(card));
			await f.drain();
			expect(f.effects[0]?.approvedBy?.principalId).toBe("ada");
		}
	});
	test("no owner substitution for an excluded original speaker", async () => {
		const f = await delivery(requester);
		f.config.speakerOnly = true;
		f.config.later = [];
		expect(await f.issue()).toEqual([]);
		expect(await f.api().list(ada)).toEqual([]);
		expect(f.effects).toEqual([]);
	});
	test("decline reaches both rules exactly once", async () => {
		const f = await delivery();
		const card = required((await f.issue())[0]);
		const no = press(card, "decline");
		await f.api().decide(ada, no);
		await f.api().decide(ada, no);
		expect(f.config.declines).toBe(2);
		expect(f.effects).toEqual([]);
	});
	for (const field of ["withdraw", "firstWithdraw"] as const)
		test(`either ${field} vetoes before effect`, async () => {
			const f = await delivery();
			const card = required((await f.issue())[0]);
			f.state.before = () => f.config[field].abort();
			await f.api().decide(ada, press(card));
			await f.drain();
			expect(f.config[field].signal.aborted).toBe(true);
			expect(f.effects).toEqual([]);
		});
	for (const drift of [
		"text",
		"named",
		"tier",
		"class",
		"omit",
		"order",
		"replace",
		"target",
		"provider",
		"claim",
		"describe",
		"audience",
		"classes",
	])
		test(`veto ${drift} drift after publication`, async () => {
			const f = await delivery();
			f.config.audience = ["sam"];
			f.config.later = ["sam", "extra"];
			f.config.tier = "member";
			f.state.occasion = true;
			const card = required((await f.issue())[0]);
			if (drift === "order") {
				f.rules.reverse();
				f.restart();
			} else if (drift === "replace") f.rules[1] = { ...f.review };
			else if (drift === "omit") {
				f.rules.splice(1, 1);
				f.restart();
			} else {
				f.restart();
				f.state.check = (e) => {
					if (e.kind !== "effect") return;
					switch (drift) {
						case "named":
							f.config.later = ["sam"];
							break;
						case "tier":
							f.config.tier = undefined;
							break;
						case "class":
							f.config.className = "review.changed";
							break;
						case "text":
						case "provider":
						case "target":
							f.config[drift] = "changed";
							break;
						case "claim":
							f.state.claim = false;
							break;
						default:
							f.config.fail = drift;
					}
				};
			}
			await f.api().decide(ada, press(card));
			await f.drain();
			expect(f.effects).toEqual([]);
		});
	test("single rule cannot fall back to an allowed bare class on lookup failure", async () => {
		const f = await delivery(owner, [first]);
		const rule = required(f.rules[0]);
		rule.describeInTurn = () => "Deliver";
		rule.holdClasses = () => {
			throw new Error("unknown");
		};
		f.restart();
		f.state.yolo = true;
		f.state.allow.push(first);
		expect(await f.issue()).toEqual([]);
		expect(f.effects).toEqual([]);
	});
	test("a later hook cannot turn an unheld operation into a held effect", async () => {
		const f = await delivery();
		f.config.hold = false;
		f.state.before = () => {
			f.config.hold = true;
		};
		expect(await f.issue()).toEqual([]);
		expect(f.config.hold).toBe(true);
		expect(f.effects).toEqual([]);
	});
	test("unheld stays unheld; original-turn YOLO spends eligible single and compound calls, not cards", async () => {
		for (const declared of [[first], [first, second]]) {
			const f = await delivery(owner, declared);
			f.config.hold = false;
			expect(await f.issue()).toEqual([]);
			expect(f.effects[0]?.approvedBy).toBeUndefined();
			f.config.hold = true;
			f.state.yolo = true;
			expect(await f.issue()).toEqual([]);
			expect(f.state.auto).toHaveLength(1);
			expect(f.effects[1]?.approvedBy?.auto).toBe("yolo");
		}
	});
	for (const reason of [
		"named",
		"speaker",
		"handoff",
		"carded",
		"later-toggle",
	])
		test(`never auto-spend: ${reason}`, async () => {
			const f = await delivery();
			f.state.yolo = reason !== "later-toggle";
			if (reason === "named") f.config.later = [];
			if (reason === "speaker") f.config.speakerOnly = true;
			if (reason === "carded") f.state.card.push(second);
			const card = required((await f.issue(reason === "handoff"))[0]);
			f.state.yolo = true;
			expect((await f.api().read(ada, card.ref))?.phase).toBe("open");
			expect(f.effects).toEqual([]);
			await f.api().decide(ada, press(card));
			await f.drain();
			expect(f.effects).toHaveLength(1);
			expect(f.effects[0]?.approvedBy?.auto).toBeUndefined();
			expect(f.state.auto).toEqual([]);
		});
	for (const reason of ["source", "target", "audience", "mode", "claim"])
		test(`original YOLO rechecks ${reason} after the last hook`, async () => {
			const f = await delivery();
			f.state.yolo = true;
			f.state.occasion = true;
			f.state.before = () => {
				if (reason === "source") f.state.current = false;
				if (reason === "target") f.config.target = "other";
				if (reason === "audience") f.config.later = [];
				if (reason === "mode") f.state.yolo = false;
				if (reason === "claim") f.state.claim = false;
			};
			expect(await f.issue()).toEqual([]);
			expect(f.effects).toEqual([]);
			expect(f.state.auto).toEqual([]);
		});
});

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ChannelKey, SessionTool } from "../../domain/sessions.ts";
import type { Tier } from "../../identity/speakers.ts";
import { type HoldRule, holdChain } from "../../plugin-api/holds.ts";
import { approvalOperationsMigration } from "../../runtime/approval-migration.ts";
import { ApprovalOperationStore } from "../../runtime/approval-operation-store.ts";
import { managedSource } from "../../runtime/managed-record.ts";
import { toolTiers } from "../../runtime/tool-tiers.ts";
import { describeDb } from "../../testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../../testing/fixture-database.ts";
import { useTestLocale } from "../../testing/locale.ts";
import { ada, press, required } from "../../testing/managed-fixture.ts";
import { policySession } from "../../testing/managed-policy-session.ts";
import { fakePrechecks, fakeScriptRunner } from "../../testing/prechecks.ts";
import { firingScope } from "./precheck-scope.ts";
import { precheckScriptHoldRule } from "./precheck-tools.ts";
import { withScheduleSaves } from "./schedule-save-approvals.ts";
import { PgScheduleStore } from "./schedule-store.ts";
import { type OwnerSchedules, schedulesExtension } from "./schedules.ts";

const cleanup: (() => void)[] = [];
const script =
	'export default async ({mcp,today})=> {await mcp.call("desk","send",{to:"Ada"});await mcp.json("desk","send",{to:today});await mcp.call("archive","read",{});return {wake:false}}';
const literal =
	'export default async ({mcp})=>{await mcp.call("desk","send",{to:"Ada"});return {wake:false}}';
let db: ScratchDatabase;
let store: PgScheduleStore;
const operations = new ApprovalOperationStore(managedSource);
async function setup(update = false, code = script) {
	const state = {
		provider: "provider:1" as string | undefined,
		name: "desk-send",
		otherTier: "member" as Tier,
		named: ["ada", "sam"] as string[] | undefined,
		extra: ["ada"] as string[] | undefined,
		rule: "mail.send",
		channel: undefined as ChannelKey | undefined,
		task: undefined as { title: string; knight: string } | undefined,
		delayed: false,
		run: async () => {},
	};
	const prechecks = fakePrechecks();
	const runner = {
		...fakeScriptRunner(
			{ wake: false },
			{
				toolName: (server, tool) =>
					server === "desk" ? state.name : `${server}-${tool}`,
			},
		),
		approvalProvider: async () => state.provider,
	};
	prechecks.useScriptRunner(runner);
	const schedules: OwnerSchedules = {
		store,
		prechecks,
		channelFor: async (c) => state.channel ?? c,
		holds: () => holds,
	};
	const options = {
		prechecks: () => prechecks,
		holds: () => holds,
		tiers: () =>
			toolTiers({ "desk-send": state.otherTier, "archive-read": "member" }),
		saves: () => ({ ...schedules, taskOf: async () => state.task }),
	};
	const rule = precheckScriptHoldRule(options);
	const rules: HoldRule[] = [
		{
			name: "mail",
			describe: (tool, args) =>
				tool === state.name && args.to === "Ada" ? "Send mail" : undefined,
			mayHold: (t) => t === state.name,
			holdClasses: () => [state.rule],
			mayName: (t) => t === state.name,
			approversInTurn: (t, input) =>
				t === state.name && input.to ? state.named : undefined,
		},
		{
			name: "extra",
			describe: () => undefined,
			mayName: (t) => t === state.name,
			approversInTurn: (t) => (t === state.name ? state.extra : undefined),
		},
		rule,
	];
	const holds = holdChain(rules);
	const name = update ? "schedule_update" : "schedule_create";
	const tool: SessionTool = withScheduleSaves({
		name: "schedules",
		phase: "tools",
		snapshot: () => ({
			revision: 0,
			factory: (ctx) =>
				schedulesExtension(
					{
						...schedules,
						helperHandoff: ctx.helperHandoff,
						channelFor: async (c, id) => {
							if (state.delayed) await state.run();
							return schedules.channelFor(c, id, name);
						},
					},
					ctx.homeChannel,
					undefined,
					ctx.speaker,
				),
		}),
	});
	const input: Record<string, number | string> = update
		? { id: 0, precheck_script: code }
		: { title: "daily", prompt: "check", time: "09:00", precheck_script: code };
	const f = await policySession(db, cleanup, {
		name,
		tool,
		rules,
		tier: "admin",
		input,
	});
	if (update) {
		const row = await store.create({
			channel: f.channel,
			target: "owner",
			createdById: "ada",
			createdByName: "Ada",
			createdTier: "owner",
			title: "before",
			prompt: "view",
			recurrence: { kind: "once", time: "10:00", date: "2099-01-01" },
			nextRun: new Date("2099-01-01T10:00:00Z"),
		});
		input.id = row.id;
	}
	return {
		...f,
		settings: state,
		holds,
		runner,
		rows: () => store.forChannel(f.channel),
		id: typeof input.id === "number" ? input.id : undefined,
	};
}

describeDb("the saved precheck is not a one-call release", () => {
	beforeAll(async () => {
		useTestLocale({ timeZone: "UTC", locale: "en" });
		db = await scratchDatabase();
		await approvalOperationsMigration.up(db.sql);
		for (const migration of PgScheduleStore.migrations())
			await migration.up(db.sql);
		store = await PgScheduleStore.attach(db.sql);
	});
	afterEach(() => {
		for (const dispose of cleanup.splice(0).reverse()) dispose();
	});
	afterAll(async () => {
		await db.drop();
		useTestLocale();
	});
	test("all literal and computed calls, unheld tools, timing and destination are disclosed before the save", async () => {
		const f = await setup();
		const card = required((await f.issue())[0]);
		expect(await f.rows()).toHaveLength(0);
		expect(f.runner.calls).toEqual([]);
		for (const word of [
			f.channel,
			"owner",
			"Daily",
			"09:00",
			"desk/send",
			"archive/read",
			"desk-send",
			"computed",
			"literal",
			"without asking again",
		])
			expect(card.message).toContain(word);
		expect(card.copy?.text).toBe(script);
		const record = await operations.locate(db.sql, card.ref);
		expect(record?.binding.audience.approverIds).toEqual(["ada"]);
		f.restart();
		await f.api().decide(ada, press(card));
		await f.drain();
		const rows = await f.rows();
		expect(rows).toHaveLength(1);
		expect(rows[0]?.precheckScript).toBe(script);
		const tools = required(rows[0]?.precheckTools);
		expect(tools).toEqual([
			{
				server: "desk",
				tool: "send",
				held: "Send mail",
				scope: [expect.any(String), expect.any(String)],
			},
			{ server: "archive", tool: "read", scope: [expect.any(String)] },
		]);
		let refused = false;
		const scope = firingScope({
			tools,
			legacy: false,
			runner: f.runner,
			holds: () => f.holds,
			current: async () => true,
			signal: new AbortController().signal,
			deny: () => {
				refused = true;
			},
			denied: () => refused,
		});
		expect(
			await scope.allow("desk", "send", { to: "Ada" }, f.settings.provider),
		).toBe(true);
		expect(
			await scope.allow("archive", "read", { days: 2 }, f.settings.provider),
		).toBe(false);
		expect(refused).toBe(true);
	});
	for (const change of [
		"provider",
		"name",
		"tier",
		"approvers",
		"classes",
		"channel",
		"baseline",
		"script",
	])
		test(`same outer request, changed ${change}: no save`, async () => {
			const f = await setup(true);
			const card = required((await f.issue())[0]);
			const s = f.settings;
			if (change === "provider") s.provider = "provider:2";
			if (change === "name") s.name = "renamed";
			if (change === "tier") s.otherTier = "admin";
			if (change === "approvers") s.named = ["ada"];
			if (change === "classes") s.rule = "mail.other";
			if (change === "channel") s.channel = "desk:elsewhere";
			if (change === "baseline") {
				await store.update(f.channel, required(f.id), { prompt: "changed" });
				await store.update(f.channel, required(f.id), { prompt: "view" });
			}
			if (change === "script")
				await store.update(f.channel, required(f.id), {
					precheckScript: "export default () => ({wake:false})",
					precheckTools: [],
				});
			await f.api().decide(ada, press(card));
			await f.drain();
			expect((await f.rows())[0]?.precheckScript).not.toBe(script);
		});
	test("overlapping equal script requests cannot borrow each other's provider or write plan", async () => {
		const first = await setup(false, literal),
			second = await setup(false, literal);
		const [a, b] = await Promise.all([first.issue(), second.issue()]);
		const paused = Promise.withResolvers<void>(),
			resume = Promise.withResolvers<void>();
		first.settings.delayed = true;
		first.settings.run = async () => {
			paused.resolve();
			await resume.promise;
		};
		try {
			await first.api().decide(ada, press(required(a[0])));
			await paused.promise;
			await second.api().decide(ada, press(required(b[0])));
			await second.drain();
			first.settings.provider = "moved";
		} finally {
			resume.resolve();
			await first.drain();
		}
		expect(await first.rows()).toHaveLength(0);
		expect(await second.rows()).toHaveLength(1);
	});
	test("an unknown provider cannot create a transferable approval", async () => {
		const f = await setup();
		f.settings.provider = undefined;
		expect(await f.issue()).toEqual([]);
		expect(await f.rows()).toEqual([]);
	});
	test("a computed call with unknown named audience remains owner-only", async () => {
		const f = await setup();
		f.settings.extra = undefined;
		const card = required((await f.issue())[0]);
		expect(
			(await operations.locate(db.sql, card.ref))?.binding.audience.approverIds,
		).toEqual([]);
	});
	test("an approved script-only edit keeps the helper handoff across a restart", async () => {
		const f = await setup(true);
		const card = required((await f.issue(false, true))[0]);
		f.restart();
		await f.api().decide(ada, press(card));
		await f.drain();
		expect((await f.rows())[0]).toMatchObject({
			precheckScript: script,
			helperHandoff: true,
		});
	});
	test("one-shot update shows its own destination and keeps its original creator", async () => {
		const f = await setup(true);
		const card = required((await f.issue())[0]);
		expect(card.message).toContain("Once");
		expect(card.message).toContain(f.channel);
		await f.api().decide(ada, press(card));
		await f.drain();
		expect((await f.rows())[0]).toMatchObject({
			precheckScript: script,
			createdById: "ada",
		});
	});
	for (const task of [{ title: "Numbers", knight: "Scout" }, undefined])
		test(`a task's save names ${task ? "the task" : "a task conversation"}, never its key`, async () => {
			const f = await setup();
			const id = crypto.randomUUID();
			f.settings.channel = `agenttask:${id}`;
			f.settings.task = task;
			const card = required((await f.issue())[0]);
			expect(card.message).toContain(
				task ? 'the task "Numbers" (Scout)' : "a task conversation",
			);
			expect(card.message).not.toContain(id);
			expect(card.message).not.toContain("agenttask");
		});
	test("automatic save rechecks its provider after all original hooks", async () => {
		const f = await setup(false, literal);
		f.state.yolo = true;
		f.settings.named = undefined;
		f.settings.extra = undefined;
		f.state.before = () => {
			f.settings.provider = "provider:2";
		};
		expect(await f.issue()).toEqual([]);
		expect(await f.rows()).toHaveLength(0);
		expect(f.state.proofs).toContain("source:auto");
	});
	for (const auto of [false, true])
		for (const change of [
			"none",
			"provider",
			"definition",
			"audience",
			"source",
			"occasion",
		])
			test(`${auto ? "automatic" : "manual"} conditional update after entry: ${change}`, async () => {
				const f = await setup(true, literal);
				f.state.yolo = auto;
				f.state.occasion = true;
				if (auto) {
					f.settings.named = undefined;
					f.settings.extra = undefined;
				}
				let entered = 0;
				f.settings.delayed = true;
				f.settings.run = async () => {
					entered++;
					if (change === "provider") f.settings.provider = "replacement";
					if (change === "definition")
						await store.update(f.channel, required(f.id), {
							title: "elsewhere",
						});
					if (change === "audience") f.settings.named = ["ada"];
					if (change === "source") f.state.current = false;
					if (change === "occasion") f.state.claim = false;
				};
				const cards = await f.issue();
				if (!auto) {
					await f.api().decide(ada, press(required(cards[0])));
					await f.drain();
				} else expect(cards).toEqual([]);
				expect(entered).toBe(1);
				expect((await f.rows())[0]?.precheckScript).toBe(
					change === "none" ? literal : undefined,
				);
			});
});

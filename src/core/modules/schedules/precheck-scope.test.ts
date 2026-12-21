import { afterAll, beforeAll, expect, test } from "bun:test";
import { silentLogger } from "../../kernel/log.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { runsAsCreator } from "../../testing/background.ts";
import { describeDb } from "../../testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../../testing/fixture-database.ts";
import { useTestLocale } from "../../testing/locale.ts";
import { required } from "../../testing/managed-fixture.ts";
import { fakePrechecks, fakeScriptRunner } from "../../testing/prechecks.ts";
import { PgScheduleStore } from "./schedule-store.ts";
import { callScheduleTool } from "./schedule-tools.ts";
import { Scheduler } from "./scheduler.ts";

const script =
	'export default ({mcp}) => mcp.call("desk", "summary", {period:"weekly", teams:[1,2]})';
const channel = "desk:work";
const start = new Date("2026-06-01T08:00:00Z");
const approved = { teams: [1, 2], period: "weekly" };
let db: ScratchDatabase;
let store: PgScheduleStore;

async function setup(source = script) {
	const state = {
		now: new Date(+start + 3600000),
		provider: "desk-v1" as string | undefined,
		creator: "ada",
		held: true,
		enabled: true,
		input: { period: "monthly", teams: [1, 2] },
		after: async () => {},
		dispatched: 0,
		turns: 0,
		publicNotes: 0,
		notices: [] as string[][],
	};
	const prechecks = fakePrechecks();
	const runner = fakeScriptRunner(async (_, context) => {
		const attempt = async () =>
			!context.scope ||
			(await context.scope.allow(
				"desk",
				"summary",
				state.input,
				state.provider,
			));
		if (await attempt()) state.dispatched++;
		else {
			state.input = approved;
			if (await attempt()) state.dispatched++;
		}
		await state.after();
		return { wake: true, context: "ready" };
	});
	prechecks.useScriptRunner({
		...runner,
		checksScope: true,
		approvalProvider: async () => state.provider,
	});
	const holds = () => (_name: string, input: Record<string, unknown>) =>
		state.held && input.period ? "review summary" : undefined;
	const ctx = {
		store,
		channel,
		target: PERSONAL_TARGET,
		now: start,
		author: { principalId: "ada", id: "ada", name: "Ada", tier: "owner" },
		prechecks,
		holds,
	} as const;
	await callScheduleTool(ctx, "schedule_create", {
		title: "summary",
		prompt: "read",
		time: "09:00",
		precheck_script: source,
	});
	const row = required((await store.forChannel(channel))[0]);
	const scheduler = new Scheduler({
		store,
		prechecks,
		holds,
		logger: silentLogger(),
		now: () => state.now,
		runner: {
			runsAs: async (schedule) =>
				state.enabled
					? runsAsCreator({ ...schedule, createdById: state.creator })
					: { skipped: "disabled" },
			runScheduled: async () => {
				state.turns++;
				return { status: "ran" };
			},
		},
		notify: async () => {
			state.publicNotes++;
		},
		directChannels: {
			notify: async (origin, principal, text) => {
				state.notices.push([origin, principal, text]);
				return false;
			},
		},
	});
	return {
		row,
		state,
		scheduler,
		runner,
		tick: async () => {
			await scheduler.tick();
			await scheduler.idle();
		},
	};
}

describeDb("scheduled precheck scope", () => {
	beforeAll(async () => {
		useTestLocale({ timeZone: "UTC", locale: "en" });
		db = await scratchDatabase();
		for (const migration of PgScheduleStore.migrations())
			await migration.up(db.sql);
		store = await PgScheduleStore.attach(db.sql);
	});
	afterAll(async () => {
		await db.drop();
		useTestLocale();
	});
	test("different arguments refuse this occurrence even if the runner retries and returns wake; next match runs", async () => {
		const { state, row, tick, runner } = await setup();
		await tick();
		await tick();
		expect([state.dispatched, state.turns, state.publicNotes]).toEqual([
			0, 0, 0,
		]);
		expect(state.notices).toHaveLength(1);
		expect(state.notices[0]?.slice(0, 2)).toEqual([channel, "ada"]);
		expect(state.notices[0]?.[2]).toContain("approval");
		const next = required(await store.get(row.id));
		expect(next.lastStatus).toContain("skipped");
		expect(JSON.stringify([state.notices, next.lastStatus])).not.toMatch(
			/weekly|monthly|teams/,
		);
		expect(runner.calls).toHaveLength(1);
		state.now = next.nextRun;
		state.input = approved;
		await tick();
		expect([state.dispatched, state.turns, state.notices.length]).toEqual([
			1, 1, 1,
		]);
		await store.remove(row.id);
	});
	test("name-only unheld tools still run for a matching unheld call, not changed or newly held inputs", async () => {
		const { state, row, tick, scheduler } = await setup();
		await store.update(channel, row.id, {
			precheckScript: script,
			precheckTools: [{ server: "desk", tool: "summary" }],
		});
		state.held = false;
		state.input = approved;
		await tick();
		expect([state.dispatched, state.turns, state.notices.length]).toEqual([
			1, 1, 0,
		]);
		state.now = required(await store.get(row.id)).nextRun;
		state.input = { ...approved, period: "monthly" };
		await tick();
		expect([state.dispatched, state.turns, state.notices.length]).toEqual([
			1, 1, 1,
		]);
		state.now = required(await store.get(row.id)).nextRun;
		state.held = true;
		state.input = approved;
		await tick();
		expect([state.dispatched, state.turns, state.notices.length]).toEqual([
			1, 1, 2,
		]);
		await scheduler.stop();
		await store.remove(row.id);
	});
	for (const change of [
		"provider",
		"unknown",
		"computed held",
		"names only",
		"creator",
		"edit",
		"stop",
		"disabled",
		"throw",
	]) {
		test(`${change}: no call or turn, notify only the verified requester`, async () => {
			await db.sql`TRUNCATE schedules`;
			const { state, row, tick, scheduler } = await setup(
				change === "computed held"
					? 'export default ({mcp,today}) => mcp.call("desk","summary",{period:today})'
					: script,
			);
			if (change === "provider" || change === "unknown") {
				state.provider = change === "provider" ? "desk-v2" : undefined;
				state.input = approved;
			}
			if (change === "names only")
				await store.update(channel, row.id, {
					precheckScript: script,
					precheckTools: [
						{ server: "desk", tool: "summary", held: "review summary" },
					],
				});
			state.after = async () => {
				if (change === "creator") state.creator = "other";
				if (change === "disabled") state.enabled = false;
				if (change === "edit")
					await store.update(channel, row.id, { prompt: "changed" });
				if (change === "stop") void scheduler.stop();
				if (change === "throw") throw new Error("monthly");
			};
			await tick();
			expect([state.dispatched, state.turns, state.publicNotes]).toEqual([
				0, 0, 0,
			]);
			expect(state.notices).toHaveLength(
				["creator", "edit", "stop", "disabled"].includes(change) ? 0 : 1,
			);
			expect((await store.get(row.id))?.lastStatus).not.toContain("monthly");
			await scheduler.stop();
		});
	}
});

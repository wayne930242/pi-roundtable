import { afterAll, beforeAll, expect, test } from "bun:test";
import { type StandingRecurrence, taskLedger } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	StandingRequestsView,
	StandingRequestView,
	StandingView,
	TaskDetailView,
	TaskTurnView,
} from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";
import { coordinator } from "./standing-draft-fixture.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
const monthly = {
	kind: "monthly-last-weekday",
	weekday: "fri",
	time: "16:00",
} as const;
const once = { kind: "once", date: "2099-06-01", time: "08:15" } as const;
const schedules: StandingRecurrence[] = [
	monthly,
	once,
	{ kind: "weekly", weekdays: ["fri", "mon"], time: "08:30" },
	{ kind: "every", everyDays: 2, startDate: "2099-01-01", time: "12:00" },
];
const draft = {
	duplicateCheck: "Earlier audit complete. No merge.",
	document: "Audit new issues.",
};
describeDb("coordinator drafts standing settings without applying them", () => {
	let app: App;
	let tool: Awaited<ReturnType<typeof coordinator>>;
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
		tool = await coordinator(app);
	}, 30000);
	afterAll(async () => app?.stop());
	function http(path: string, body?: unknown, who = "owner") {
		return rest(app, path, {
			who,
			headers: { "x-task-principal": encodeURIComponent(app.principal(who)) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	}
	async function read<T = StandingRequestView>(
		path: string,
		body?: unknown,
	): Promise<T> {
		const res = await http(path, body);
		expect(res.status).toBe(200);
		return JSON.parse(await res.text());
	}
	async function pending(handoff = false) {
		const task = await app.book.create({
			title: "Audit",
			assignee: "scout",
			...(handoff && { work: {} }),
		});
		const base = `tasks/${task.id}/standing`;
		const list = `${base}/requests`;
		const request = await read(list, { requestId: crypto.randomUUID() });
		const exact = `${list}/${request.id}`;
		const input = {
			action: "review",
			id: request.id,
			version: 1,
			taskId: task.id,
			taskVersion: task.version,
			...draft,
			assignee: "old",
			schedules,
		};
		const confirm = {
			version: 2,
			taskVersion: task.version,
			source: null,
			document: "Edited duties",
			assignee: "scout",
			schedules: [once],
		};
		return { task, request, input, base, list, exact, confirm };
	}
	test("private receipt and owner reads preserve every slot; only the edited confirmation takes effect", async () => {
		const { task, request, input, base, list, exact, confirm } =
			await pending();
		const before = app.turns.length;
		const expected = {
			...request,
			version: 2 as const,
			review: {
				agent: "guide",
				taskVersion: task.version,
				...draft,
				schedules,
				assignee: "old",
			},
		};
		const [receipt, replay] = await Promise.all([
			tool.execute("draft", input),
			tool.execute("retry", input),
		]);
		expect(await read(exact)).toEqual(expected);
		expect(receipt).toMatchObject({ details: { privateTo: app.owner } });
		expect(JSON.parse(receipt.content[0]?.text ?? "null")).toEqual(expected);
		expect(replay).toEqual(receipt);
		expect((await read<StandingRequestsView>(list)).requests).toEqual([
			expected,
		]);
		expect(await (await http(exact, undefined, "other")).text()).not.toContain(
			draft.document,
		);
		expect(await app.book.get(task.id)).toEqual({
			...task,
			standingPending: true,
			standingDecision: true,
			// What the coordinator found stands on the card too.
			check: expect.objectContaining({ state: "reviewed", fresh: false }),
		});
		expect(await app.book.standingSchedules?.(task.id)).toEqual([]);
		expect(await app.book.standingSettings?.(task.id)).toBeUndefined();
		for (const change of [
			{ assignee: "scout" },
			{ assignee: undefined },
			{ schedules: undefined },
			{ schedules: [...schedules].reverse() },
			{ schedules: [{ ...monthly, weekday: "mon" }, ...schedules.slice(1)] },
		]) {
			expect(
				await tool.execute("rewrite", { ...input, ...change }),
			).toMatchObject({ isError: true });
		}
		const saved = await read(`${exact}/confirm`, confirm);
		expect(saved).toMatchObject({
			status: "confirmed",
			version: 3,
			review: expected.review,
		});
		expect(await read(`${exact}/confirm`, confirm)).toEqual(saved);
		const standing = await read<StandingView>(base);
		expect(standing.settings).toMatchObject({
			...confirm,
			assignmentVersion: task.assignmentVersion,
		});
		expect(standing.schedules).toHaveLength(1);
		expect(await app.book.get(task.id)).toMatchObject({
			assignee: "scout",
			description: confirm.document,
		});
		expect(app.turns).toHaveLength(before);
	});
	test("the reviewed handoff opens the edited overview before the first explicit dispatch", async () => {
		const { task, input, base, exact, confirm } = await pending(true);
		const before = app.turns.length;
		await tool.execute("propose", input);
		const edited = { ...confirm, assignee: "old" };
		expect((await read(`${exact}/confirm`, edited)).status).toBe("confirmed");
		const { settings, schedules } = await read<StandingView>(base);
		expect(settings).toMatchObject({
			...edited,
			assignmentVersion: task.version + 1,
		});
		expect(schedules).toMatchObject([{ slot: 0, recurrence: once }]);
		const path = `tasks/${task.id}`;
		const shown = await read<TaskDetailView>(path);
		expect(shown.standing).toBe(true);
		expect(shown.standingPending).toBeUndefined();
		expect(shown.standingReview).toBeUndefined();
		expect(shown.assignmentVersion).toBe(settings.assignmentVersion);
		expect(shown.sessions).toHaveLength(0);
		expect(app.turns).toHaveLength(before);
		const started = await read<TaskTurnView>(`${path}/start`, {
			version: shown.version,
			assignmentVersion: shown.assignmentVersion,
			requestId: crypto.randomUUID(),
		});
		expect(started.status).toBe("answered");
		expect(app.turns).toHaveLength(before + 1);
		expect(app.turns.at(-1)?.agent?.name).toBe(edited.assignee);
		expect(app.turns.at(-1)?.text).toEndWith(edited.document);
	});
	test("invalid names, invalid or foreign timing fields and list writes leave the request unspent", async () => {
		const { input, request, exact } = await pending();
		for (const change of [
			{ assignee: "missing" },
			{ assignee: " " },
			{ assignee: null },
			{ schedules: [] },
			{ schedules: null },
			{ schedules: "Friday" },
			{ schedules: [{ ...monthly, weekday: "friday" }] },
			{ schedules: [{ ...monthly, time: "24:00" }] },
			{ schedules: [monthly, { ...once, date: "2099-02-29" }] },
			{ schedules: [{ ...once, date: "2000-01-01" }] },
			{ schedules: [{ ...once, instant: "2099-07-01T08:15:00.000Z" }] },
			{ schedules: [{ ...once, agent: "scout" }] },
			{
				schedules: [
					{ kind: "weekly", time: "16:00", weekdays: ["fri", "fri"] },
				],
			},
			{
				schedules: [
					{
						kind: "every",
						everyDays: 366,
						startDate: once.date,
						time: once.time,
					},
				],
			},
			{ source: null },
			{ assigneeGeneration: "spoof" },
		])
			expect(
				await tool.execute("invalid", { ...input, ...change }),
			).toMatchObject({ isError: true });
		expect(
			await tool.execute("list", { action: "list", schedules }),
		).toMatchObject({ isError: true });
		expect(await read(exact)).toEqual(request);
	});
	test("legacy review remains manual and cannot gain suggestions on replay or migration rerun", async () => {
		const { input, exact, confirm } = await pending();
		const { assignee, schedules, ...legacy } = input;
		const receipt = await tool.execute("save", legacy);
		const migration = taskLedger().migrations?.find(
			(m) => m.name === "standing-review-draft",
		);
		if (!migration) throw new Error("no standing-review-draft migration");
		await migration.up(app.host.context.database());
		expect(await tool.execute("retry", legacy)).toEqual(receipt);
		for (const change of [{ assignee }, { schedules }])
			expect(
				await tool.execute("replace", { ...legacy, ...change }),
			).toMatchObject({ isError: true });
		expect((await read(exact)).review).toEqual({
			...draft,
			agent: "guide",
			taskVersion: input.taskVersion,
		});
		expect((await read(`${exact}/confirm`, confirm)).status).toBe("confirmed");
	});
	test("reusing a suggested name cannot route the draft to the replacement; the original receipt survives", async () => {
		const { task, input, exact, confirm } = await pending();
		const receipt = await tool.execute("save", input);
		expect(await read(exact)).toMatchObject({
			version: 2,
			review: { assignee: "old" },
		});
		const sql = app.host.context.database();
		const changed =
			await sql`UPDATE agents SET created_at=created_at + interval '1 second'
			WHERE guild_id=(SELECT team_id FROM ledger_tasks WHERE id=${task.id}) AND name='old' RETURNING name`;
		expect(changed).toHaveLength(1);
		expect(await tool.execute("replay", input)).toEqual(receipt);
		expect(
			(await http(`${exact}/confirm`, { ...confirm, assignee: "old" })).status,
		).toBe(400);
		expect(await app.book.get(task.id)).toEqual({
			...task,
			standingPending: true,
			standingDecision: true,
			// What the coordinator found stands on the card too.
			check: expect.objectContaining({ state: "reviewed", fresh: false }),
		});
		expect(await app.book.standingSchedules?.(task.id)).toEqual([]);
		expect((await read(`${exact}/confirm`, confirm)).status).toBe("confirmed");
	});
});

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TurnRequest } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	StandingRequestView,
	TaskDetailView,
	TasksView,
	TaskTurnView,
} from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { actions, bootHandoff } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
const weekly = { kind: "weekly", weekdays: ["mon", "thu"], time: "08:00" };
const findings = {
	duplicateCheck: "Nothing alike",
	document: "Draft ten questions.",
};
const wish = (over: object = {}) => ({
	requestId: crypto.randomUUID(),
	title: "Year-end survey",
	assignee: "scout",
	...over,
});

describeDb("owner routes of the coordinator's check", () => {
	let app: App;
	/** What the coordinator submits; nothing leaves the check without findings. */
	let submits: Record<string, unknown> | undefined;
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true, reviewNewTasks: true });
		app.controls.during = async (turn: TurnRequest) => {
			const tool = (await actions(app.host, turn, "tool:task_check")).get(
				"task_check",
			);
			if (tool && submits)
				await tool.execute("check", { action: "submit", ...submits });
		};
	}, 30_000);
	afterAll(async () => app?.stop());
	afterEach(() => {
		submits = findings;
	});
	submits = findings;

	const http = (url: string, body?: unknown, who = "owner") =>
		rest(app, url, {
			who,
			headers: { "x-task-principal": encodeURIComponent(app.principal(who)) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	async function ok<T = TaskDetailView>(url: string, body?: unknown) {
		const response = await http(url, body);
		expect(response.status).toBe(200);
		return JSON.parse(await response.text()) as T;
	}
	const status = async (url: string, body: unknown, who?: string) =>
		(await http(url, body, who)).status;
	async function settled(id: string) {
		for (let left = 300; left > 0; left--) {
			const task = await ok(`tasks/${id}`);
			if (task.check && task.check.state !== "checking")
				return { ...task, check: task.check };
			await Bun.sleep(10);
		}
		throw new Error("the check did not end");
	}
	const made = async (over?: object) =>
		settled((await ok("tasks", wish(over))).id);
	const work = () => app.turns.filter((turn) => turn.agent?.name === "scout");
	const at = (task: Awaited<ReturnType<typeof settled>>, action: string) =>
		`tasks/${task.id}/check/${task.check.id}/${action}`;
	const decision = (task: Awaited<ReturnType<typeof settled>>) => ({
		version: task.check.version,
		taskVersion: task.version,
		title: task.title,
		document: "Draft twelve questions.",
		assignee: "scout",
	});

	test("the owner confirms once, at the versions he saw, and starts it exactly once", async () => {
		expect((await ok<TasksView>("tasks?limit=10")).checks).toBe(true);
		const before = work().length;
		const task = await made();
		expect(task).toMatchObject({
			assignee: "scout",
			sessions: [],
			check: { state: "reviewed", fresh: true, review: findings },
		});
		const { tasks } = await ok<TasksView>("tasks?limit=10");
		const listed = tasks.find(({ id }) => id === task.id);
		expect(listed?.check).toMatchObject({ state: "reviewed" });
		expect(listed?.check).not.toHaveProperty("review");

		const input = decision(task);
		const start = (version: number, assignmentVersion: number) => ({
			version,
			assignmentVersion,
			requestId: crypto.randomUUID(),
		});
		// Nobody else, not at an older version, and nothing starts before it.
		expect(await status(at(task, "confirm"), input, "other")).toBe(404);
		expect(await status(at(task, "confirm"), { ...input, version: 99 })).toBe(
			409,
		);
		expect(
			await status(at(task, "confirm"), { ...input, taskVersion: 99 }),
		).toBe(409);
		expect(await status(at(task, "confirm"), { ...input, run: true })).toBe(
			400,
		);
		expect(
			await status(
				`tasks/${task.id}/start`,
				start(task.version, task.assignmentVersion),
			),
		).toBe(409);
		const saved = await ok(at(task, "confirm"), input);
		expect(saved).toMatchObject({ description: "Draft twelve questions." });
		expect(saved).not.toHaveProperty("check");
		expect(work()).toHaveLength(before);
		// Sent again after a lost answer it is the same decision.
		expect(await ok(at(task, "confirm"), input)).toEqual(saved);
		const both = await Promise.all(
			[1, 2].map(() =>
				status(
					`tasks/${task.id}/start`,
					start(saved.version, saved.assignmentVersion),
				),
			),
		);
		expect(both.sort()).toEqual([200, 409]);
		expect(work()).toHaveLength(before + 1);
		expect((await ok(`tasks/${task.id}`)).sessions).toHaveLength(1);
	});

	test("a request sent again after a lost answer makes no second task and no second check", async () => {
		const input = wish();
		const [one, two] = await Promise.all([
			ok("tasks", input),
			ok("tasks", input),
		]);
		expect(one?.id).toBe(two?.id ?? "");
		const task = await settled(one?.id ?? "");
		expect((await ok("tasks", input)).id).toBe(task.id);
		const looks = app.turns.filter((turn) => turn.text.includes(task.id));
		expect(looks).toHaveLength(1);
	});

	test("a check without findings is tried again; a cancelled one is archived", async () => {
		submits = undefined;
		const task = await made();
		expect(task.check).toMatchObject({
			state: "failed",
			failure: "unfinished",
		});
		const version = { version: task.check.version };
		expect(await status(at(task, "retry"), version, "other")).toBe(404);
		expect(await status(at(task, "retry"), { version: 99 })).toBe(409);
		submits = findings;
		expect((await ok(at(task, "retry"), version)).check).toMatchObject({
			state: "checking",
		});
		const again = await settled(task.id);
		expect(again.check.state).toBe("reviewed");
		expect(await status(at(task, "cancel"), version)).toBe(409);
		const drop = { version: again.check.version };
		const gone = await ok(at(again, "cancel"), drop);
		expect(gone).toMatchObject({ status: "archived", sessions: [] });
		expect(await ok(at(again, "cancel"), drop)).toEqual(gone);
	});

	test("a standing wish keeps its times, and is confirmed as every standing request", async () => {
		submits = { ...findings, assignee: "scout", schedules: [weekly] };
		expect(await status("tasks", wish({ title: " " }))).toBe(400);
		expect(
			await status(
				"tasks",
				wish({ schedules: [{ kind: "once", date: "2001-01-01", time: "8" }] }),
			),
		).toBe(400);
		const task = await made({ schedules: [weekly] });
		const { request = "", schedules } = task.check;
		expect(schedules).toEqual([weekly] as never);
		const path = `tasks/${task.id}/standing/requests/${request}`;
		expect(await ok<StandingRequestView>(path)).toMatchObject({
			version: 2,
			review: { ...findings, schedules: [weekly] },
		});
		// Its decision is not made here.
		expect(await status(at(task, "confirm"), decision(task))).toBe(400);
		await ok(`${path}/confirm`, {
			version: 2,
			taskVersion: task.version,
			source: null,
			document: findings.document,
			assignee: "scout",
			schedules: [weekly],
		});
		const saved = await ok(`tasks/${task.id}`);
		expect(saved).toMatchObject({ standing: true, sessions: [] });
		expect(saved).not.toHaveProperty("check");
	});
});

test("a host without the option keeps making tasks as before", async () => {
	const app = await bootHandoff({ campaigns: true });
	try {
		const headers = {
			"x-task-principal": encodeURIComponent(app.principal("owner")),
		};
		const listed = await rest(app, "tasks?limit=10", { who: "owner", headers });
		expect(await listed.json()).not.toHaveProperty("checks");
		const post = (body: object) =>
			rest(app, "tasks", {
				who: "owner",
				headers,
				method: "POST",
				body: JSON.stringify(body),
			});
		const task = (await (await post(wish())).json()) as TaskDetailView;
		expect(task).not.toHaveProperty("check");
		expect(task).not.toHaveProperty("work");
		expect((await post(wish({ schedules: [weekly] }))).status).toBe(400);
		const started = await rest(app, `tasks/${task.id}/sessions`, {
			who: "owner",
			headers,
			method: "POST",
			body: JSON.stringify({ version: 1, assignmentVersion: 1 }),
		});
		expect(started.status).toBe(200);
		expect((await started.json()) as TaskTurnView).toMatchObject({
			version: 2,
		});
	} finally {
		await app.stop();
	}
}, 30_000);

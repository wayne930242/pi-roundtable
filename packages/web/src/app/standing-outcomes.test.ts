import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskLedger, TaskLedgerView, TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { StandingView, TasksView } from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

const once = { kind: "once", date: "2099-05-02", time: "12:00" } as const;

describeDb("standing board evidence", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	let forOwner: TaskLedger["forOwner"];
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
		forOwner = app.ledger.forOwner;
	}, 30000);
	afterAll(async () => app?.stop());
	afterEach(() => {
		app.ledger.forOwner = forOwner;
		delete app.controls.during;
		delete app.controls.verify;
	});
	function observe(fn: (book: TaskLedgerView) => void) {
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			fn(book);
			return book;
		};
	}
	const get = (path: string, who = "owner") =>
		rest(app, path, {
			who,
			headers: { "x-task-principal": encodeURIComponent(app.principal(who)) },
		});
	async function read<T>(path: string) {
		const res = await get(path);
		expect(res.status).toBe(200);
		return (await res.json()) as T;
	}
	async function confirm(task: TaskSummary, source: string | null = null) {
		const request = await app.book.requestStanding?.({
			taskId: task.id,
			requestId: crypto.randomUUID(),
		});
		if (!request) throw new Error("missing request");
		await app.book.confirmStanding?.({
			id: request.id,
			version: request.version,
			taskId: task.id,
			taskVersion: task.version,
			source,
			document: "Review the sources",
			assignee: "scout",
			schedules: [once, once, once],
		});
		await app.book.changeStandingSchedule?.(task.id, 0, "remove");
		await app.book.changeStandingSchedule?.(task.id, 1, "pause");
		return (await app.book.standingSettings?.(task.id))?.timeZone;
	}

	test("one aggregate per authorized listing, not per row, slot, session or todo", async () => {
		const task = await app.book.change(
			await app.book.create({ title: "count first", assignee: "scout" }),
			{ kind: "newSession" },
		);
		const id = task.sessions[0]?.conversationId;
		if (!id || !app.team.taskConversation) throw new Error("missing session");
		const chat = await app.team.taskConversation(app.speaker, app.book, id);
		expect((await chat.run("first")).ok).toBe(true);
		const create = (title: string) =>
			app.book.createTodo?.({ title, conversationId: id, assignee: "scout" });
		const finished = await create("done");
		if (!finished) throw new Error("missing item");
		await create("waiting");
		const timeZone = await confirm(task, id);
		await create("later");
		app.controls.during = async ({ agent, channel, speaker }) => {
			await app.ledger
				.forTurn({ agent, channel, speaker })
				.completeTodo?.(finished, "checked");
		};
		expect((await chat.run("finish")).ok).toBe(true);
		delete app.controls.during;
		const empty = await app.book.create({ title: "count second" });
		await confirm(empty);
		await app.book.changeStandingSchedule?.(empty.id, 1, "remove");
		await app.book.changeStandingSchedule?.(empty.id, 2, "remove");
		const hidden = await app.book.create({
			title: "count secret",
			work: { source: "unreadable" },
		});
		await confirm(hidden);
		const calls: string[][] = [];
		observe((book) => {
			const batch = book.ownerStandingRows;
			if (batch)
				book.ownerStandingRows = (input) => {
					calls.push([...input.taskIds]);
					return batch(input);
				};
			book.ownerStanding = book.ownerTodos = () => {
				throw new Error("per-row lookup");
			};
		});
		const before = app.turns.length;
		for (const path of ["tasks?query=count&limit=10", "tasks?query=count"]) {
			calls.length = 0;
			const { tasks } = await read<TasksView>(path);
			expect(tasks.map((row) => row.id)).toEqual([empty.id, task.id]);
			expect(tasks[0]).toMatchObject({
				nextRun: null,
				standingSummary: { scheduleCount: 0, outstandingCount: 0, timeZone },
			});
			expect(tasks[1]).toMatchObject({
				standingSummary: { scheduleCount: 2, outstandingCount: 2, timeZone },
			});
			expect(calls).toEqual([[empty.id, task.id]]);
		}
		expect(app.turns).toHaveLength(before);
	});

	test("the final source check stays bulk on an unpaged list and page-local on a page", async () => {
		const parents = new Set<string>();
		for (let n = 0; n < 3; n++) {
			const parent = await app.book.change(
				await app.book.create({ assignee: "scout" }),
				{ kind: "newSession" },
			);
			parents.add(parent.id);
			const conversationId = parent.sessions[0]?.conversationId;
			if (!conversationId) throw new Error("missing parent link");
			const source = JSON.stringify({
				kind: "task",
				taskId: parent.id,
				conversationId,
			});
			await app.book.create({ title: "linked draft", work: { source } });
		}
		const standing = await app.book.create({ title: "linked board" });
		await confirm(standing);
		let lists = 0;
		const gets: string[] = [];
		const batches: string[][] = [];
		observe((book) => {
			const { list, get, ownerStandingRows } = book;
			if (!ownerStandingRows) throw new Error("missing aggregate");
			book.list = (filter) => {
				lists++;
				return list(filter);
			};
			book.get = (id) => {
				gets.push(id);
				return get(id);
			};
			book.ownerStandingRows = (input) => {
				batches.push([...input.taskIds]);
				return ownerStandingRows(input);
			};
		});
		const path = "tasks?query=linked";
		expect((await read<TasksView>(path)).tasks).toHaveLength(4);
		expect(batches).toEqual([[standing.id]]);
		expect(gets).toEqual([]);
		expect(lists).toBe(3); // listing and two bulk source checks
		lists = batches.length = 0;
		expect((await read<TasksView>(`${path}&limit=4`)).tasks).toHaveLength(4);
		expect(batches).toEqual([[standing.id]]);
		expect(lists).toBe(0);
		expect(new Set(gets)).toEqual(parents);
	});

	test("guarded timing projection preserves only the admitted number on the exact sparse slot", async () => {
		const task = await app.book.create();
		await confirm(task);
		observe((book) => {
			const bind = book.ownerStanding;
			if (!bind) throw new Error("missing guard");
			book.ownerStanding = (guard) => {
				const scoped = bind(guard);
				const timings = scoped.standingSchedules;
				if (!timings) throw new Error("missing timings");
				scoped.standingSchedules = async (key) =>
					(await timings(key)).map((s) =>
						s.slot === 2
							? { ...s, nextRun: null, campaignNumber: 12, lease: "private" }
							: s,
					);
				return scoped;
			};
		});
		const view = await read<StandingView>(`tasks/${task.id}/standing`);
		expect(view.nextRun).toBeNull();
		expect(view.schedules[0]).not.toHaveProperty("campaignNumber");
		expect(view.schedules[1]).toMatchObject({ slot: 2, campaignNumber: 12 });
		expect(view.schedules[1]).not.toHaveProperty("lease");
	});

	test("old hosts are not probed and a revoked login withholds the aggregate", async () => {
		await confirm(await app.book.create({ title: "guarded" }));
		const path = "tasks?query=guarded&limit=1";
		observe((book) => {
			delete book.ownerStandingRows;
			book.ownerStanding = () => {
				throw new Error("unexpected probe");
			};
		});
		expect((await read<TasksView>(path)).tasks[0]).not.toHaveProperty(
			"standingSummary",
		);
		observe((book) => {
			const batch = book.ownerStandingRows;
			if (batch)
				book.ownerStandingRows = async (input) => {
					const rows = await batch(input);
					app.controls.verify = async () => "other";
					return rows;
				};
		});
		const response = await get(path);
		expect([401, 403, 404]).toContain(response.status);
		expect(await response.text()).not.toContain("guarded");
	});
});

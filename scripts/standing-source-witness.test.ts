import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type {
	ArchivedHistoryView,
	StandingRequestView,
	TaskDetailView,
} from "../packages/web/src/api-types.ts";
import { until } from "../packages/web/src/testing/app-fixture.ts";
import { rest } from "../packages/web/src/testing/e-host.ts";
import { bootHandoff } from "../packages/web/src/testing/work-handoff-host.ts";
import { agentRoomKey } from "../src/core/agents/team-keys.ts";
import { standingSchedules } from "../src/core/modules/schedules/standing.ts";
import type { LedgerTask } from "../src/core/modules/task-ledger/ledger.ts";
import {
	adoptTestDatabase,
	describeDb,
	testDatabaseUrl,
} from "../src/core/testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../src/core/testing/fixture-database.ts";

function must<T>(value: T | undefined) {
	if (!value) throw Error("missing standing source fixture");
	return value;
}

const document = "reviewed standing brief";
const once = { kind: "once", date: "2099-01-02", time: "12:00" } as const;
const dueAt = new Date("2099-01-02T12:00Z");
const inbox = (task: LedgerTask) => `tasks/${task.id}/standing/requests`;
const key = () => ({ requestId: crypto.randomUUID() });

describeDb("standing writes on source-dependent drafts", () => {
	let db: ScratchDatabase;
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	beforeAll(async () => {
		// Keep identically named room definitions in other suites out of this host.
		db = await scratchDatabase();
		const shared = testDatabaseUrl;
		try {
			adoptTestDatabase(db.url);
			app = await bootHandoff({ campaigns: true });
		} finally {
			adoptTestDatabase(shared);
		}
	}, 30_000);
	afterAll(async () => {
		try {
			await app?.stop();
		} finally {
			await db?.drop();
		}
	});
	afterEach(() => {
		delete app.controls.hide;
	});

	const http = (path: string, body?: unknown) =>
		rest(app, path, {
			who: "owner",
			headers: { "x-task-principal": encodeURIComponent(app.owner) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	const saved = async (id: string) => must(await app.book.get(id));
	const due = () => must(standingSchedules(app.ledger))(dueAt);
	async function draft(name?: string) {
		if (name)
			await app.team.createAgent(app.speaker, {
				name,
				displayName: name,
				prompt: "Source.",
			});
		const room = agentRoomKey(app.surface, name ?? "scout");
		await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "original source",
			principalId: app.owner,
		});
		const list = await http("tasks/sources");
		expect(list.status).toBe(200);
		const { entries } = (await list.json()) as ArchivedHistoryView;
		const { generation, segment } = must(entries.find((e) => e.room === room));
		const source = { kind: "room", room, generation, segment };
		const created = await http("tasks", {
			work: { source },
			description: "original brief",
			assignee: "scout",
		});
		expect(created.status).toBe(200);
		const { id } = (await created.json()) as TaskDetailView;
		return { task: await saved(id), room, segment };
	}
	async function pending(task: LedgerTask, conversationId?: string) {
		const response = await http(inbox(task), { ...key(), conversationId });
		expect(response.status).toBe(200);
		const request = (await response.json()) as StandingRequestView;
		expect(request.status).toBe("pending");
		const path = `${inbox(task)}/${request.id}`;
		const confirm = (changes?: {
			time?: string;
			source?: string;
			taskVersion?: number;
		}) =>
			http(`${path}/confirm`, {
				version: request.version,
				taskVersion: changes?.taskVersion ?? task.version,
				source: changes?.source ?? null,
				document,
				assignee: "guide",
				schedules: [{ ...once, time: changes?.time ?? once.time }],
			});
		return { request, path, confirm };
	}

	// A share lock admits the route's reads, but not the ledger writer. For
	// confirmation we can also stop at the incoming assignee's definition.
	async function waiting(
		task: LedgerTask,
		send: () => Promise<Response>,
		interrupt: () => void | Promise<void>,
		lock: "task" | "definition" = "task",
	) {
		const { sql } = db;
		let request: Promise<Response> | undefined;
		try {
			await sql.begin(async (tx) => {
				const [holder] =
					lock === "task"
						? await tx`SELECT pg_backend_pid() AS pid FROM ledger_tasks
						WHERE owner_id=${app.owner} AND id=${task.id} FOR SHARE`
						: await tx`SELECT pg_backend_pid() AS pid FROM agents
						WHERE guild_id=${app.team.teamId} AND name='guide' FOR UPDATE`;
				request = send();
				await until(async () => {
					const [blocked] = await sql`SELECT 1 FROM pg_stat_activity
						WHERE datname=current_database() AND ${holder.pid} = ANY(pg_blocking_pids(pid))
						AND query LIKE ${lock === "task" ? "%ledger_tasks%" : "%agents%"}`;
					return blocked;
				});
				await interrupt();
			});
		} finally {
			await request;
		}
		return must(request);
	}

	async function state({ id }: LedgerTask) {
		const { sql } = db;
		const [rows] =
			await sql`WITH links AS (SELECT conversation_id FROM ledger_events
			WHERE task_id=${id} AND owner_id=${app.owner}),
			requests AS (SELECT id AS request_id FROM ledger_standing_requests
			WHERE task_id=${id} AND owner_id=${app.owner})
			SELECT (SELECT count(*)::int FROM links JOIN ledger_todos USING (conversation_id)) AS todos,
				(SELECT count(*)::int FROM requests JOIN ledger_standing_outings USING (request_id)) AS outings,
				(SELECT count(*)::int FROM requests JOIN ledger_standing_dispatches USING (request_id)) AS dispatches,
				(SELECT count(*)::int FROM links JOIN ledger_campaigns USING (conversation_id)) AS campaigns,
				(SELECT count(*)::int FROM links JOIN ledger_turn_requests USING (conversation_id)) AS turns`;
		return {
			...rows,
			task: await saved(id),
			requests: must(
				await app.book.listStandingRequestsPage?.({ taskId: id, limit: 10 }),
			).requests,
			settings: await app.book.standingSettings?.(id),
			schedules: await app.book.standingSchedules?.(id),
			runnable: (await due()).length,
			deliveries: app.turns.length,
		};
	}
	async function withheld(response: Response) {
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "There is no such API." });
	}
	async function unchanged(task: LedgerTask, send: () => Promise<Response>) {
		const before = await state(task);
		let hints = 0;
		const off = await app.book.onStatusChange(() => {
			hints++;
		});
		try {
			await withheld(await send());
			expect(await state(task)).toEqual(before);
			expect(hints).toBe(0);
		} finally {
			off();
		}
	}

	for (const action of [
		"request",
		"cancel",
		"refuse",
		"confirm",
		"pause",
		"remove",
	]) {
		test(`${action}: losing the draft source while blocked leaves the ledger unchanged`, async () => {
			const { task, room } = await draft();
			let send = () => http(inbox(task), key());
			if (action !== "request") {
				const { request, path, confirm } = await pending(task);
				if (action === "pause" || action === "remove") {
					expect((await confirm()).status).toBe(200);
					const current = await saved(task.id);
					expect(current.nextRun).toEqual(dueAt);
					send = () =>
						http(`tasks/${task.id}/standing/schedules/0/${action}`, {
							id: request.id,
							taskVersion: current.version,
						});
				} else if (action === "confirm") send = confirm;
				else
					send = () => http(`${path}/${action}`, { version: request.version });
			}
			await unchanged(task, () =>
				waiting(task, send, () => {
					app.controls.hide = room;
				}),
			);
		});
	}

	test("confirmation locks the exact segment after the assignment definitions", async () => {
		const { task, room, segment } = await draft();
		const { confirm } = await pending(task);
		await unchanged(task, () =>
			waiting(
				task,
				confirm,
				async () => {
					// Fail rather than deadlock if a surface lock precedes the assignee.
					const deleted =
						await db.sql`DELETE FROM web_room_messages WHERE id IN (
				SELECT id FROM web_room_messages WHERE room=${room} AND id=${segment} FOR UPDATE SKIP LOCKED)
				RETURNING id`;
					expect(deleted).toHaveLength(1);
				},
				"definition",
			),
		);
	});

	for (const action of ["confirm", "pause", "remove"]) {
		test(`stale ${action}: an archive cannot replace the room checked before the wait`, async () => {
			const name = `origin${action}`;
			const { task } = await draft(name);
			const { request, confirm } = await pending(task);
			let stale = () => confirm({ taskVersion: task.version + 1 });
			if (action !== "confirm") {
				expect((await confirm()).status).toBe(200);
				stale = () =>
					http(`tasks/${task.id}/standing/schedules/0/${action}`, {
						id: request.id,
						taskVersion: task.version,
					});
			}
			expect((await stale()).status).toBe(409);
			await unchanged(task, () =>
				waiting(task, stale, async () => {
					await app.team.archive(undefined, name);
				}),
			);
			// A new request may use the authorized archive, even for a conflict.
			expect((await stale()).status).toBe(409);
		});
	}

	test("an accessible archive still qualifies, but its removal while waiting bars confirmation", async () => {
		const { task } = await draft("origin");
		await app.team.archive(undefined, "origin");
		const { confirm } = await pending(task);
		await unchanged(task, () =>
			waiting(task, confirm, async () => {
				await app.team.remove("origin");
				expect(app.directory.agent("origin")).toBeUndefined();
			}),
		);
	});

	test("a final synchronous exclusion rolls back even the staged schedule", async () => {
		const { task, room } = await draft();
		const { confirm, request } = await pending(task);
		const owner = app.ledger.forOwner;
		let staged = false;
		app.ledger.forOwner = (speaker) => {
			const book = owner(speaker),
				bind = must(book.ownerStanding);
			book.ownerStanding = (guard) =>
				bind({
					...guard,
					async checkSession(tx) {
						const valid = await guard.checkSession(tx);
						const [row] =
							await tx`SELECT 1 FROM ledger_standing_schedules WHERE request_id=${request.id}`;
						staged = !!row;
						app.controls.hide = room;
						return valid;
					},
				});
			return book;
		};
		try {
			await unchanged(task, confirm);
			expect(staged).toBeTrue();
		} finally {
			app.ledger.forOwner = owner;
		}
	});

	test("an authorized confirmation still commits once, and its admitted branch stays independent", async () => {
		const { task, room } = await draft();
		const { request, confirm } = await pending(task);
		const before = app.turns.length;
		const send = () => confirm({ time: "11:00" });
		const response = await waiting(task, send, () => {
			app.controls.hide = agentRoomKey(app.surface, "old");
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			id: request.id,
			status: "confirmed",
		});
		expect((await send()).status).toBe(200);
		const confirmed = await saved(task.id);
		expect(confirmed).toMatchObject({
			status: "open",
			version: task.version + 2,
			assignmentVersion: task.version + 1,
			assignee: "guide",
			description: document,
			standing: true,
		});
		expect(confirmed.history.map((event) => event.change.kind)).toEqual([
			"create",
			"assign",
			"edit",
		]);
		expect(app.turns.length).toBe(before);
		const timings = await must(standingSchedules(app.ledger))(
			new Date("2099-01-02T11:00Z"),
		);
		expect(timings).toHaveLength(1);
		app.controls.hide = room;
		const dispatch = must(await must(timings[0]).claim(undefined));
		await dispatch(() => false);
		expect(app.turns.length).toBe(before + 1);
		expect(app.turns.at(-1)?.text).toContain(document);
		const live = await saved(task.id);
		expect(live.admittedBranch).toBeTrue();
		expect(live.work?.initial).toBeUndefined();
		const removed = await http(`tasks/${task.id}/standing/schedules/0/remove`, {
			id: request.id,
			taskVersion: live.version,
		});
		expect(removed.status).toBe(200);
		expect(await app.book.standingSchedules?.(task.id)).toEqual([]);
	});

	test("loss after commit withholds the receipt, not the confirmed settings or schedule", async () => {
		const { task, room } = await draft();
		const { request, confirm } = await pending(task);
		const owner = app.ledger.forOwner;
		app.ledger.forOwner = (speaker) => {
			const book = owner(speaker),
				bind = must(book.ownerStanding);
			book.ownerStanding = (guard) => {
				const standing = bind(guard),
					save = must(standing.confirmStanding);
				standing.confirmStanding = async (input) => {
					const receipt = await save(input);
					app.controls.hide = room;
					return receipt;
				};
				return standing;
			};
			return book;
		};
		try {
			await withheld(await confirm());
		} finally {
			app.ledger.forOwner = owner;
		}
		expect(await app.book.standingSettings?.(task.id)).toMatchObject({
			id: request.id,
			document,
		});
		expect((await saved(task.id)).nextRun).toEqual(dueAt);
	});

	test("after manual admission, hidden original work does not block a real outing or its todos", async () => {
		const { task, room } = await draft();
		const start = await http(`tasks/${task.id}/start`, {
			...key(),
			version: task.version,
			assignmentVersion: task.assignmentVersion,
		});
		expect(start.status).toBe(200);
		const live = await saved(task.id);
		const conversationId = must(live.work?.initial).conversationId;
		app.controls.hide = room;
		const todo = await http(
			`tasks/${task.id}/campaigns/${conversationId}/todos`,
			{
				title: "outstanding",
				assignee: "scout",
			},
		);
		expect(todo.status).toBe(200);
		const { confirm } = await pending(live, conversationId);
		const response = await confirm({ source: conversationId });
		expect(response.status).toBe(200);
		const board = await http(`tasks/${task.id}/todos`);
		expect(board.status).toBe(200);
		expect(await board.json()).toMatchObject({
			todos: [{ title: "outstanding" }],
		});
	});
});

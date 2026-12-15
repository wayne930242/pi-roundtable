import { afterAll, beforeAll, expect, test } from "bun:test";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import { describeDb } from "../../testing/database.ts";
import { appRooms } from "../../testing/prompt-capture-rooms.ts";
import { type TestHost, testHost } from "../../testing/test-host.ts";
import type { LedgerTask, TaskLedgerView } from "./ledger.ts";

async function session(book: TaskLedgerView, existing?: LedgerTask) {
	const task = await book.change(
		existing ?? (await book.create({ assignee: "scout" })),
		{ kind: "newSession" },
	);
	const id = task.sessions.at(-1)?.conversationId;
	if (!id) throw new Error("missing task session");
	return { task, id };
}

const rename = {
	kind: "edit",
	title: "New title 🌿",
	description: "",
} as const;

describeDb("status card revisions on a task rename", () => {
	const team = crypto.randomUUID();
	let host: TestHost;
	let book: TaskLedgerView;
	let other: TaskLedgerView;
	beforeAll(async () => {
		host = await testHost({
			discord: false,
			config: {
				team: { id: team },
				access: {
					owners: [
						{ name: "Ada", principal: "ada" },
						{ name: "Bo", principal: "bo" },
					],
				},
				coordinator: "guide",
				agents: ["guide", "scout"].map((name) => ({
					name,
					displayName: name,
					prompt: "Check the totals.",
				})),
			},
			plugins: [taskLedger(), appRooms],
		});
		const { services } = host.context;
		const { directory } = services.get(AGENTS);
		const deadline = Date.now() + 3000;
		while (!directory.agent("scout") && Date.now() < deadline)
			await Bun.sleep(10);
		const ledger = services.get(TASK_LEDGER);
		const identity = services.get(IDENTITY);
		book = ledger.forOwner(await identity.speakerFor("ada"));
		other = ledger.forOwner(await identity.speakerFor("bo"));
	}, 20000);
	afterAll(async () => host?.stop());

	test("one committed hint refreshes every started conversation in place, including past assignments, only in this book", async () => {
		const past = await session(book);
		const retired = await book.startRun(past.id);
		const unrelated = await session(book);
		await book.startRun(unrelated.id);
		const assigned = await book.change(past.task, {
			kind: "assign",
			agent: "guide",
		});
		const active = await session(book, assigned);
		const { task } = await session(book, active.task);
		const live = await book.startRun(active.id);
		expect(await live.update(6, "writing")).toBe(true);

		// Task ids are unique within a book, not across owners.
		const foreign = await session(other);
		const sql = host.context.database();
		await sql.begin(async (tx) => {
			await tx`UPDATE ledger_tasks SET id = ${task.id}
				WHERE team_id = ${team} AND owner_id = 'bo' AND id = ${foreign.task.id}`;
			await tx`UPDATE ledger_events SET task_id = ${task.id}
				WHERE team_id = ${team} AND owner_id = 'bo' AND task_id = ${foreign.task.id}`;
		});
		await other.startRun(foreign.id);
		const elsewhere = await other.statusCards();
		expect(elsewhere.at(-1)?.taskId).toBe(task.id);
		const before = await book.statusCards();
		const expected = before.map((card) =>
			card.taskId === task.id ? { ...card, revision: card.revision + 1 } : card,
		);
		async function snapshot() {
			const cards = await book.statusCards();
			const title = (await book.list()).find((t) => t.id === task.id)?.title;
			return { cards, title };
		}
		const hints: ReturnType<typeof snapshot>[] = [];
		let foreignHints = 0;
		const off = await book.onStatusChange(() => hints.push(snapshot()));
		const ignore = await other.onStatusChange(() => foreignHints++);
		try {
			const edited = await book.change(task, rename);
			expect(edited.version).toBe(task.version + 1);
			expect(edited.sessions).toEqual(task.sessions);
			expect(await book.statusCards()).toEqual(expected);
			expect(await Promise.all(hints)).toEqual([
				{ cards: expected, title: rename.title },
			]);
			expect(foreignHints).toBe(0);
			expect(await other.statusCards()).toEqual(elsewhere);
		} finally {
			off();
			ignore();
		}
		expect(await retired.update(1, "blocked")).toBe(false);
		expect(await book.resolveSession(past.id)).toBeUndefined();
		expect(await live.update(6, "waiting")).toBe(false);
		expect(await live.update(7, "using-tool")).toBe(true);
		expect(await live.finish(8, "idle")).toBe(true);
	});

	test("no card or hint for an unstarted task, unchanged title, progress or stale edit", async () => {
		const { id, task } = await session(book);
		await book.startRun(id);
		const unstarted = await session(book);
		const before = await book.statusCards();
		let hints = 0;
		const off = await book.onStatusChange(() => hints++);
		try {
			await book.change(unstarted.task, rename);
			const edit = {
				kind: "edit",
				title: task.title,
				description: "Notes",
			} as const;
			const described = await book.change(task, edit);
			const same = await book.change(described, edit);
			await book.change(same, { kind: "progress", text: "Checking" });
			await expect(book.change(same, rename)).rejects.toMatchObject({
				code: "conflict",
			});
			expect(await book.statusCards()).toEqual(before);
			expect(hints).toBe(0);
		} finally {
			off();
		}
	});

	test("a concurrent archive and rename both revise the card without reviving the lease", async () => {
		const { id, task } = await session(book);
		const lease = await book.startRun(id);
		const { team } = host.context.services.get(AGENTS);
		const current = async () =>
			(await book.statusCards()).find((c) => c.conversationId === id);
		await Promise.all([
			team.archive(undefined, "scout"),
			book.change(task, rename),
		]);
		const archived = await current();
		await team.restore("scout");
		expect(archived).toMatchObject({ readOnly: true, revision: 3 });
		expect(await current()).toMatchObject({ readOnly: false, revision: 4 });
		expect(await lease.finish(1, "idle")).toBe(false);
	});

	test("a failed card write rolls back the title and history without a hint", async () => {
		const { id, task } = await session(
			book,
			await book.create({ assignee: "guide" }),
		);
		await book.startRun(id);
		// Exhaust this card's integer revision to fail the projection after the task write.
		const sql = host.context.database();
		await sql`UPDATE ledger_status_cards SET revision = 2147483647 WHERE conversation_id = ${id}`;
		const before = await book.statusCards();
		let hints = 0;
		const off = await book.onStatusChange(() => hints++);
		try {
			await expect(book.change(task, rename)).rejects.toThrow();
			expect(await book.get(task.id)).toEqual(task);
			expect(await book.statusCards()).toEqual(before);
			expect(hints).toBe(0);
		} finally {
			off();
		}
	});
});

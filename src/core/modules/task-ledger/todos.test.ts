import { afterAll, beforeAll, expect, test } from "bun:test";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { taskLedger } from "../../builtin/task-ledger.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import type { TaskLedgerView, TaskSummary } from "./ledger.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;
const denied = { code: "denied" };
const conflict = { code: "conflict" };
const invalid = { code: "invalid" };
const transition = { code: "transition" };
const closing = {
	result: "finished research",
	evidence: "row 1",
	unfinished: ["check"],
};

async function prepare(h: Host, current?: TaskSummary) {
	const task = await h.book.change(
		current ??
			(await h.book.create({
				title: "unrelated secret",
				assignee: "scout",
				description: "private briefing",
			})),
		{ kind: "newSession" },
	);
	const id = task.sessions.at(-1)?.conversationId;
	if (!id) throw new Error("missing campaign link");
	return { task, id };
}

async function during<T>(
	h: Host,
	id: string,
	act: (book: TaskLedgerView) => Promise<T>,
) {
	let outcome: { value: T } | { error: unknown } | undefined;
	h.runtime.during = async ({ speaker, channel, agent }) => {
		try {
			outcome = {
				value: await act(h.ledger.forTurn({ speaker, channel, agent })),
			};
		} catch (error) {
			outcome = { error };
		}
	};
	try {
		const reply = await (await h.open(id)).run("secret main conversation");
		if (!outcome) throw new Error("missing dispatch");
		if ("error" in outcome) throw outcome.error;
		expect(reply.ok).toBe(true);
		return outcome.value;
	} finally {
		h.runtime.during = undefined;
	}
}

function coordinator(h: Host) {
	const home = agentRoomKey("app", "guide");
	return h.ledger.forTurn({
		speaker: h.speaker,
		channel: home,
		agent: { name: "guide", home, session: home },
	});
}

async function add(
	book: TaskLedgerView,
	conversationId: string,
	title = "check 47 rows",
	dependsOn?: string[],
) {
	const item = await book.createTodo?.({
		conversationId,
		title,
		assignee: "scout",
		dependsOn,
	});
	if (!item) throw new Error("missing todo receipt");
	return item;
}

const page = (conversationId: string) => ({ conversationId, limit: 10 });

describeDb("ordinary campaign todos", () => {
	let h: Host;
	beforeAll(async () => {
		h = await draftHost(crypto.randomUUID(), { campaigns: true });
	}, 20_000);
	afterAll(async () => {
		await h?.stop();
	});

	test("an admitted campaign exposes an empty board without seeding from chat; registration and reads never wake a knight", async () => {
		const { id, task } = await prepare(h);
		await (await h.open(id)).run("please check the draft");
		const history = await h.book.history(id);
		const cards = await h.book.statusCards();
		expect(await h.book.listTodosPage?.(page(id))).toEqual({
			todos: [],
			more: false,
		});
		const item = await add(coordinator(h), id);
		expect(item).toMatchObject({
			assignee: "scout",
			version: 1,
			assignmentVersion: 1,
			progress: { status: "pending" },
			result: null,
			threadId: null,
		});
		expect(await h.book.todo?.(item.id)).toEqual(item);
		expect(await h.book.listTodosPage?.(page(id))).toEqual({
			todos: [item],
			more: false,
		});
		expect(
			await h.book.todoDiscussionPage?.({ id: item.id, limit: 1 }),
		).toEqual({ threadId: null, comments: [], more: false });
		expect(await h.book.history(id)).toEqual(history);
		expect(await h.book.get(task.id)).toEqual(task);
		expect(await h.book.statusCards()).toEqual(cards);
	});

	test("self-registration, progress, waiting, dependencies and results belong only to this campaign", async () => {
		const { id, task } = await prepare(h);
		const other = await prepare(h, task);
		await (await h.open(other.id)).run("other work");
		const hidden = await add(h.book, other.id, "other item");
		await during(h, id, async (book) => {
			const first = await add(book, id);
			const second = await add(book, id, "write report", [first.id]);
			expect(second.dependencies).toEqual([{ id: first.id, satisfied: false }]);
			await expect(add(book, other.id)).rejects.toMatchObject(denied);
			await expect(
				add(book, id, "cross-campaign", [hidden.id]),
			).rejects.toMatchObject(denied);
			await expect(book.todo?.(hidden.id)).rejects.toMatchObject(denied);
			await expect(
				book.createTodo?.({
					conversationId: id,
					title: "wrong",
					assignee: "guide",
				}),
			).rejects.toMatchObject(denied);
			await expect(book.assignTodo?.(first, "guide")).rejects.toMatchObject(
				denied,
			);
			await expect(
				book.completeTodo?.(second, "too early"),
			).rejects.toMatchObject(transition);
			let updated = first;
			for (const progress of [
				{ status: "working", text: "17/47" },
				{ status: "blocked", text: "missing rows" },
				{ status: "waiting", who: "Ada", what: "source" },
			] as const) {
				const saved = await book.reportTodo?.(updated, progress);
				if (!saved) throw new Error("missing progress");
				expect(saved.progress).toEqual(progress);
				updated = saved;
			}
			await expect(book.completeTodo?.(first, "stale")).rejects.toMatchObject(
				conflict,
			);
			const original = await book.completeTodo?.(updated, "47 checked");
			expect(original?.result).toBe("47 checked");
			expect(await book.completeTodo?.(updated, "47 checked")).toEqual(
				original,
			);
			await expect(
				book.completeTodo?.(updated, "changed"),
			).rejects.toMatchObject(conflict);
			expect((await book.todo?.(second.id))?.dependencies).toEqual([
				{ id: first.id, satisfied: true },
			]);
			expect(
				(await book.listTodosPage?.(page(id)))?.todos.map((t) => t.id),
			).toEqual([second.id]);
			await book.completeTodo?.(second, "report ready");
			expect(await book.listTodosPage?.(page(id))).toEqual({
				todos: [],
				more: false,
			});
			expect(await book.closing?.(task.id, id)).toBeUndefined();
		});
		expect(await h.book.get(task.id)).toEqual(other.task);
	});

	test("manager assignment does not complete work or grant the old knight continued access", async () => {
		const { id } = await prepare(h);
		await during(h, id, async (book) => {
			const item = await add(book, id);
			await book.commentTodo?.(item, "source A");
			await expect(
				h.book.completeTodo?.(item, "not mine"),
			).rejects.toMatchObject(denied);
			await expect(
				coordinator(h).completeTodo?.(item, "not mine"),
			).rejects.toMatchObject(denied);
			const away = await h.book.assignTodo?.(item, "guide");
			if (!away) throw new Error("missing new assignment");
			expect(away.assignee).toBe("guide");
			await expect(book.todo?.(item.id)).rejects.toMatchObject(denied);
			await expect(book.completeTodo?.(item, "no")).rejects.toMatchObject(
				denied,
			);
			await expect(book.commentTodo?.(item, "no")).rejects.toMatchObject(
				denied,
			);
			await expect(
				book.todoDiscussionPage?.({ id: item.id, limit: 1 }),
			).rejects.toMatchObject(denied);
			expect((await book.listTodosPage?.(page(id)))?.todos).toEqual([]);
			await expect(
				coordinator(h).assignTodo?.(item, "scout"),
			).rejects.toMatchObject(conflict);
			const back = await coordinator(h).assignTodo?.(away, "scout");
			expect(back?.assignmentVersion).toBe(3);
			await expect(book.todo?.(item.id)).rejects.toMatchObject(denied);
			await expect(book.completeTodo?.(item, "no")).rejects.toMatchObject(
				denied,
			);
		});
	});

	test("first parallel comments create one thread, paged separately; completion and closing retain the truth", async () => {
		const { id } = await prepare(h);
		const { one, two, threadId } = await during(h, id, async (book) => {
			const one = await add(book, id);
			const two = await add(h.book, id, "unfinished");
			const filter = { id: one.id, limit: 1 };
			expect((await book.todoDiscussionPage?.(filter))?.threadId).toBeNull();
			const [a, b] = await Promise.all([
				book.commentTodo?.(one, "one"),
				h.book.commentTodo?.(one, "two"),
			]);
			expect(a?.threadId).toBeString();
			expect(a?.threadId).toBe(b?.threadId);
			const first = await book.todoDiscussionPage?.(filter);
			if (!first?.more) throw new Error("no cursor");
			await h.book.commentTodo?.(one, "three");
			const next = await book.todoDiscussionPage?.({
				...filter,
				cursor: first.cursor,
			});
			expect(next?.more).toBe(false);
			expect(
				new Set(
					[...first.comments, ...(next?.comments ?? [])].map((c) => c.text),
				),
			).toEqual(new Set(["one", "two"]));
			await expect(
				book.todoDiscussionPage?.({
					...filter,
					id: two.id,
					cursor: first.cursor,
				}),
			).rejects.toMatchObject(invalid);
			await book.completeTodo?.(one, "saved");
			await book.closeCampaign?.(closing);
			expect((await book.todo?.(one.id))?.result).toBe("saved");
			expect((await book.todoDiscussionPage?.(filter))?.threadId).toBe(
				a?.threadId,
			);
			await expect(book.completeTodo?.(two, "late")).rejects.toMatchObject(
				transition,
			);
			await expect(add(book, id)).rejects.toMatchObject(transition);
			return { one, two, threadId: a?.threadId };
		});
		expect((await h.book.listTodosPage?.(page(id)))?.todos).toEqual([]);
		expect(
			(await h.book.listTodosPage?.({ ...page(id), history: true }))?.todos.map(
				(t) => [t.id, t.result],
			),
		).toEqual([
			[two.id, null],
			[one.id, "saved"],
		]);
		expect(await h.book.todo?.(one.id)).toMatchObject({
			threadId,
			result: "saved",
		});
		expect(
			(await h.book.todoDiscussionPage?.({ id: one.id, limit: 10 }))?.comments,
		).toHaveLength(3);
		expect((await h.book.todo?.(two.id))?.threadId).toBeNull();
		await expect(h.book.assignTodo?.(two, "guide")).rejects.toMatchObject(
			transition,
		);
	});

	test("a database abort rolls back completion; racing different and identical retries keep one result", async () => {
		const { id } = await prepare(h);
		await during(h, id, async (book) => {
			const item = await add(book, id);
			const key = `reject_${item.id.replaceAll("-", "")}`;
			await h.sql.unsafe(
				`ALTER TABLE ledger_todos ADD CONSTRAINT ${key} CHECK (id <> '${item.id}' OR result IS NULL)`,
			);
			try {
				await expect(book.completeTodo?.(item, "fails")).rejects.toThrow();
				expect(await h.book.todo?.(item.id)).toEqual(item);
				expect((await h.book.listTodosPage?.(page(id)))?.todos).toEqual([item]);
			} finally {
				await h.sql.unsafe(`ALTER TABLE ledger_todos DROP CONSTRAINT ${key}`);
			}
			const attempts = await Promise.allSettled(
				["A", "B", "A", "B"].map((result) => book.completeTodo?.(item, result)),
			);
			const saved = attempts.filter((r) => r.status === "fulfilled");
			expect(saved).toHaveLength(2);
			expect(saved[0]?.value).toEqual(saved[1]?.value);
			expect(saved[0]?.value).toEqual(await h.book.todo?.(item.id));
			for (const result of attempts)
				if (result.status === "rejected")
					expect(result.reason).toMatchObject(conflict);
		});
	});

	test("assignment evidence rolls back with the item; a new assignment cannot invent a legacy creator", async () => {
		const { id, task } = await prepare(h);
		await (await h.open(id)).run("start");
		let checks = 0;
		const board = h.book.ownerTodos?.({
			taskId: task.id,
			conversationId: id,
			checkSession: async () => true,
			recheck: async () => {},
			veto: () => ++checks === 2,
		});
		if (!board?.assignments || !board.createTodo)
			throw new Error("missing board");
		await expect(
			board.createTodo({
				conversationId: id,
				assignee: "scout",
				title: "rollback",
			}),
		).rejects.toMatchObject(denied);
		expect(checks).toBe(2);
		expect((await board.listTodosPage?.(page(id)))?.todos).toEqual([]);
		const item = await add(h.book, id);
		const key = `reject_${item.id.replaceAll("-", "")}`;
		await h.sql.unsafe(
			`ALTER TABLE ledger_todo_assignments ADD CONSTRAINT ${key} CHECK (item_id <> '${item.id}' OR assignment_version = 1)`,
		);
		try {
			await expect(h.book.assignTodo?.(item, "guide")).rejects.toThrow();
			expect(await h.book.todo?.(item.id)).toEqual(item);
		} finally {
			await h.sql.unsafe(
				`ALTER TABLE ledger_todo_assignments DROP CONSTRAINT ${key}`,
			);
		}
		const legacy = crypto.randomUUID();
		await h.sql`INSERT INTO ledger_todos(id,conversation_id,title,assignee,assignee_generation)
			SELECT ${legacy},conversation_id,title,assignee,assignee_generation FROM ledger_todos WHERE id=${item.id}`;
		const migration = taskLedger().migrations?.find(
			(m) => m.name === "todo-assignments",
		);
		if (!migration) throw new Error("missing migration");
		await migration.up(h.sql);
		const filter = { id: legacy, limit: 10 };
		expect(await board.assignments(filter)).toEqual({
			assignments: [],
			more: false,
		});
		const assigned = await board.assignTodo?.(
			{ id: legacy, version: 1 },
			"guide",
		);
		expect(assigned).toMatchObject({
			createdBy: null,
			assignee: "guide",
			threadId: null,
		});
		expect((await board.assignments(filter)).assignments).toEqual([
			{
				assignmentVersion: 2,
				actor: { kind: "owner" },
				previousAssignee: "scout",
				assignee: "guide",
				at: expect.any(Date),
			},
		]);
	});

	test("completed pages retain tied historical receipts and exclude a late backdated result", async () => {
		const { id, task } = await prepare(h);
		const { oldest, recent, late } = await during(h, id, async (worker) => {
			const oldest = await add(worker, id);
			const recent = await add(worker, id);
			const late = await add(worker, id);
			await worker.completeTodo?.(oldest, "first");
			await worker.completeTodo?.(recent, "second");
			return { oldest, recent, late };
		});
		// Simulate two historical rows written without a finishing campaign.
		await h.sql`UPDATE ledger_todos SET completed_at='2026-01-01 00:00:00.000001Z',
			completion_conversation_id=NULL WHERE id IN ${h.sql([oldest.id, recent.id])}`;
		let live = true;
		const results = h.book.ownerCompletedTodos?.({
			taskId: task.id,
			checkSession: async () => live,
			veto: () => false,
			recheck: async () => {},
		});
		if (!results) throw new Error("no completed history");
		const first = await results.list({ limit: 1 });
		if (!first.more) throw new Error("missing continuation");
		expect(first.todos).toMatchObject([
			{
				id: recent.id,
				completedBy: "scout",
				sourceNumber: 1,
				completionNumber: null,
				completionConversationId: null,
			},
		]);
		await during(h, id, async (worker) => worker.completeTodo?.(late, "third"));
		await h.sql`UPDATE ledger_todos SET completed_at='2025-12-31 23:59:59Z' WHERE id=${late.id}`;
		const tail = { limit: 5, cursor: first.cursor };
		expect(await results.list(tail)).toMatchObject({
			todos: [{ id: oldest.id }],
			total: 2,
			more: false,
		});
		expect(
			(await results.list({ limit: 5 })).todos.map((row) => row.id),
		).toEqual([recent.id, oldest.id, late.id]);
		live = false;
		await expect(results.list(tail)).rejects.toMatchObject(denied);
		await expect(results.get(recent.id)).rejects.toMatchObject(denied);
		await expect(
			results.discussion({ id: recent.id, limit: 1 }),
		).rejects.toMatchObject(denied);
	});

	test("board cursors pin scope and filters but never pin access", async () => {
		const { id } = await prepare(h);
		await (await h.open(id)).run("start");
		const filter = { conversationId: id, limit: 1, query: "%_" };
		const old = await add(h.book, id, "%_older");
		await add(h.book, id, "noise");
		const latest = await add(h.book, id, "%_latest");
		const first = await h.book.listTodosPage?.(filter);
		if (!first?.more) throw new Error("no cursor");
		expect(first.todos).toEqual([latest]);
		await add(h.book, id, "%_new");
		const more = { ...filter, cursor: first.cursor };
		expect(await h.book.listTodosPage?.(more)).toEqual({
			todos: [old],
			more: false,
		});
		for (const change of [
			{ query: "other" },
			{ history: true },
			{ limit: 0 },
			{ limit: 101 },
			{ cursor: "bad" },
		])
			await expect(
				h.book.listTodosPage?.({ ...more, ...change }),
			).rejects.toMatchObject(invalid);
		await during(h, id, async (book) => {
			const worker = await book.listTodosPage?.(filter);
			if (!worker?.more) throw new Error("no worker cursor");
			await h.book.assignTodo?.(latest, "guide");
			expect(
				(await book.listTodosPage?.({ ...filter, cursor: worker.cursor }))
					?.todos,
			).toEqual([old]);
		});
	});

	for (const reason of ["stop", "takeover", "reassign twice"] as const) {
		test(`${reason} revokes all item access before the dispatched knight exits`, async () => {
			const { id, task } = await prepare(h);
			await (await h.open(id)).run("begin");
			const item = await add(h.book, id);
			const handle = await h.open(id);
			const key = crypto.randomUUID();
			const stop = h.runtime.stop;
			let revoked = false;
			let outcomes: PromiseSettledResult<unknown>[] = [];
			h.runtime.during = async ({ speaker, channel, agent }) => {
				const book = h.ledger.forTurn({ speaker, channel, agent });
				if (!(await book.todo?.(item.id))) throw new Error("missing item");
				if (reason === "stop") {
					h.runtime.stop = () => true;
					revoked = (await handle.stopRequest?.(key)) === true;
				} else if (reason === "takeover")
					revoked = await (await h.book.startRun(id)).finish(1, "idle");
				else {
					const away = await h.book.change(task, {
						kind: "assign",
						agent: "guide",
					});
					revoked =
						(await h.book.change(away, { kind: "assign", agent: "scout" }))
							.assignee === "scout";
				}
				outcomes = await Promise.allSettled([
					book.todo?.(item.id),
					book.listTodosPage?.(page(id)),
					book.commentTodo?.(item, "late"),
					book.todoDiscussionPage?.({ id: item.id, limit: 1 }),
					book.completeTodo?.(item, "late"),
					book.reportTodo?.(item, { status: "pending" }),
					add(book, id),
				]);
			};
			try {
				const turn = handle.run("work", undefined, undefined, key);
				if (reason === "stop")
					await expect(turn).resolves.toMatchObject({ stopped: true });
				else await expect(turn).rejects.toThrow();
			} finally {
				h.runtime.stop = stop;
				h.runtime.during = undefined;
			}
			expect(revoked).toBe(true);
			expect(outcomes).toHaveLength(7);
			for (const result of outcomes)
				expect(result).toMatchObject({ status: "rejected", reason: denied });
			expect(await h.book.todo?.(item.id)).toEqual(item);
		});
	}

	test("revoking a linked login or replacing the definition denies existing views", async () => {
		const { id, task } = await prepare(h);
		const identity = { provider: "todo-test", subject: crypto.randomUUID() };
		const link =
			() => h.sql`INSERT INTO principal_identities (provider,subject,principal_id,source)
			VALUES (${identity.provider},${identity.subject},${h.speaker.principalId},'config')`;
		await link();
		const manager = h.ledger.forOwner({ ...h.speaker, identity });
		const open = h.server.team.taskConversation;
		if (!open) throw new Error("missing conversations");
		await during(
			{ ...h, open: (id: string) => open(h.speaker, manager, id) },
			id,
			async (book) => {
				const item = await add(book, id);
				await h.sql`DELETE FROM principal_identities WHERE provider=${identity.provider} AND subject=${identity.subject}`;
				try {
					for (const view of [manager, book]) {
						await expect(view.todo?.(item.id)).rejects.toMatchObject(denied);
						await expect(view.listTodosPage?.(page(id))).rejects.toMatchObject(
							denied,
						);
						await expect(
							view.commentTodo?.(item, "late"),
						).rejects.toMatchObject(denied);
					}
					await expect(book.completeTodo?.(item, "late")).rejects.toMatchObject(
						denied,
					);
				} finally {
					await link();
				}
				const team = h.server.team.teamId ?? h.server.team.guildId;
				await h.sql`UPDATE agents SET created_at=created_at+interval '1 microsecond' WHERE guild_id=${team} AND name=${task.assignee}`;
				try {
					await expect(book.todo?.(item.id)).rejects.toMatchObject(denied);
					await expect(book.completeTodo?.(item, "late")).rejects.toMatchObject(
						denied,
					);
				} finally {
					await h.sql`UPDATE agents SET created_at=created_at-interval '1 microsecond' WHERE guild_id=${team} AND name=${task.assignee}`;
				}
				expect(await manager.todo?.(item.id)).toEqual(item);
			},
		);
	});

	test("invalid fields and stale views never change a todo", async () => {
		const { id } = await prepare(h);
		await expect(add(h.book, id)).rejects.toMatchObject(denied);
		const { item, stale } = await during(h, id, async (book) => {
			const item = await add(book, id);
			for (const bad of ["", " \n", "\0", "\ud800"]) {
				await expect(add(book, id, bad)).rejects.toMatchObject(invalid);
				await expect(book.commentTodo?.(item, bad)).rejects.toMatchObject(
					invalid,
				);
				await expect(book.completeTodo?.(item, bad)).rejects.toMatchObject(
					invalid,
				);
				await expect(
					book.reportTodo?.(item, {
						status: "waiting",
						who: bad,
						what: "data",
					}),
				).rejects.toMatchObject(invalid);
			}
			expect(await h.book.todo?.(item.id)).toEqual(item);
			return { item, stale: book };
		});
		await during(h, id, async () => {
			await expect(stale.todo?.(item.id)).rejects.toMatchObject(denied);
			await expect(stale.commentTodo?.(item, "stale")).rejects.toMatchObject(
				denied,
			);
		});
	});
});

describeDb("todo storage across boots", () => {
	test("team moves preserve threads and results, not cursors or the former team's access", async () => {
		const from = crypto.randomUUID();
		const to = crypto.randomUUID();
		const initial = await draftHost(from, { campaigns: true });
		async function seed() {
			const { id, task } = await prepare(initial);
			const item = await during(initial, id, async (book) => {
				const item = await add(book, id);
				await book.commentTodo?.(item, "before move");
				await book.completeTodo?.(item, "done");
				return item;
			});
			await add(initial.book, id, "unfinished", [item.id]);
			const migration = taskLedger().migrations?.find(
				(m) => m.name === "campaign-todos",
			);
			if (!migration) throw new Error("missing migration");
			await migration.up(initial.sql);
			await migration.up(initial.sql);
			const filter = { conversationId: id, limit: 1, history: true };
			const first = await initial.book.listTodosPage?.(filter);
			if (!first?.more) throw new Error("no cursor");
			return {
				item,
				filter,
				cursor: first.cursor,
				taskId: task.id,
				original: await initial.book.todo?.(item.id),
			};
		}
		const { item, filter, cursor, original, taskId } = await seed().finally(
			initial.stop,
		);
		for (const campaigns of [false, true]) {
			const moved = await draftHost(to, {
				campaigns,
				formerIds: [from],
				principal: from,
			});
			try {
				expect(await moved.book.todo?.(item.id)).toEqual(original);
				const board = moved.book.ownerTodos?.({
					taskId,
					conversationId: filter.conversationId,
					checkSession: async () => true,
					recheck: async () => {},
					veto: () => false,
				});
				expect(
					await board?.assignments?.({ id: item.id, limit: 1 }),
				).toMatchObject({
					assignments: [
						{ actor: { kind: "worker", agent: "scout" }, at: item.createdAt },
					],
					more: false,
				});
				expect(
					(await moved.book.todoDiscussionPage?.({ id: item.id, limit: 10 }))
						?.comments[0]?.text,
				).toBe("before move");
				expect(
					(await moved.book.listTodosPage?.(filter))?.todos[0]?.dependencies,
				).toEqual([{ id: item.id, satisfied: true }]);
				await expect(
					moved.book.listTodosPage?.({ ...filter, cursor }),
				).rejects.toMatchObject(invalid);
				if (!campaigns) expect(moved.book.createTodo).toBeUndefined();
			} finally {
				await moved.stop();
			}
		}
		const other = await draftHost(crypto.randomUUID(), {
			campaigns: true,
			principal: from,
		});
		try {
			await expect(other.book.todo?.(item.id)).rejects.toMatchObject(denied);
			await expect(other.book.listTodosPage?.(filter)).rejects.toMatchObject(
				denied,
			);
		} finally {
			await other.stop();
		}
	}, 30_000);
});

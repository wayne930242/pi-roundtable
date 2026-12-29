import { afterEach, beforeEach, expect, test } from "bun:test";
import { taskChannel } from "../../domain/task-channel.ts";
import { taskHistoryWriter } from "../../domain/task-history.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { dumpTasks, wholeTask } from "../../testing/fixtures/whole-task.ts";
import type { ErasedTask } from "./purge-port.ts";
import { ledgerService } from "./service.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;

const login = {
	checkSession: async () => true,
	veto: () => false,
	erase: async () => true,
};

describeDb("deleting an archived task for good", () => {
	let h: Host;
	let team: string;
	beforeEach(async () => {
		team = crypto.randomUUID();
		h = await draftHost(team, { campaigns: true });
	}, 20_000);
	afterEach(async () => {
		await h?.stop();
	});

	const purge = (
		task: { id: string; version: number },
		guard: Partial<Parameters<NonNullable<Host["book"]["purge"]>>[1]> = {},
		book = h.book,
	) => {
		if (!book.purge) throw new Error("this host cannot delete a task");
		return book.purge(task, { ...login, ...guard });
	};
	/** The refusal's code, with every row still as it was. */
	async function refused(
		run: () => Promise<unknown>,
		code: string,
		deletions = h.runtime.deleted.length,
	) {
		const before = await dumpTasks(h.sql);
		await expect(run()).rejects.toMatchObject({ code });
		expect(await dumpTasks(h.sql)).toEqual(before);
		expect(h.runtime.deleted).toHaveLength(deletions);
	}

	test("nothing of it is left in any table, and a task beside it is untouched", async () => {
		await wholeTask(h, team, "sibling");
		const before = await dumpTasks(h.sql);
		const { task, channel } = await wholeTask(h, team, "doomed");
		const full = await dumpTasks(h.sql);
		// Without this a table that the fixture forgets would pass unseen.
		const untouched = Object.keys(full).filter(
			(table) => full[table]?.length === before[table]?.length,
		);
		expect(untouched).toEqual([
			"agent_outbox",
			"held_actions",
			"ledger_purged_files",
			"ledger_task_mains",
		]);
		const erased: ErasedTask[] = [];
		await purge(task, {
			erase: async (_tx, one) => {
				erased.push(one);
				return true;
			},
		});
		expect(await dumpTasks(h.sql)).toEqual(before);
		expect(h.runtime.deleted).toEqual([channel]);
		expect(erased).toMatchObject([
			{ team, owner: h.speaker.principalId, taskId: task.id },
		]);
		expect(erased[0]?.channels).toEqual([channel]);
		expect(await h.book.get(task.id)).toBeUndefined();
		await refused(() => purge(task), "not-found");
	});

	test("an open or completed task, an old version, and another person are refused", async () => {
		const open = await h.book.create({ title: "open" });
		await refused(() => purge(open), "transition");
		const done = await h.book.change(open, { kind: "complete" });
		await refused(() => purge(done), "transition");
		const archived = await h.book.change(done, { kind: "archive" });
		await expect(purge(done)).rejects.toMatchObject({ busy: false });
		await refused(() => purge(done), "conflict");
		await refused(
			() => purge(archived, { checkSession: async () => false }),
			"denied",
		);
		await refused(() => purge(archived, { veto: () => true }), "denied");
		const stranger = h.ledger.forOwner({
			...h.speaker,
			principalId: `${team}-stranger`,
		});
		await refused(() => purge(archived, {}, stranger), "denied");
		const worker = h.ledger.forTurn({
			speaker: h.speaker,
			channel: "app:agent.guide",
			agent: undefined,
		});
		expect(Object.keys(worker)).not.toContain("purge");
		await purge(archived);
	});

	test("it is refused while anything of it runs or waits", async () => {
		const { task, conversation, channel, hook, item } = await wholeTask(
			h,
			team,
			"busy",
		);
		const waits: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
			[
				"a deposit nobody read",
				() =>
					h.sql`INSERT INTO ledger_task_inbox (hook_id, payload) VALUES (${hook}, 'unread')`,
				() =>
					h.sql`DELETE FROM ledger_task_inbox WHERE hook_id=${hook} AND payload='unread'`,
			],
			[
				"a reserved opening",
				() =>
					h.sql`UPDATE ledger_turn_requests SET opening_until=now() + interval '1 minute' WHERE conversation_id=${conversation}`,
				() =>
					h.sql`UPDATE ledger_turn_requests SET opening_until=NULL WHERE conversation_id=${conversation}`,
			],
			[
				"a to-do that runs",
				() =>
					h.sql`UPDATE ledger_todo_starts SET live=true WHERE item_id=${item}`,
				() =>
					h.sql`UPDATE ledger_todo_starts SET live=false WHERE item_id=${item}`,
			],
			[
				"an open approval",
				async () =>
					h.runtime.held.set(channel, {
						selectionId: "held",
						calls: [],
						heldAt: new Date(),
					}),
				async () => h.runtime.held.delete(channel),
			],
			[
				"a message kept for the next start",
				() =>
					h.sql`INSERT INTO agent_outbox (guild_id, channel, payload) VALUES (${team}, 'app:x', ${{ origin: channel }}::jsonb)`,
				() => h.sql`DELETE FROM agent_outbox WHERE guild_id=${team}`,
			],
		];
		for (const [, begin, end] of waits) {
			await begin();
			await expect(purge(task)).rejects.toMatchObject({ busy: true });
			await refused(() => purge(task), "conflict");
			await end();
		}
		await refused(() => purge(task, { erase: async () => false }), "conflict");
		const { promise, resolve } = Promise.withResolvers<void>();
		const running = h.queue.run(channel, () => promise);
		await refused(() => purge(task), "conflict");
		resolve();
		await running;
		await purge(task);
	});

	test("a failure anywhere in the transaction keeps all of it", async () => {
		const { task } = await wholeTask(h, team, "kept");
		const before = await dumpTasks(h.sql);
		await expect(
			purge(task, {
				async erase(tx) {
					await tx`SELECT 1/0`;
					return true;
				},
			}),
		).rejects.toThrow();
		expect(await dumpTasks(h.sql)).toEqual(before);
		expect(h.runtime.deleted).toEqual([]);
	});

	test("files left by a crash after the commit go at the next start", async () => {
		const { task, channel } = await wholeTask(h, team, "crashed");
		const remove = h.runtime.deleteConversation;
		h.runtime.deleteConversation = async () => {
			throw new Error("the process died here");
		};
		await purge(task);
		expect(await h.book.get(task.id)).toBeUndefined();
		const left = () =>
			h.sql`SELECT channel FROM ledger_purged_files WHERE channel=${channel}`;
		expect(await left()).toHaveLength(1);
		h.runtime.deleteConversation = remove;
		const { purges } = ledgerService(h.sql, {
			server: h.server,
			identity: h.identity,
			purging: { queue: h.queue, logger: h.host.context.logger },
		});
		await purges.start?.();
		expect(h.runtime.deleted).toEqual([channel]);
		expect(await left()).toHaveLength(0);
	});

	/** An archived task whose page, run, reply and webhook were all still held somewhere. */
	async function held() {
		const task = await h.book.change(
			await h.book.create({ title: "late", assignee: "guide" }),
			{ kind: "newSession" },
		);
		const session = task.sessions[0];
		const write = taskHistoryWriter(h.book);
		const hooks = h.book.webhooks?.({ taskId: task.id, ...login });
		if (!session || !write || !hooks) throw new Error("incomplete ledger");
		const id = session.conversationId;
		const { webhook, token } = await hooks.create({ name: "late" });
		return {
			task,
			page: await h.open(id),
			run: await h.book.startRun(id),
			reply: await write({
				principalId: h.speaker.principalId,
				channel: taskChannel(id),
				session,
				turnId: crypto.randomUUID(),
				role: "user",
				text: "count them",
			}),
			deposit: await h.ledger.incoming?.(webhook.id, token),
			incoming: () => h.ledger.incoming?.(webhook.id, token),
		};
	}

	test("late writers neither bring it back nor fail in a new way", async () => {
		const late = await held();
		const before = await dumpTasks(h.sql);
		expect(before.ledger_messages?.length).toBeGreaterThan(0);
		await refused(() => purge(late.task), "transition");
		const task = await h.book.change(late.task, { kind: "archive" });
		const heard: string[] = [];
		const stop = await h.book.onStatusChange(() => {
			heard.push("changed");
		});
		// The run is closed by its own end, whether or not the archive already took its lease.
		await late.run.finish(1, "idle");
		await purge(task);
		expect(heard).toContain("changed");
		stop();
		const after = await dumpTasks(h.sql);
		expect(JSON.stringify(after)).not.toContain(task.id);
		await expect(late.page.run("again")).rejects.toBeDefined();
		await expect(late.reply({ ok: true, text: "42" })).rejects.toMatchObject({
			name: "TaskLedgerError",
		});
		expect(await late.run.update(2, "writing")).toBe(false);
		expect(await late.run.finish(3, "idle")).toBe(false);
		expect(await late.deposit?.("late post")).toBe(false);
		expect(await late.incoming()).toBeUndefined();
		await expect(h.book.change(task, { kind: "reopen" })).rejects.toMatchObject(
			{ code: "not-found" },
		);
		expect(await h.book.statusCards({ requests: true })).toEqual([]);
		expect(await dumpTasks(h.sql)).toEqual(after);
		expect(h.runtime.turns).toEqual([]);
	});

	test("the archive sweep passes over a task deleted after it was picked", async () => {
		const task = await h.book.create({ title: "old" });
		await h.sql`UPDATE ledger_tasks SET updated_at=now() - interval '40 days' WHERE id=${task.id}`;
		let gone = false;
		const { sweep } = ledgerService(h.sql, {
			server: h.server,
			identity: {
				...h.identity,
				async tierOf(id) {
					if (!gone) {
						gone = true;
						await purge(await h.book.change(task, { kind: "archive" }));
					}
					return h.identity.tierOf(id);
				},
			},
		});
		await sweep({ all: async () => [] }, h.queue);
		expect(gone).toBe(true);
		expect(await h.book.get(task.id)).toBeUndefined();
		expect(JSON.stringify(await dumpTasks(h.sql))).not.toContain(task.id);
	});

	test("a draft made from it keeps its text and can be read without it", async () => {
		const { task, conversation } = await wholeTask(h, team, "origin");
		const source = JSON.stringify({
			kind: "task",
			taskId: task.id,
			conversationId: conversation,
		});
		const draft = await h.book.create({
			title: "branch",
			description: "own words",
			work: { source },
		});
		const beside = await h.book.create({ work: { source: "elsewhere" } });
		const { detachSources } = h.book;
		if (!detachSources) throw new Error("this host cannot detach a source");
		await purge(task, {
			erase: async (tx, { team, owner }) => {
				await detachSources(tx, { team, owner }, [source]);
				return true;
			},
		});
		expect(await h.book.get(draft.id)).toMatchObject({
			description: "own words",
			version: draft.version,
			work: {},
		});
		expect((await h.book.get(draft.id))?.work?.source).toBeUndefined();
		expect((await h.book.get(beside.id))?.work?.source).toBe("elsewhere");
	});
});

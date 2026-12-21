import { afterAll, beforeAll, expect, test } from "bun:test";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import { taskHistoryWriter } from "../../domain/task-history.ts";
import {
	AGENTS,
	IDENTITY,
	SCHEDULES,
	type ScheduleStore,
} from "../../plugin-api/services.ts";
import { describeDb } from "../../testing/database.ts";
import { exitedChild } from "../../testing/fixtures/task-runner.ts";
import { testHost } from "../../testing/test-host.ts";
import type { LedgerTask } from "./ledger.ts";
import { ledgerService } from "./service.ts";

const day = 86_400_000;
const now = new Date(Date.now() + 60 * day);
const ago = (days: number, extra = 0) =>
	new Date(now.getTime() - days * day + extra);

async function boot(team: string, autoArchive = false) {
	const host = await testHost({
		discord: false,
		config: {
			access: { owners: [{ name: "Ada", principal: "ada" }] },
			team: { id: team },
			coordinator: "guide",
			agents: [
				{ name: "guide", displayName: "Guide", prompt: "Check the totals." },
			],
		},
		plugins: [
			taskLedger({ autoArchive }),
			{
				name: "desk",
				setup: () => ({
					surfaces: [
						{
							surface: "desk",
							agentRooms: true,
							agentRoomsOwnersOnly: true,
							start: async () => undefined,
							sendReply: async () => undefined,
						},
					],
				}),
			},
		],
	});
	try {
		const { services } = host.context;
		const sql = host.context.database();
		const server = services.get(AGENTS);
		const source = services.get(IDENTITY);
		const identity = { ...source, tierOf: source.tierOf.bind(source) };
		const schedules = services.get(SCHEDULES);
		const speaker = await identity.speakerFor("ada");
		const deadline = Date.now() + 3000;
		while (!server.directory.agent("guide") && Date.now() < deadline)
			await Bun.sleep(10);
		const { ledger, sweep } = ledgerService(sql, { server, identity });
		const book = ledger.forOwner(speaker);
		return {
			book,
			ledger,
			queue: host.context.queue,
			server,
			schedules,
			sql,
			stop: host.stop,
			installed: services.get(TASK_LEDGER).forOwner(speaker),
			identity,
			sweep: (store: Pick<ScheduleStore, "forChannel" | "all"> = schedules) =>
				sweep(store, host.context.queue, now),
			schedule: (id: string) =>
				schedules.create({
					channel: taskChannel(id),
					target: "guide",
					title: "Check",
					prompt: "Check.",
					recurrence: {
						kind: "every",
						time: "09:00",
						everyDays: 1,
						startDate: "2026-01-01",
					},
					nextRun: ago(-1),
					createdById: "ada",
					createdByName: "Ada",
					createdTier: "owner",
				}),
			async age(task: LedgerTask, at: Date) {
				await sql`UPDATE ledger_tasks SET updated_at = ${at} WHERE id = ${task.id} AND team_id = ${team}`;
			},
			async session(existing?: LedgerTask) {
				const task = await book.change(
					existing ?? (await book.create({ assignee: "guide" })),
					{ kind: "newSession" },
				);
				const id = task.sessions.at(-1)?.conversationId;
				if (!id) throw new Error("missing conversation");
				return { task, id };
			},
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

describeDb("task archive heartbeat", () => {
	let h: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		h = await boot(crypto.randomUUID());
	});
	afterAll(async () => {
		await h?.stop();
	});

	test("the seventh and thirtieth day count, one millisecond early does not", async () => {
		for (const days of [7, 30]) {
			for (const extra of [1, 0]) {
				let task = await h.book.create({ title: "Follow up" });
				if (days === 7) task = await h.book.change(task, { kind: "complete" });
				await h.age(task, ago(days, extra));
				await h.sweep();
				expect((await h.book.get(task.id))?.status).toBe(
					extra ? task.status : "archived",
				);
			}
		}
	});

	test("an unread deposit protects even an unassigned task after its once URL is spent", async () => {
		const task = await h.book.create();
		const hooks = h.book.webhooks?.({
			taskId: task.id,
			checkSession: async () => true,
			veto: () => false,
		});
		if (!hooks) throw new Error("missing task hooks");
		const { webhook, token } = await hooks.create({
			name: "Report",
			once: true,
		});
		const accept = await h.ledger.incoming?.(webhook.id, token);
		expect(await accept?.("{}")).toBe(true);
		await h.age(task, ago(31));
		await h.sweep();
		expect((await h.book.get(task.id))?.status).toBe("open");
		expect(await hooks.list()).toEqual({ webhooks: [], unread: 1 });
	});

	test("protect every live, waiting or blocked conversation, even if its sibling stopped", async () => {
		for (const status of ["writing", "waiting", "blocked"] as const) {
			const a = await h.session();
			const b = await h.session(a.task);
			const run = await h.book.startRun(a.id);
			if (status === "writing") await run.update(1, status);
			else await run.finish(1, status);
			await (await h.book.startRun(b.id)).finish(1, "stopped");
			await h.age(b.task, ago(31));
			await h.sweep();
			expect((await h.book.get(b.task.id))?.status).toBe("open");
		}
	});

	test("use the last activity rather than the task edit; concurrent sweeps produce one change and one hint", async () => {
		const { task, id } = await h.session();
		await (await h.book.startRun(id)).finish(1, "idle");
		await h.age(task, ago(45));
		await h.sql`UPDATE ledger_status_cards SET updated_at = ${ago(30, 1)} WHERE conversation_id = ${id}`;
		await h.sweep();
		expect((await h.book.get(task.id))?.status).toBe("open");
		await h.sql`UPDATE ledger_status_cards SET updated_at = ${ago(30)} WHERE conversation_id = ${id}`;
		let hints = 0;
		const unsubscribe = await h.book.onStatusChange(() => {
			hints++;
		});
		try {
			await Promise.all([h.sweep(), h.sweep()]);
			expect(hints).toBe(1);
		} finally {
			unsubscribe();
		}
		const archived = await h.book.get(task.id);
		if (!archived) throw new Error("missing archive");
		expect(archived.status).toBe("archived");
		expect(archived.version).toBe(task.version + 1);
		expect(archived.history.at(-1)?.change).toEqual({ kind: "archive" });
		expect((await h.book.history(id))?.session.conversationId).toBe(id);
		await h.book.change(archived, { kind: "reopen" });
		await h.age(archived, ago(0));
		await h.sweep();
		expect((await h.book.resolveSession(id))?.conversationId).toBe(id);
	});

	test("an admitted turn without a card protects all sibling conversations", async () => {
		const a = await h.session();
		const b = await h.session(a.task);
		await h.queue.run(taskChannel(a.id), async () => {
			await h.sweep();
			expect((await h.book.get(b.task.id))?.status).toBe("open");
		});
	});

	test("a reply resets inactivity; reopening keeps the conversation and file", async () => {
		const { task, id } = await h.session();
		const session = task.sessions.at(-1);
		const write = taskHistoryWriter(h.book);
		if (!session || !write) throw new Error("missing writer");
		const finish = await write({
			principalId: "ada",
			channel: taskChannel(id),
			session,
			turnId: crypto.randomUUID(),
			role: "user",
			text: "Invoice",
		});
		const file = { name: "total.txt", data: new Uint8Array([49]) };
		await finish({ ok: true, text: "Total", files: [file] });
		await h.sql`UPDATE ledger_messages SET at = ${ago(30, 1)} WHERE conversation_id = ${id} AND role = 'assistant'`;
		await h.sweep();
		expect((await h.book.get(task.id))?.status).toBe("open");
		await h.sql`UPDATE ledger_messages SET at = ${ago(30)} WHERE conversation_id = ${id} AND role = 'assistant'`;
		await h.sweep();
		const archived = await h.book.get(task.id);
		if (archived?.status !== "archived") throw new Error("not archived");
		const page = await h.book.history(id);
		const saved = page?.messages[1]?.files[0];
		if (!saved) throw new Error("missing result");
		expect(await h.book.historyFile(id, saved.id)).toEqual(file);
		await h.book.change(archived, { kind: "reopen" });
		expect(await h.book.resolveSession(id)).toEqual(session);
		expect(await h.book.history(id)).toEqual(page);
	});

	test("a managed hold first visible under the archive lock still protects the task", async () => {
		const { task, id } = await h.session();
		const runtime = h.server.runtime;
		const original = runtime.hasHeldActions;
		const checks: boolean[] = [];
		runtime.hasHeldActions = async (key, tx) => {
			if (key !== taskChannel(id)) return false;
			checks.push(!!tx);
			return !!tx;
		};
		try {
			await h.sweep();
			expect(checks).toEqual([false, true]);
			expect((await h.book.get(task.id))?.status).toBe("open");
		} finally {
			if (original) runtime.hasHeldActions = original;
			else delete runtime.hasHeldActions;
		}
	});

	test("a scheduled turn protects only its task, including when completed", async () => {
		const a = await h.session();
		const b = await h.session();
		await h.book.change(a.task, { kind: "complete" });
		const channel = taskChannel(a.id);
		const create = () => h.schedule(a.id);
		const runtime = h.server.runtime;
		const original = runtime.heldActions;
		let schedule: Awaited<ReturnType<typeof create>> | undefined;
		runtime.heldActions = async (key) => {
			if (key === channel) schedule ??= await create();
			return original.call(runtime, key);
		};
		try {
			await h.sweep();
			await h.sweep();
			expect((await h.book.get(a.task.id))?.status).toBe("completed");
			expect((await h.book.get(b.task.id))?.status).toBe("archived");
		} finally {
			runtime.heldActions = original;
			if (schedule) await h.schedules.remove(schedule.id, channel);
		}
		await h.sweep();
		expect((await h.book.get(a.task.id))?.status).toBe("archived");
	});

	test("completion clock starts at the task change, not its later card projection", async () => {
		const { task, id } = await h.session();
		await (await h.book.startRun(id)).finish(1, "idle");
		await h.book.change(task, { kind: "complete" });
		await h.age(task, ago(7));
		await h.sql`UPDATE ledger_status_cards SET updated_at = ${ago(7, 1)} WHERE conversation_id = ${id}`;
		await h.sweep();
		expect((await h.book.get(task.id))?.status).toBe("archived");
	});

	test("schedule snapshot cannot miss a move between linked conversations", async () => {
		const a = await h.session();
		const b = await h.session(a.task);
		const one = await h.schedule(b.id);
		let moved: typeof one | undefined;
		const move = async () => {
			moved = await h.schedule(a.id);
			await h.schedules.remove(one.id, one.channel);
		};
		try {
			await h.sweep({
				async forChannel(key) {
					const snapshot = await h.schedules.forChannel(key);
					if (key === taskChannel(a.id)) await move();
					return snapshot;
				},
				async all() {
					const snapshot = await h.schedules.all();
					if (!moved) await move();
					return snapshot;
				},
			});
			expect((await h.book.get(b.task.id))?.status).toBe("open");
		} finally {
			if (moved) await h.schedules.remove(moved.id, moved.channel);
			else await h.schedules.remove(one.id, one.channel);
		}
	});

	test("schedule committed during authorization prevents archive", async () => {
		const { task, id } = await h.session();
		const original = h.identity.tierOf;
		let created: Awaited<ReturnType<typeof h.schedule>> | undefined;
		let armed = false;
		const runtime = h.server.runtime;
		const restore = runtime.heldActions;
		runtime.heldActions = async (key) => {
			if (key === taskChannel(id)) armed = true;
			return restore.call(runtime, key);
		};
		h.identity.tierOf = async (principal) => {
			if (armed) created ??= await h.schedule(id);
			return original.call(h.identity, principal);
		};
		try {
			await h.sweep();
			expect(created).toBeDefined();
			expect((await h.book.get(task.id))?.status).toBe("open");
		} finally {
			runtime.heldActions = restore;
			h.identity.tierOf = original;
			if (created) await h.schedules.remove(created.id, created.channel);
		}
	});

	test("a held action survives; a turn starting during the check wins", async () => {
		const held = await h.session();
		const race = await h.session();
		const runtime = h.server.runtime;
		const original = runtime.heldActions;
		runtime.heldActions = async (key) => {
			if (key === taskChannel(held.id))
				return {
					selectionId: "guide",
					heldAt: now,
					calls: [{ tool: "report", action: "send", input: "{}" }],
				};
			if (key === taskChannel(race.id)) await h.book.startRun(race.id);
			return undefined;
		};
		try {
			await h.sweep();
			expect((await h.book.get(held.task.id))?.status).toBe("open");
			expect((await h.book.get(race.task.id))?.status).toBe("open");
		} finally {
			runtime.heldActions = original;
		}
	});
});

describeDb("archive on restart", () => {
	for (const enabled of [false, true]) {
		test(`boot recovers a lost runner before any observer, autoArchive=${enabled}`, async () => {
			const team = crypto.randomUUID();
			const first = await boot(team);
			let id: string;
			try {
				const active = await first.session();
				id = active.id;
				await first.installed.startRun(id);
				const [row] =
					await first.sql`SELECT * FROM ledger_status_cards WHERE conversation_id = ${id}`;
				expect(row.runner_pid).toBe(process.pid);
				await first.sql`UPDATE ledger_status_cards SET runner_pid = ${await exitedChild()} WHERE conversation_id = ${id}`;
				await first.age(active.task, new Date(Date.now() - 31 * day));
			} finally {
				await first.stop();
			}
			const second = await boot(team, enabled);
			try {
				const [card] =
					await second.sql`SELECT * FROM ledger_status_cards WHERE conversation_id = ${id}`;
				expect(card).toMatchObject({
					status: "stopped",
					revision: 2,
					lease: null,
					runner_pid: null,
					runner_scope: null,
					runner_lease: null,
				});
			} finally {
				await second.stop();
			}
		}, 20000);
	}

	test("runner migration replays without attributing a legacy lease or changing a live one", async () => {
		const first = await boot(crypto.randomUUID());
		try {
			const { sql } = first;
			const { id } = await first.session();
			const live = await first.session();
			await first.book.startRun(id);
			await first.book.startRun(live.id);
			const migration = taskLedger().migrations?.find(
				(m) => m.name === "turn-runners",
			);
			if (!migration) throw new Error("missing turn runner migration");
			await sql`UPDATE ledger_status_cards SET runner_pid = NULL, runner_scope = NULL, runner_lease = NULL WHERE conversation_id = ${id}`;
			const rows = () =>
				sql`SELECT * FROM ledger_status_cards WHERE conversation_id IN (${id}, ${live.id}) ORDER BY placement`;
			const before = await rows();
			await migration.up(sql);
			await migration.up(sql);
			expect(await rows()).toEqual(before);
			expect(
				(await first.installed.statusCards()).map((c) => c.status),
			).toEqual(["running", "running"]);
		} finally {
			await first.stop();
		}
	});
	test("off by default; when enabled sweep on boot and preserve search", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const task = await h.book.create({ title: "Missing invoice" });
		await h.age(task, new Date(Date.now() - 31 * day));
		await h.stop();
		for (const enabled of [false, true]) {
			const restarted = await boot(team, enabled);
			try {
				const [item] = await restarted.installed.list({ query: "invoice" });
				expect(item?.id).toBe(task.id);
				expect(item?.status).toBe(enabled ? "archived" : "open");
			} finally {
				await restarted.stop();
			}
		}
	});
});

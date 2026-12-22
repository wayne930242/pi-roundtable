import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeRuntime } from "../../agents/agent-team-fake-runtime.ts";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import type { ChannelKey } from "../../domain/sessions.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import { attachReplyFile } from "../../shared/reply-files.ts";
import { describeDb } from "../../testing/database.ts";
import { exitedChild } from "../../testing/fixtures/task-runner.ts";
import { appRooms } from "../../testing/prompt-capture-rooms.ts";
import { type TestHost, testHost } from "../../testing/test-host.ts";
import type { LedgerTask, TaskLedgerView } from "./ledger.ts";
import type { TaskStatusCard } from "./ledger-status.ts";
import { project } from "./status-store.ts";

class Runtime extends FakeRuntime {
	async steer() {
		return false;
	}
	pendingConfirmation(key: ChannelKey) {
		return this.held.get(key);
	}
	override async startFresh(key: ChannelKey) {
		this.held.delete(key);
		await super.startFresh(key);
	}
}

describeDb("task conversations across a knight's archive and restore", () => {
	const runtime = new Runtime();
	let host: TestHost;
	let book: TaskLedgerView;
	let other: TaskLedgerView;
	const team = () => host.context.services.get(AGENTS).team;
	beforeAll(async () => {
		host = await testHost({
			discord: false,
			runtime,
			config: {
				team: { id: crypto.randomUUID() },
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

	async function session(existing?: LedgerTask) {
		const task = await book.change(
			existing ?? (await book.create({ assignee: "scout" })),
			{ kind: "newSession" },
		);
		const id = task.sessions.at(-1)?.conversationId;
		if (!id) throw new Error("missing conversation");
		return { task, id };
	}
	async function card(id: string) {
		const row = (await book.statusCards()).find((c) => c.conversationId === id);
		if (!row) throw new Error("missing status card");
		return row;
	}
	async function open(id: string) {
		const ada = await host.context.services.get(IDENTITY).speakerFor("ada");
		const conversation = await team().taskConversation?.(ada, book, id);
		if (!conversation) throw new Error("missing task support");
		return conversation;
	}

	for (const [status, expected] of [
		["running", "stopped"],
		["using-tool", "stopped"],
		["writing", "stopped"],
		["waiting", "waiting"],
		["blocked", "blocked"],
		["stopped", "stopped"],
		["idle", "idle"],
	] as const) {
		test(`${status} becomes ${expected} in place, with no surviving lease`, async () => {
			const { task, id } = await session();
			const run = await book.startRun(id);
			if (status === "stopped" || status === "idle")
				await run.finish(1, status);
			else if (status !== "running") await run.update(1, status);
			const before = await card(id);
			expect(before.status).toBe(status);
			await team().archive(undefined, "scout");
			const archived = await card(id);
			await team().restore("scout");
			const restored = await card(id);
			for (const row of [archived, restored])
				expect(row).toMatchObject({
					status: expected,
					readOnly: row === archived,
					revision: before.revision + (row === archived ? 1 : 2),
					placement: before.placement,
					placedAt: before.placedAt,
				});
			expect(await book.resolveSession(id)).toEqual(task.sessions[0]);
			expect(await run.update(2, "writing")).toBe(false);
			expect(await run.finish(3, "idle")).toBe(false);
			expect(await card(id)).toEqual(restored);
		});
	}

	// Keep the genuine lease, sequence and publishing scope. Only the exited PID is
	// substituted for these storage races. The HTTP tests kill the publisher itself.
	async function lost(id: string) {
		const sql = host.context.database();
		const [row] =
			await sql`SELECT * FROM ledger_status_cards WHERE conversation_id = ${id}`;
		expect(row).toMatchObject({
			runner_pid: process.pid,
			runner_scope: expect.stringMatching(/^[a-f0-9]{64}$/),
			runner_lease: row.lease,
		});
		const pid = await exitedChild();
		await sql`UPDATE ledger_status_cards SET runner_pid = ${pid} WHERE conversation_id = ${id}`;
		return pid;
	}

	for (const status of ["running", "writing", "using-tool"] as const) {
		test(`one committed hint for concurrent observers of a lost ${status} turn; takeover afterwards wins`, async () => {
			const { id, task } = await session();
			const run = await book.startRun(id);
			await run.update(Number.MAX_SAFE_INTEGER, status);
			await book.change(task, {
				kind: "edit",
				title: "New label",
				description: "",
			});
			const before = await card(id);
			const hints: Promise<TaskStatusCard>[] = [];
			const off = await book.onStatusChange(() => hints.push(card(id)));
			let unrelated = 0;
			const ignore = await other.onStatusChange(() => unrelated++);
			try {
				await lost(id);
				const [one, two] = await Promise.all([card(id), card(id)]);
				expect(one).toMatchObject({
					...before,
					updatedAt: expect.any(Date),
					status: "stopped",
					revision: before.revision + 1,
				});
				expect(two).toEqual(one);
				expect(await card(id)).toEqual(one);
				expect(await Promise.all(hints)).toEqual([one]);
				expect(unrelated).toBe(0);
			} finally {
				off();
				ignore();
			}
			const fresh = await book.startRun(id);
			expect(await run.finish(1, "blocked")).toBe(false);
			expect(await fresh.finish(1, "idle")).toBe(true);
		});
	}

	test("old age, unbound or foreign evidence, waiting and blocked leases never imply an exit", async () => {
		const sql = host.context.database();
		for (const reason of [
			"age",
			"legacy",
			"foreign",
			"wrong lease",
			"waiting",
			"blocked",
		]) {
			const { id } = await session();
			const run = await book.startRun(id);
			if (reason === "waiting" || reason === "blocked")
				await run.update(1, reason);
			await sql`UPDATE ledger_status_cards SET updated_at = '2000-01-01' WHERE conversation_id = ${id}`;
			const before = await card(id);
			if (reason !== "age") await lost(id);
			if (reason === "legacy")
				await sql`UPDATE ledger_status_cards SET runner_scope = NULL, runner_pid = NULL, runner_lease = NULL WHERE conversation_id = ${id}`;
			if (reason === "foreign")
				await sql`UPDATE ledger_status_cards SET runner_scope = ${"f".repeat(64)} WHERE conversation_id = ${id}`;
			if (reason === "wrong lease")
				await sql`UPDATE ledger_status_cards SET runner_lease = ${crypto.randomUUID()} WHERE conversation_id = ${id}`;
			expect(await card(id)).toEqual(before);
			expect(await run.finish(2, "idle")).toBe(true);
		}
	});

	test("a reused PID and ambiguous process checks both keep the lease until actual absence", async () => {
		const { id } = await session();
		await book.startRun(id);
		const before = await card(id);
		const pid = await lost(id);
		const original = process.kill;
		try {
			for (const outcome of ["live", "EPERM", "EACCES", "EINVAL", "unknown"]) {
				const signals: unknown[] = [];
				process.kill = (target, signal) => {
					if (target !== pid) return original(target, signal);
					signals.push(signal);
					if (outcome === "live") return true;
					throw Object.assign(new Error("probe failed"), { code: outcome });
				};
				expect(await card(id)).toEqual(before);
				expect(signals).toEqual([0]);
			}
		} finally {
			process.kill = original;
		}
		expect((await card(id)).status).toBe("stopped");
	});

	for (const change of [
		"ABA",
		"runner",
		"scope",
		"definition",
		"assignment",
		"waiting",
		"finish",
	] as const) {
		test(`exit observed before the task lock cannot override a concurrent ${change}`, async () => {
			const { task, id } = await session();
			const sql = host.context.database();
			await book.startRun(id);
			const before = await card(id);
			const dead = await lost(id);
			let reading: Promise<TaskStatusCard> | undefined;
			try {
				await sql.begin(async (tx) => {
					const [lock] =
						await tx`SELECT pg_backend_pid() AS pid, team_id AS team, owner_id AS owner FROM ledger_tasks WHERE id = ${task.id} FOR UPDATE`;
					reading = card(id);
					const deadline = Date.now() + 3000;
					for (;;) {
						const [waiting] =
							await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND ${lock.pid} = ANY(pg_blocking_pids(pid))`;
						if (waiting) break;
						if (Date.now() > deadline)
							throw new Error("recovery did not lock the task");
						await Bun.sleep(10);
					}
					const [old] =
						await tx`SELECT lease FROM ledger_status_cards WHERE conversation_id = ${id}`;
					if (change === "ABA") {
						// Even the same PID can own a *different* lease at the same revision.
						await project(tx, lock, id, {
							kind: "start",
							lease: crypto.randomUUID(),
						});
						await tx`UPDATE ledger_status_cards SET runner_pid = ${dead} WHERE conversation_id = ${id}`;
					} else if (change === "runner")
						await tx`UPDATE ledger_status_cards SET runner_pid = ${process.pid} WHERE conversation_id = ${id}`;
					else if (change === "scope")
						await tx`UPDATE ledger_status_cards SET runner_scope = ${"e".repeat(64)} WHERE conversation_id = ${id}`;
					else if (change === "assignment")
						await tx`UPDATE ledger_tasks SET assignment_version = version WHERE id = ${task.id}`;
					else if (change === "definition")
						await tx`UPDATE ledger_tasks SET assignee_generation = 'replaced' WHERE id = ${task.id}`;
					else if (change === "waiting")
						await project(tx, lock, id, {
							kind: "update",
							status: "waiting",
							sequence: 1,
							lease: old.lease,
						});
					else
						await project(tx, lock, id, {
							kind: "finish",
							status: "idle",
							sequence: 1,
							lease: old.lease,
						});
				});
				const expected =
					change === "finish"
						? "idle"
						: change === "waiting"
							? "waiting"
							: "running";
				expect(await reading).toMatchObject({
					status: expected,
					revision: before.revision + Number(expected !== "running"),
					placement:
						change === "waiting" ? expect.any(Number) : before.placement,
				});
				if (change === "ABA") expect((await card(id)).status).toBe("stopped");
			} finally {
				await reading;
			}
		});
	}

	test("restore also stops a lease-free activity left by an older archive", async () => {
		const { id } = await session();
		await book.startRun(id);
		await team().archive(undefined, "scout");
		const sql = host.context.database();
		await sql`UPDATE ledger_status_cards SET status = 'writing' WHERE conversation_id = ${id} AND lease IS NULL`;
		const archived = await card(id);
		await team().restore("scout");
		expect(archived).toMatchObject({ status: "writing", readOnly: true });
		expect(await card(id)).toMatchObject({
			status: "stopped",
			readOnly: false,
			placement: archived.placement,
			revision: archived.revision + 1,
		});
	});

	test("an expired turn cannot return or save a result; only new input runs on the same link", async () => {
		const past = await session();
		await book.startRun(past.id);
		const reassigned = await book.change(past.task, {
			kind: "assign",
			agent: "scout",
		});
		const retired = await card(past.id);
		const { task, id } = await session(reassigned);
		const current = await open(id);
		const turns = runtime.turns.length;
		runtime.during = async () => {
			await team().archive(undefined, "scout");
			await team().restore("scout");
			attachReplyFile({ name: "expired.txt", data: new Uint8Array([1]) });
		};
		try {
			await expect(current.run("first")).rejects.toMatchObject({
				code: "denied",
			});
		} finally {
			runtime.during = undefined;
		}
		const restored = await card(id);
		expect(restored).toMatchObject({ status: "stopped", readOnly: false });
		expect(await card(past.id)).toEqual(retired);
		expect(await book.resolveSession(past.id)).toBeUndefined();
		expect(await other.resolveSession(id)).toBeUndefined();
		expect(await other.history(id)).toBeUndefined();
		const messages = async () =>
			(await book.history(id))?.messages.map((m) => [m.role, m.text, m.files]);
		expect(await messages()).toEqual([["user", "first", []]]);
		const resumed = await open(id);
		expect(resumed.channel).toBe(current.channel);
		expect(runtime.turns).toHaveLength(turns + 1);
		expect(await resumed.run("continue")).toMatchObject({ ok: true });
		expect(runtime.turns.slice(turns).map((r) => r.channel)).toEqual([
			current.channel,
			current.channel,
		]);
		expect(await book.get(task.id)).toEqual(task);
		expect(await card(id)).toMatchObject({
			status: "idle",
			placement: restored.placement,
			revision: restored.revision + 2,
		});
		expect(await messages()).toEqual([
			["user", "first", []],
			["user", "continue", []],
			["assistant", "scout ok", []],
		]);
	});

	test("a waiting conversation keeps its pending confirmation without waking", async () => {
		const { id } = await session();
		const chat = await open(id);
		const pending = {
			principalId: "ada",
			selectionId: "agent",
			heldAt: new Date(),
			calls: [{ action: "Save the totals", tool: "save", input: "{}" }],
		};
		runtime.during = () => runtime.held.set(chat.channel, pending);
		try {
			await chat.run("check");
		} finally {
			runtime.during = undefined;
		}
		const waiting = await card(id);
		expect(waiting.status).toBe("waiting");
		const turns = runtime.turns.length;
		await team().archive(undefined, "scout");
		await team().restore("scout");
		const restored = await open(id);
		expect(await runtime.heldActions(restored.channel)).toEqual(pending);
		expect(runtime.turns).toHaveLength(turns);
		expect(await card(id)).toMatchObject({
			status: "waiting",
			placement: waiting.placement,
			readOnly: false,
		});
	});
});

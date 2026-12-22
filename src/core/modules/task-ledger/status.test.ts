import { afterAll, beforeAll, expect, test } from "bun:test";
import { PgAgentStore } from "../../agents/agent-store.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import type { ChannelKey } from "../../domain/sessions.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import { ServiceRegistry } from "../../registry/services.ts";
import { describeDb } from "../../testing/database.ts";
import { exitedChild } from "../../testing/fixtures/task-runner.ts";
import { testHost } from "../../testing/test-host.ts";
import type { LedgerTask, TaskLedgerView } from "./ledger.ts";
import type { TaskStatusCard } from "./ledger-status.ts";
import { statusFlow } from "./status-flow.ts";
import { project } from "./status-store.ts";

async function boot(team: string) {
	const host = await testHost({
		discord: false,
		config: {
			access: {
				owners: [
					{ name: "Ada", principal: "ada" },
					{ name: "Bo", principal: "bo" },
				],
			},
			team: { id: team },
			coordinator: "guide",
			agents: ["guide", "scout"].map((name) => ({
				name,
				displayName: name,
				prompt: "Check the totals.",
			})),
		},
		plugins: [
			taskLedger(),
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
		const server = services.get(AGENTS);
		const deadline = Date.now() + 3000;
		while (!server.directory.agent("scout") && Date.now() < deadline)
			await Bun.sleep(10);
		const identity = services.get(IDENTITY);
		const ada = await identity.speakerFor("ada");
		const ledger = services.get(TASK_LEDGER);
		const home = agentRoomKey("desk", "guide");
		const agent = { name: "guide", home, session: home };
		const turn = { speaker: ada, channel: home, agent };
		const base = { ada, context: host.context, ledger, server, turn };
		return {
			...base,
			book: { owner: ada.principalId, team },
			owner: ledger.forOwner(ada),
			guide: ledger.forTurn(turn),
			other: ledger.forOwner(await identity.speakerFor("bo")),
			stop: host.stop,
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

async function session(book: TaskLedgerView, task?: LedgerTask) {
	const current = task ?? (await book.create({ assignee: "scout" }));
	const next = await book.change(current, { kind: "newSession" });
	const link = next.sessions.at(-1);
	if (!link) throw new Error("missing task session");
	return { task: next, id: link.conversationId };
}

async function card(book: TaskLedgerView, id: string) {
	const cards = await book.statusCards();
	const matches = cards.filter((row) => row.conversationId === id);
	expect(matches).toHaveLength(1);
	const [row] = matches;
	if (!row) throw new Error("missing status card");
	return row;
}

describeDb("status of a started ledger conversation", () => {
	let h: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		h = await boot(crypto.randomUUID());
	});
	afterAll(() => h?.stop());

	test("only a real start creates a card; ordinary activity and a successful finish keep its place", async () => {
		const { owner, guide } = h;
		const before = await owner.statusCards();
		const a = await session(owner);
		const b = await session(owner, a.task);
		expect(await guide.resolveSession(a.id)).toEqual(a.task.sessions[0]);
		expect(await guide.get(b.task.id)).toEqual(b.task);
		expect(await guide.statusCards()).toEqual(before);
		const run = await owner.startRun(a.id);
		const first = await card(guide, a.id);
		expect(first).toMatchObject({
			taskId: a.task.id,
			agent: "scout",
			assignmentVersion: 1,
			status: "running",
			revision: 1,
			readOnly: false,
		});
		const sibling = await guide.startRun(b.id);
		const second = await card(owner, b.id);
		expect(second.placement).toBeGreaterThan(first.placement);
		expect(await run.update(1, "using-tool")).toBe(true);
		expect(await run.update(2, "writing")).toBe(true);
		expect(await run.finish(3, "idle")).toBe(true);
		expect(await run.update(4, "blocked")).toBe(false);
		expect(await card(guide, a.id)).toMatchObject({
			status: "idle",
			revision: 4,
			placedAt: first.placedAt,
			placement: first.placement,
		});
		expect(await card(owner, b.id)).toEqual(second);
		expect(await owner.get(b.task.id)).toEqual(b.task);
		const next = await guide.startRun(a.id);
		expect(await next.update(1, "waiting")).toBe(true);
		const waiting = await card(owner, a.id);
		expect(waiting.placement).toBeGreaterThan(second.placement);
		expect((await owner.statusCards()).at(-1)).toEqual(waiting);
		expect(await next.update(5, "waiting")).toBe(true);
		expect(await next.update(4, "running")).toBe(false);
		expect(await next.update(5, "blocked")).toBe(false);
		expect(await next.finish(6, "waiting")).toBe(true);
		expect(await card(owner, a.id)).toEqual(waiting);
		expect(await sibling.finish(1, "blocked")).toBe(true);
		const blocked = await card(guide, b.id);
		expect(blocked.placement).toBeGreaterThan(waiting.placement);
		expect((await owner.statusCards()).slice(-2)).toEqual([waiting, blocked]);
	});

	test("concurrent calls, repeated starts and a newer lease beat delayed events", async () => {
		const { owner, guide } = h;
		const { id } = await session(owner);
		const [one, two] = await Promise.all([
			owner.startRun(id),
			guide.startRun(id),
		]);
		const first = await card(owner, id);
		expect(first.revision).toBe(1);
		const winners = await Promise.all([
			one.update(1, "writing"),
			two.update(1, "writing"),
		]);
		expect(winners.filter(Boolean)).toHaveLength(1);
		const lease = await owner.startRun(id);
		expect(await one.finish(100, "blocked")).toBe(false);
		expect(await two.update(200, "waiting")).toBe(false);
		const updates = await Promise.all([
			lease.update(10, "using-tool"),
			lease.update(10, "waiting"),
		]);
		expect(updates.filter(Boolean)).toHaveLength(1);
		await Promise.all([
			lease.update(15, "waiting"),
			lease.update(16, "blocked"),
			lease.update(14, "writing"),
		]);
		const current = await card(owner, id);
		expect(current.status).toBe("blocked");
		expect(await lease.finish(15, "stopped")).toBe(false);
		expect(await card(guide, id)).toEqual(current);
	});

	test("task lifecycle changes only started sessions of the current assignment, and retires their leases", async () => {
		const { owner, guide } = h;
		const a = await session(owner);
		const b = await session(owner, a.task);
		const empty = await session(owner, b.task);
		const run = await owner.startRun(a.id);
		const old = await guide.startRun(b.id);
		const before = await card(owner, b.id);
		const done = await guide.change(empty.task, { kind: "complete" });
		const completed = await card(owner, a.id);
		expect(completed).toMatchObject({ status: "done", readOnly: true });
		expect(completed.placement).toBeGreaterThan(before.placement);
		expect((await card(owner, b.id)).status).toBe("done");
		expect(
			(await owner.statusCards()).some((c) => c.conversationId === empty.id),
		).toBe(false);
		const archived = await owner.change(done, { kind: "archive" });
		expect(await card(owner, a.id)).toMatchObject({
			status: "archived",
			readOnly: true,
			placement: completed.placement,
		});
		await expect(owner.startRun(a.id)).rejects.toMatchObject({
			code: "not-found",
		});
		const open = await guide.change(archived, { kind: "reopen" });
		expect(await run.update(1, "waiting")).toBe(false);
		expect(await old.finish(2, "blocked")).toBe(false);
		expect(await card(guide, a.id)).toMatchObject({
			status: "idle",
			readOnly: false,
			placement: completed.placement,
		});
		const renewed = await owner.startRun(a.id);
		const next = await guide.change(open, { kind: "assign", agent: "scout" });
		expect(await renewed.finish(3, "blocked")).toBe(false);
		await expect(guide.startRun(a.id)).rejects.toMatchObject({
			code: "not-found",
		});
		const past = await card(owner, a.id);
		expect(past).toMatchObject({
			status: "reassigned",
			readOnly: true,
			placement: completed.placement,
			assignmentVersion: 1,
		});
		const fresh = await session(owner, next);
		const current = await owner.startRun(fresh.id);
		expect(await card(guide, fresh.id)).toMatchObject({
			status: "running",
			assignmentVersion: next.version,
		});
		const closed = await owner.change(fresh.task, { kind: "archive" });
		await owner.change(closed, { kind: "reopen" });
		expect(await current.update(4, "blocked")).toBe(false);
		expect(await card(guide, a.id)).toEqual(past);
		expect((await guide.get(fresh.task.id))?.sessions).toHaveLength(4);
	});

	for (const rule of statusFlow) {
		test(`${rule.from}: ${rule.event} projects ${rule.to}`, async () => {
			const { owner } = h;
			const { id, task } = await session(owner);
			const run = await owner.startRun(id);
			if (rule.event === "approvals") {
				await run.finish(1, rule.to === "idle" ? "waiting" : "idle");
				const event = { kind: "approvals", status: rule.to } as const;
				const sql = h.context.database();
				await sql.begin((tx) => project(tx, h.book, id, event));
			} else if (rule.event === "exit") {
				await h.context.database()`UPDATE ledger_status_cards SET runner_pid = ${await exitedChild()} WHERE conversation_id = ${id}`;
			} else if (rule.event === "availability") {
				await h.server.team.archive(undefined, "scout");
				await h.server.team.restore("scout");
			} else if (rule.from !== "absent") {
				let current = task;
				if (rule.from !== "open")
					current = await owner.change(task, {
						kind: rule.from === "done" ? "complete" : "archive",
					});
				switch (rule.event) {
					case "start":
						await owner.startRun(id);
						break;
					case "update":
						await run.update(1, rule.to);
						break;
					case "finish":
						await run.finish(1, rule.to);
						break;
					case "assign":
						await owner.change(current, { kind: "assign", agent: null });
						break;
					default:
						await owner.change(current, { kind: rule.event });
				}
			}
			expect((await card(owner, id)).status).toBe(rule.to);
		});
	}

	test("a concurrent reassignment fences the old writer even after a same-name assignment", async () => {
		const { owner, guide } = h;
		const { task, id } = await session(owner);
		const old = await guide.startRun(id);
		const [moved] = await Promise.all([
			owner.change(task, { kind: "assign", agent: "guide" }),
			old.update(3, "writing"),
		]);
		const back = await owner.change(moved, { kind: "assign", agent: "scout" });
		const { id: fresh } = await session(owner, back);
		await owner.startRun(fresh);
		expect(await old.finish(4, "blocked")).toBe(false);
		expect((await card(owner, id)).status).toBe("reassigned");
		expect((await card(owner, fresh)).status).toBe("running");
	});

	test("only managers of this ledger may start, list or subscribe; no group, delegated session or forged owner", async () => {
		const { owner, turn, ledger, ada } = h;
		const { task, id } = await session(owner);
		const home: ChannelKey = `agenttask:${id}`;
		const worker = ledger.forTurn({
			speaker: ada,
			channel: home,
			agent: {
				name: "scout",
				home,
				session: home,
				task: { taskId: task.id, conversationId: id },
			},
		});
		expect((await worker.get(task.id))?.id).toBe(task.id);
		const group = { ...turn.agent, group: "shared" };
		for (const view of [
			worker,
			ledger.forTurn({ ...turn, agent: group }),
			ledger.forTurn({ ...turn, channel: "shared:other" }),
			ledger.forOwner({ ...ada, principalId: "stranger" }),
			ledger.forOwner({ ...ada, tier: "member" }),
		]) {
			await expect(view.statusCards()).rejects.toMatchObject({
				code: "denied",
			});
			await expect(view.onStatusChange(() => {})).rejects.toMatchObject({
				code: "denied",
			});
			await expect(view.startRun(id)).rejects.toMatchObject({ code: "denied" });
		}
		for (const invalid of ["shared:other", home, crypto.randomUUID()])
			await expect(owner.startRun(invalid)).rejects.toMatchObject({
				code: "not-found",
			});
		await owner.startRun(id);
		expect(await h.other.statusCards()).toEqual([]);
		await expect(h.other.startRun(id)).rejects.toMatchObject({
			code: "not-found",
		});
	});

	test("notifications invalidate only the current book after commit; failed listeners do not roll it back", async () => {
		const { owner, guide, other } = h;
		const { id, task } = await session(owner);
		const observed: Promise<TaskStatusCard>[] = [];
		const elsewhere: string[] = [];
		const off = await guide.onStatusChange(() => {
			observed.push(card(guide, id));
		});
		const ignore = await other.onStatusChange(() => {
			elsewhere.push("wrong owner");
		});
		const failed = await owner.onStatusChange(async () => {
			throw new Error("disconnected");
		});
		try {
			const lease = await owner.startRun(id);
			expect((await Promise.all(observed)).map((c) => c.status)).toEqual([
				"running",
			]);
			await lease.update(1, "running");
			await lease.update(1, "waiting");
			await expect(
				owner.change({ ...task, version: 1 }, { kind: "complete" }),
			).rejects.toMatchObject({ code: "conflict" });
			const complete = await owner.change(task, { kind: "complete" });
			expect((await Promise.all(observed)).map((c) => c.status)).toEqual([
				"running",
				"done",
			]);
			off();
			await owner.change(complete, { kind: "reopen" });
			expect(observed).toHaveLength(2);
			expect(elsewhere).toEqual([]);
		} finally {
			off();
			ignore();
			failed();
		}
	});

	test("replacement of an agent definition revokes a lease and marks the old card read-only", async () => {
		const { owner, server, ada } = h;
		const definition = {
			name: "clerk",
			displayName: "Clerk",
			prompt: "Add up the rows.",
		};
		await server.team.createAgent(ada, definition);
		const { id } = await session(
			owner,
			await owner.create({ assignee: "clerk" }),
		);
		const lease = await owner.startRun(id);
		await server.team.archive(undefined, "clerk");
		await server.team.remove("clerk");
		await server.team.createAgent(ada, definition);
		expect(await lease.update(1, "waiting")).toBe(false);
		await expect(owner.startRun(id)).rejects.toMatchObject({
			code: "not-found",
		});
		const past = await card(owner, id);
		expect(past.readOnly).toBe(true);
		await server.team.archive(undefined, "clerk");
		await server.team.restore("clerk");
		expect(await card(owner, id)).toEqual(past);
	});

	test("only activity labels cross the projection; repeated or reordered input never moves a card twice (seed 83)", async () => {
		let seed = 83;
		const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
		const canary = `private-${next()}-'%_\n\u{1F340}`;
		const { owner } = h;
		const task = await owner.create({
			assignee: "scout",
			title: canary,
			description: canary,
		});
		const { id, task: opened } = await session(owner, task);
		const lease = await owner.startRun(id);
		await owner.change(opened, { kind: "progress", text: canary });
		const initial = await card(owner, id);
		expect(Object.keys(initial).sort()).toEqual([
			"agent",
			"assignmentVersion",
			"conversationId",
			"placedAt",
			"placement",
			"readOnly",
			"revision",
			"status",
			"taskId",
			"updatedAt",
		]);
		for (const invalid of [
			canary,
			{ status: "waiting", input: canary },
			"done",
			"idle",
			null,
			"__proto__",
		]) {
			// @ts-expect-error Plugins written in JavaScript can pass arbitrary events.
			await expect(lease.update(1, invalid)).rejects.toMatchObject({
				code: "invalid",
			});
		}
		for (const value of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
			await expect(lease.finish(value, "idle")).rejects.toMatchObject({
				code: "invalid",
			});
		expect(await card(owner, id)).toEqual(initial);
		let high = 0;
		let previous = initial;
		const statuses = [
			"running",
			"writing",
			"using-tool",
			"waiting",
			"blocked",
		] as const;
		for (let i = 1; i <= 40; i++) {
			const sequence = i + (next() % 5);
			const status = statuses[next() % statuses.length] ?? "running";
			const changed = sequence > high && previous.status !== status;
			expect(await lease.update(sequence, status)).toBe(sequence > high);
			high = Math.max(sequence, high);
			const row = await card(owner, id);
			expect(row.status).toBe(changed ? status : previous.status);
			expect(row.revision).toBe(previous.revision + Number(changed));
			expect(row.placement > previous.placement).toBe(
				changed && (status === "waiting" || status === "blocked"),
			);
			if (!changed) expect(row).toEqual(previous);
			expect(JSON.stringify(row)).not.toContain("private-");
			previous = row;
		}
	});
});

describeDb("agent availability on task cards", () => {
	test("the host and the ledger may load separate copies of the agent store", async () => {
		const team = crypto.randomUUID();
		const { context, server, ada, stop } = await boot(team);
		try {
			// Bun evaluates a plain path with a new query as a distinct module.
			const path = `${import.meta.dir}/../../agents/agent-store.ts?copy=host`;
			const copy = (await import(
				path
			)) as typeof import("../../agents/agent-store.ts");
			const directory = await copy.PgAgentStore.attach(
				context.database(),
				team,
			);
			expect(directory).not.toBeInstanceOf(PgAgentStore);
			const plugin = taskLedger();
			const services = new ServiceRegistry([plugin]);
			services.preset(AGENTS, { ...server, directory });
			services.preset(IDENTITY, context.services.get(IDENTITY));
			await services.setUp(plugin, () =>
				plugin.setup({ ...context, services: services.forPlugin(plugin) }),
			);
			const owner = services.get(TASK_LEDGER).forOwner(ada);
			const { id } = await session(owner);
			const lease = await owner.startRun(id);
			let hints = 0;
			const off = await owner.onStatusChange(() => hints++);
			await directory.archiveAgent("scout");
			await directory.restoreAgent("scout");
			off();
			expect({
				hints,
				revision: (await card(owner, id)).revision,
				accepted: await lease.update(1, "blocked"),
			}).toEqual({ hints: 2, revision: 3, accepted: false });
		} finally {
			await stop();
		}
	});

	test("restore never revives a pre-archive lease, even one silent throughout the archive", async () => {
		const { owner, guide, server, stop } = await boot(crypto.randomUUID());
		try {
			const a = await session(owner);
			const sibling = await session(owner, a.task);
			const b = await session(owner, await owner.create({ assignee: "guide" }));
			const run = await owner.startRun(a.id);
			expect(await run.update(1, "writing")).toBe(true);
			const silent = await guide.startRun(sibling.id);
			const other = await guide.startRun(b.id);
			const before = await owner.statusCards();
			await server.team.archive(undefined, "scout");
			expect(await run.finish(3, "idle")).toBe(false);
			await expect(owner.startRun(a.id)).rejects.toMatchObject({
				code: "not-found",
			});
			await server.team.restore("scout");
			const restored = await owner.statusCards();
			expect(
				await Promise.all([
					run.update(2, "blocked"),
					silent.finish(1, "waiting"),
				]),
			).toEqual([false, false]);
			expect(await owner.statusCards()).toEqual(restored);
			expect(restored.map((c) => c.placement)).toEqual(
				before.map((c) => c.placement),
			);
			expect(restored.at(-1)).toEqual(before.at(-1));
			expect(await other.finish(1, "idle")).toBe(true);
			expect(await owner.resolveSession(a.id)).toEqual(a.task.sessions[0]);
			const fresh = await guide.startRun(a.id);
			expect(await run.finish(99, "blocked")).toBe(false);
			expect(await fresh.update(1, "writing")).toBe(true);
			expect(await fresh.finish(2, "idle")).toBe(true);
		} finally {
			await stop();
		}
	});

	test("archive and restore commit newer revisions in place and notify only affected books", async () => {
		const team = crypto.randomUUID();
		const { owner, guide, other, server, stop } = await boot(team);
		let restored: TaskStatusCard[];
		try {
			const a = await session(owner);
			const b = await session(owner, a.task);
			const closed = await session(other);
			await other.startRun(closed.id);
			await other.change(closed.task, { kind: "complete" });
			const settled = await other.statusCards();
			await owner.change(b.task, { kind: "progress", text: "private notes" });
			await (await owner.startRun(a.id)).update(1, "writing");
			await (await owner.startRun(b.id)).finish(1, "waiting");
			const before = await owner.statusCards();
			const observed: Promise<TaskStatusCard[]>[] = [];
			let unrelated = 0;
			const off = await guide.onStatusChange((...args) => {
				expect(args).toEqual([]);
				observed.push(guide.statusCards());
			});
			const ignore = await other.onStatusChange(() => unrelated++);
			await server.team.archive(undefined, "scout");
			const archived = await owner.statusCards();
			const hints = await Promise.all(observed);
			await server.team.restore("scout");
			restored = await owner.statusCards();
			off();
			ignore();
			expect({
				hints: observed.length,
				archived: archived.map((c) => c.revision),
				restored: restored.map((c) => c.revision),
			}).toEqual({ hints: 2, archived: [3, 3], restored: [4, 4] });
			expect(hints).toEqual([archived]);
			expect(await Promise.all(observed)).toEqual([archived, restored]);
			expect(JSON.stringify([archived, restored])).not.toContain(
				"private notes",
			);
			for (const cards of [archived, restored])
				expect(cards).toMatchObject(
					before.map(({ conversationId, placement, placedAt, status }) => ({
						conversationId,
						placement,
						placedAt,
						status: conversationId === a.id ? "stopped" : status,
						readOnly: cards === archived,
					})),
				);
			expect(unrelated).toBe(0);
			expect(await other.statusCards()).toEqual(settled);
		} finally {
			await stop();
		}
		const next = await boot(team);
		try {
			expect(await next.guide.statusCards()).toEqual(restored);
		} finally {
			await next.stop();
		}
	}, 20000);

	test("a concurrent report and task close cannot undo the archive fence or revise a closed card on restore", async () => {
		const { owner, server, stop } = await boot(crypto.randomUUID());
		try {
			const a = await session(owner);
			const b = await session(owner);
			const run = await owner.startRun(a.id);
			await owner.startRun(b.id);
			const [, updated, done] = await Promise.all([
				server.team.archive(undefined, "scout"),
				run.update(1, "writing"),
				owner.change(b.task, { kind: "complete" }),
			]);
			const closed = await card(owner, b.id);
			expect(closed).toMatchObject({ readOnly: true, status: "done" });
			expect(await card(owner, a.id)).toMatchObject({
				readOnly: true,
				status: "stopped",
				revision: updated ? 3 : 2,
			});
			await server.team.restore("scout");
			expect(await card(owner, b.id)).toEqual(closed);
			expect(await run.update(2, "blocked")).toBe(false);
			await owner.change(done, { kind: "reopen" });
			expect(await card(owner, b.id)).toMatchObject({
				readOnly: false,
				status: "idle",
				revision: closed.revision + 1,
			});
		} finally {
			await stop();
		}
	});
});

describeDb("recovering status after a disconnect", () => {
	test("one snapshot restores both positions and revisions after restart, never on a different team", async () => {
		const team = crypto.randomUUID();
		const first = await boot(team);
		let before: TaskStatusCard[];
		let id: string;
		try {
			const a = await session(first.owner);
			id = a.id;
			const b = await session(first.owner, a.task);
			const run = await first.owner.startRun(id);
			await first.owner.startRun(b.id);
			await run.finish(1, "waiting");
			before = await first.owner.statusCards();
		} finally {
			await first.stop();
		}
		const other = await boot(crypto.randomUUID());
		try {
			expect(await other.owner.statusCards()).toEqual([]);
			await expect(other.owner.startRun(id)).rejects.toMatchObject({
				code: "not-found",
			});
		} finally {
			await other.stop();
		}
		const after = await boot(team);
		try {
			expect(await after.guide.statusCards()).toEqual(before);
			const run = await after.owner.startRun(id);
			await run.finish(1, "stopped");
			expect(await after.owner.statusCards()).toHaveLength(2);
			expect(await card(after.owner, id)).toMatchObject({
				status: "stopped",
				revision: 4,
				placement: before.at(-1)?.placement,
			});
		} finally {
			await after.stop();
		}
	}, 20000);
});

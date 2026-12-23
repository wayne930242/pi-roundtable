import { afterAll, beforeAll, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { SQL } from "bun";
import { describeDb, requireDatabase } from "pi-roundtable/testing";
import type { TasksView } from "../api-types.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { withOrigin } from "../testing/task-run-origin.ts";
import { boot, principal } from "../testing/task-runs-host.ts";
import type { CreatedWebhookView } from "./types.ts";

const route = (task: string) => `tasks/${task}/webhooks`;
const pinned = (who = "owner") => ({
	who,
	headers: { "x-task-principal": encodeURIComponent(principal(who)) },
});
const create = (options = {}) => ({
	...pinned(),
	method: "POST",
	body: JSON.stringify({ name: "Build reports", ...options }),
});

describeDb("task-target webhooks on the owner's HTTP listener", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	let sql: SQL;
	const team = crypto.randomUUID();
	const start = () =>
		boot(undefined, undefined, {
			team,
			database: requireDatabase(),
			root: tmpdir(),
		});
	beforeAll(async () => {
		sql = new SQL(requireDatabase());
		app = await start();
	}, 20_000);
	afterAll(async () => {
		await app?.stop();
		await sql?.close();
	});
	async function make(task: string, options = {}) {
		const response = await rest(app, route(task), create(options));
		expect(response.status).toBe(201);
		const made = (await response.json()) as CreatedWebhookView;
		expect(made.url).toStartWith(
			`${ORIGIN}/console/hooks/tasks/${made.webhook.id}/`,
		);
		expect(response.headers.get("cache-control")).toContain("no-store");
		return made;
	}
	const post = (url: string, content: string) =>
		fetch(`http://localhost${new URL(url).pathname}`, {
			unix: app.socket,
			method: "POST",
			body: JSON.stringify({ content, username: "owner", approved: true }),
		} as never);
	const list = async (id: string) =>
		(await rest(app, route(id), pinned())).json();
	const done = (id: string) =>
		until(async () => {
			// Wait for the main to leave too. An idle card alone can still be
			// pinned by the last turn while its result is being returned.
			if (((await list(id)) as { unread: number }).unread !== 0) return;
			const [main] =
				await sql`SELECT 1 FROM ledger_task_mains WHERE team_id=${team} AND task_id=${id}`;
			if (main) return;
			const cards = (await app.book.statusCards({ requests: true })).filter(
				(c) => c.taskId === id,
			);
			return cards.some((c) => c.status === "idle") &&
				cards.every((c) => !c.requestId)
				? cards
				: undefined;
		});
	test("only the authorized book can issue, see or revoke; expiry, revocation and once survive racing requests", async () => {
		const { id } = await app.book.create();
		const other = await app.book.create();
		for (const who of ["other", "member", "admin", "gated"]) {
			for (const init of [pinned(who), { ...create(), ...pinned(who) }])
				expect([403, 404]).toContain((await rest(app, route(id), init)).status);
		}
		expect((await rest(app, route(crypto.randomUUID()), create())).status).toBe(
			404,
		);
		expect(
			(await rest(app, route(id), { ...create(), headers: {} })).status,
		).toBe(404);
		expect((await rest(app, route(id), create({ once: "yes" }))).status).toBe(
			400,
		);
		const made = await make(id);
		expect(await list(id)).toEqual({ webhooks: [made.webhook], unread: 0 });
		const token = made.url.split("/").at(-1);
		const [stored] =
			await sql`SELECT token_hash FROM ledger_task_webhooks WHERE id=${made.webhook.id}`;
		expect(stored.token_hash).not.toContain(token);
		expect(JSON.stringify(await list(id))).not.toContain(stored.token_hash);
		expect(JSON.stringify(await list(id))).not.toContain(token);
		expect(
			JSON.stringify(await (await rest(app, "webhooks")).json()),
		).not.toContain(made.webhook.id);
		const revoke = (task: string, who = "owner") =>
			rest(app, `${route(task)}/${made.webhook.id}`, {
				...pinned(who),
				method: "DELETE",
			});
		expect((await revoke(other.id)).status).toBe(404);
		expect((await revoke(id, "other")).status).toBe(404);
		expect((await post(`${made.url}x`, "fake")).status).toBe(404);
		if (!token) throw new Error("missing credential");
		const delayed = await app.ledger.incoming?.(made.webhook.id, token);
		if (!delayed) throw new Error("valid hook not verified");
		expect((await revoke(id)).status).toBe(204);
		expect(await delayed("{}")).toBe(false);
		expect((await post(made.url, "late")).status).toBe(404);
		const expiring = await make(id, { expiresInMinutes: 1 });
		await sql`UPDATE ledger_task_webhooks SET expires_at=now()-interval '1 second' WHERE id=${expiring.webhook.id}`;
		expect((await post(expiring.url, "expired")).status).toBe(404);
		const once = await make(id, { once: true });
		expect((await post(once.url, "x".repeat(16384))).status).toBe(413);
		const race = await Promise.all([post(once.url, "a"), post(once.url, "b")]);
		expect(race.map((r) => r.status).sort()).toEqual([204, 404]);
		expect(await list(id)).toEqual({ webhooks: [], unread: 1 });
		expect((await app.book.get(id))?.assignee).toBeNull();
	});

	test("the owner must still be able to read a draft's source; a webhook cannot confirm first start", async () => {
		const privateDraft = await app.book.create({
			assignee: "scout",
			work: { source: "not-readable" },
		});
		expect((await rest(app, route(privateDraft.id), create())).status).toBe(
			404,
		);
		const draft = await app.book.create({
			description: "Review before starting",
			assignee: "guide",
			work: {},
		});
		const { url } = await make(draft.id);
		expect((await post(url, "start without approval")).status).toBe(204);
		expect(await list(draft.id)).toMatchObject({ unread: 1 });
		expect(await app.book.get(draft.id)).toEqual(draft);
		expect(app.turns.some((r) => r.agent?.task?.taskId === draft.id)).toBe(
			false,
		);
		const first = await app.book.startDraft(draft, {
			requestId: crypto.randomUUID(),
			recheck: async () => {},
			veto: () => false,
		});
		expect(first.status).toBe("answered");
		await done(draft.id);
		const turns = app.turns.filter((r) => r.agent?.task?.taskId === draft.id);
		expect(turns).toHaveLength(2);
		expect(turns[0]?.text).toContain("Review before starting");
		expect(turns[1]?.text).toContain("start without approval");
		expect(turns[1]?.provenance).toBe("handoff");
		expect(turns.map((turn) => turn.handle?.cause)).toEqual([
			undefined,
			{ kind: "hook", name: "Build reports" },
		]);
		expect(turns[1]?.channel).toBe(turns[0]?.channel);
	});

	test("two sequential posts continue the idle conversation after each main has left", async () => {
		const task = await app.book.change(
			await app.book.create({ assignee: "scout" }),
			{ kind: "newSession" },
		);
		const id = task.sessions[0]?.conversationId;
		if (!id) throw new Error("missing task link");
		const handle = await app.team.taskConversation?.(app.speaker, app.book, id);
		if (!handle) throw new Error("missing task conversation");
		expect((await handle.run("Original context")).ok).toBe(true);
		const { url } = await make(task.id);
		const counts = [];
		for (const report of ["report-one", "report-two"]) {
			expect((await post(url, report)).status).toBe(204);
			await done(task.id);
			counts.push((await app.book.get(task.id))?.sessions.length);
			expect(app.turns.at(-1)?.text).toContain(report);
		}
		expect(counts).toEqual([1, 1]);
		expect(await app.book.get(task.id)).toEqual(task);
		expect(
			app.turns
				.filter((t) => t.agent?.task?.taskId === task.id)
				.map((t) => t.channel),
		).toEqual([handle.channel, handle.channel, handle.channel]);
		expect((await app.book.history(id))?.messages.map((m) => m.role)).toEqual([
			"user",
			"assistant",
			"handoff",
			"assistant",
			"handoff",
			"assistant",
		]);
	});

	test("a prepared link and an idle lease are not starts, and reassignment retires even a same-name main", async () => {
		let task = await app.book.create({ assignee: "scout" });
		const { url } = await make(task.id);
		for (const start of [true, true, false]) {
			task = await app.book.change(task, { kind: "newSession" });
			const id = task.sessions.at(-1)?.conversationId;
			if (!id) throw new Error("missing conversation");
			if (start) {
				const handle = await app.team.taskConversation?.(
					app.speaker,
					app.book,
					id,
				);
				expect((await handle?.run("begin"))?.ok).toBe(true);
			} else await (await app.book.startRun(id)).finish(1, "idle");
		}
		expect((await post(url, "newest started")).status).toBe(204);
		await done(task.id);
		expect(app.turns.at(-1)?.agent?.task?.conversationId).toBe(
			task.sessions[1]?.conversationId,
		);
		for (const agent of ["guide", "scout"]) {
			task = await app.book.change(task, { kind: "assign", agent });
		}
		expect((await post(url, "new assignment")).status).toBe(204);
		await done(task.id);
		const sessions = (await app.book.get(task.id))?.sessions;
		expect(sessions).toHaveLength(4);
		expect(sessions?.at(-1)).toMatchObject({
			assignmentVersion: task.assignmentVersion,
			conversationId: app.turns.at(-1)?.agent?.task?.conversationId,
			agent: "scout",
		});
	});

	test("working: concurrent posts are durable, never interrupt, and reach this exact main as handoff", async () => {
		const task = await app.book.change(
			await app.book.create({ assignee: "scout" }),
			{ kind: "newSession" },
		);
		const id = task.id;
		const { url } = await make(id);
		const conversationId = task.sessions[0]?.conversationId;
		if (!conversationId) throw new Error("missing link");
		const handle = await app.team.taskConversation?.(
			app.speaker,
			app.book,
			conversationId,
		);
		if (!handle) throw new Error("missing task");
		const before = app.turns.length;
		const running = handle.run("hold-open");
		try {
			await until(async () => app.pending.get(handle.channel));
			// The pin is visible to another connection even without a trusted PID.
			const [pin] =
				await sql`SELECT pg_try_advisory_xact_lock(hashtextextended(lease::text,560)) AS orphan
				FROM ledger_task_mains WHERE task_id=${id}`;
			expect(pin?.orphan).toBe(false);
			const replies = await Promise.all(
				["untrusted-a", "untrusted-b"].map((text) => post(url, text)),
			);
			expect(replies.map((r) => r.status)).toEqual([204, 204]);
			expect(await list(id)).toMatchObject({ unread: 2 });
			expect(app.turns).toHaveLength(before + 1);
			expect(app.stops).toEqual([]);
		} finally {
			app.pending.get(handle.channel)?.({ ok: true, text: "first done" });
			app.pending.delete(handle.channel);
			await running;
		}
		await until(async () =>
			app.turns
				.slice(before + 1)
				.map((r) => r.text)
				.join()
				.includes("untrusted-b")
				? true
				: undefined,
		);
		await done(id);
		const deliveries = app.turns.slice(before + 1);
		expect(deliveries).toHaveLength(1);
		for (const turn of deliveries) {
			expect(turn.channel).toBe(handle.channel);
			expect(turn.provenance).toBe("handoff");
			expect(turn.text).toContain("untrusted-a");
			expect(turn.byMessage).not.toBe(true);
			expect(turn.confirmed).toBeUndefined();
		}
		expect(
			(await app.book.history(conversationId))?.messages.map((m) => m.role),
		).toEqual(["user", "assistant", "handoff", "assistant"]);
	});

	test("a concurrent backlog takes one successor and spends each receipt once across batch boundaries", async () => {
		const task = await app.book.create();
		const { url } = await make(task.id);
		const inputs = Array.from({ length: 19 }, (_, i) => `packet-${i}-end`);
		const replies = await Promise.all(inputs.map((input) => post(url, input)));
		expect(replies.every((reply) => reply.status === 204)).toBe(true);
		expect(await list(task.id)).toMatchObject({ unread: inputs.length });
		await app.book.change(task, { kind: "assign", agent: "scout" });
		await done(task.id);
		const turns = app.turns.filter((r) => r.agent?.task?.taskId === task.id);
		expect(turns).toHaveLength(2);
		expect(turns[0]?.channel).toBe(turns[1]?.channel);
		expect((await app.book.get(task.id))?.sessions).toHaveLength(1);
		const sent = turns.map((r) => r.text).join("\n");
		for (const input of inputs) expect(sent.split(input)).toHaveLength(2);
	});

	test("archive and completion retire idle work even though reopening resets its card to idle", async () => {
		const original = await app.book.change(
			await app.book.create({ assignee: "guide" }),
			{ kind: "newSession" },
		);
		const { id } = original;
		const first = original.sessions[0]?.conversationId;
		if (!first) throw new Error("missing task link");
		const handle = await app.team.taskConversation?.(
			app.speaker,
			app.book,
			first,
		);
		expect((await handle?.run("Original work"))?.ok).toBe(true);
		const { url } = await make(id);
		let current = original;
		for (const kind of ["archive", "complete"] as const) {
			const closed = await app.book.change(current, { kind });
			expect((await post(url, `report-${kind}`)).status).toBe(204);
			await until(async () =>
				app.turns.find((r) => r.text.includes(`report-${kind}`)),
			);
			await done(id);
			const reopened = await app.book.get(id);
			if (!reopened) throw new Error("missing task");
			expect(reopened.status).toBe("open");
			expect(reopened.sessions).toHaveLength(closed.sessions.length + 1);
			expect(reopened.sessions[0]).toEqual(original.sessions[0]);
			expect(reopened.history[closed.version]?.change).toEqual({
				kind: "reopen",
			});
			expect(app.turns.at(-1)?.agent?.task?.taskId).toBe(id);
			current = reopened;
		}
	});

	test("an orphaned main and its exact status lease from a different boot do not block owner or inbox turns", async () => {
		for (const via of ["owner", "inbox"]) {
			const task = await app.book.change(
				await app.book.create({ assignee: "guide" }),
				{ kind: "newSession" },
			);
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("missing link");
			await app.book.startRun(id);
			const scope = via === "owner" ? "a".repeat(64) : null;
			const pid = via === "owner" ? 4242 : 1;
			const [old] =
				await sql`UPDATE ledger_status_cards SET runner_scope=${scope},runner_pid=${scope ? pid : null},runner_lease=CASE WHEN ${!!scope} THEN lease END WHERE conversation_id=${id} RETURNING lease`;
			await sql`INSERT INTO ledger_turn_requests(conversation_id,request_id,lease,pending) VALUES (${id},${crypto.randomUUID()},${old.lease},false)`;
			await sql`INSERT INTO ledger_task_mains(team_id,owner_id,task_id,lease,runner_scope,runner_pid) VALUES (${team},${principal("owner")},${task.id},${old.lease},${scope},${pid})`;
			if (via === "owner") {
				const { version, assignmentVersion } = task;
				const response = await rest(
					app,
					`tasks/${task.id}/sessions/${id}/send`,
					{
						method: "POST",
						body: JSON.stringify({
							version,
							assignmentVersion,
							text: "resume owner",
						}),
					},
				);
				expect(response.status).toBe(200);
				expect(await response.json()).toMatchObject({ status: "answered" });
			} else {
				const { url } = await make(task.id);
				expect((await post(url, "resume inbox")).status).toBe(204);
				await done(task.id);
			}
			expect(app.turns.at(-1)?.agent?.task?.taskId).toBe(task.id);
			expect(
				await sql`SELECT 1 FROM ledger_task_mains WHERE lease=${old.lease}`,
			).toHaveLength(0);
		}
	}, 12_000);

	test("a competing host cannot steal a live main, but recovers its unread handoff after an actual process exit", async () => {
		await app.stop();
		try {
			await withOrigin(async (origin, finish, reopen, suspended) => {
				const path = route(origin.taskId);
				const response = await rest(origin, path, create({ once: true }));
				expect(response.status).toBe(201);
				const made = (await response.json()) as CreatedWebhookView;
				const observer = await reopen();
				try {
					await suspended(async () => {
						const accepted = await fetch(
							`http://localhost${new URL(made.url).pathname}`,
							{
								unix: observer.socket,
								method: "POST",
								body: '{"content":"surviving input"}',
							} as never,
						);
						expect(accepted.status).toBe(204);
						expect(await (await rest(observer, path, pinned())).json()).toEqual(
							{
								webhooks: [],
								unread: 1,
							},
						);
						expect(observer.turns).toHaveLength(0);
					});
					await finish("crash");
					await until(async () => observer.turns[0], 8500);
					expect(observer.turns).toHaveLength(1);
					expect(observer.turns[0]).toMatchObject({
						channel: origin.channel,
						provenance: "handoff",
						text: expect.stringContaining("surviving input"),
					});
					expect(await (await rest(observer, path, pinned())).json()).toEqual({
						webhooks: [],
						unread: 0,
					});
				} finally {
					await observer.stop();
				}
			});
		} finally {
			app = await start();
		}
	}, 30_000);

	test("a pending post survives restart and waits for assignment; a reassignment cannot overlap the outgoing main", async () => {
		const task = await app.book.create();
		const name = `Reports "<&>" ${"📣".repeat(32)}`;
		const { url } = await make(task.id, { once: true, name });
		expect((await post(url, "hold-open queue")).status).toBe(204);
		await app.stop();
		app = await start();
		expect((await post(url, "duplicate")).status).toBe(404);
		expect(await list(task.id)).toEqual({ webhooks: [], unread: 1 });
		expect(app.turns).toHaveLength(0);
		await app.book.change(task, { kind: "assign", agent: "scout" });
		const old = await until(async () =>
			app.turns.find((r) => r.text.includes("hold-open queue")),
		);
		expect(old.agent?.name).toBe("scout");
		try {
			const hook = await make(task.id);
			expect((await post(hook.url, "after-reassignment")).status).toBe(204);
			const current = await app.book.get(task.id);
			if (!current) throw new Error("missing task");
			await app.book.change(current, { kind: "assign", agent: "guide" });
			expect(app.turns).toHaveLength(1);
		} finally {
			app.pending.get(old.channel)?.({ ok: true, text: "stale reply" });
			app.pending.delete(old.channel);
		}
		const fresh = await until(async () =>
			app.turns.find((r) => r.text.includes("after-reassignment")),
		);
		expect(fresh.agent?.name).toBe("guide");
		expect(fresh.channel).not.toBe(old.channel);
		expect(fresh.text).not.toContain("hold-open queue");
		await done(task.id);
		await app.stop();
		app = await start();
		expect(await list(task.id)).toMatchObject({ unread: 0 });
		expect(app.turns).toHaveLength(0);
		const previews = async (path: string, who = "owner") => {
			const result = (await (
				await rest(app, path, pinned(who))
			).json()) as TasksView;
			return result.tasks.find((item) => item.id === task.id)?.sessions;
		};
		const path = "tasks?previews=1&limit=25";
		const sessions = await previews(path);
		const oldId = sessions?.[0]?.conversationId;
		if (!oldId) throw new Error("missing previous assignment");
		const body = (await app.book.history(oldId))?.messages[0]?.text;
		if (!body) throw new Error("missing handoff");
		expect(body).toStartWith("Incoming task Webhook.");
		expect(old.text).toEndWith(body);
		expect(sessions?.[0]?.preview).toEqual({
			text: [...body].slice(0, 160).join(""),
			webhookName: name,
			at: expect.any(String),
			count: 1,
		});
		expect(sessions?.[1]?.preview).not.toHaveProperty("webhookName");
		expect((await previews("tasks"))?.[0]?.preview).toBeUndefined();
		expect(await previews(path, "other")).toBeUndefined();
	}, 20_000);
});

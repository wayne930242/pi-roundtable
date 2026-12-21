import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { agentRoomKey, type TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { CampaignHistoryView } from "../api-types.ts";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

const report = {
	result: "Seven checked",
	evidence: "Appendix %_",
	unfinished: ["English copy"],
};
const input = (task: TaskSummary, text: string) => ({
	version: task.version,
	assignmentVersion: task.assignmentVersion,
	text,
	requestId: crypto.randomUUID(),
});
describeDb("owner campaign history and explicit submissions", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
	}, 30000);
	afterAll(async () => app?.stop());
	afterEach(() => {
		delete app.controls.during;
		delete app.controls.verify;
		delete app.controls.blocked;
	});
	const read = (path: string, body?: unknown, who = "owner") =>
		rest(app, path, {
			who,
			headers: { "x-task-principal": encodeURIComponent(app.principal(who)) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	async function get(path: string) {
		const response = await read(path);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("no-store");
		return response.json() as Promise<{ cursor?: string }>;
	}
	async function prepare(current?: TaskSummary) {
		const task = await app.book.change(
			current ??
				(await app.book.create({ title: "Numbers", assignee: "scout" })),
			{ kind: "newSession" },
		);
		const link = task.sessions.at(-1);
		if (!link) throw new Error("Not prepared");
		return { task, id: link.conversationId };
	}
	function closing() {
		app.controls.during = async ({ agent, channel, speaker }) => {
			const worker = app.ledger.forTurn({ agent, channel, speaker });
			await worker.closeCampaign?.(report);
		};
	}
	async function run(id: string, text: string, close = false) {
		if (close) closing();
		const handle = await app.team.taskConversation?.(app.speaker, app.book, id);
		expect((await handle?.run(text))?.ok).toBe(true);
		delete app.controls.during;
	}
	test("only an owner's open campaign shows the exact opening delivery across assignment and pages", async () => {
		const { book, ledger, host } = app;
		const sql = host.context.database();
		const { id: taskId } = await book.create({ assignee: "scout" });
		const root = `tasks/${taskId}/campaign-history`;
		const page = async (query = "") =>
			(await get(root + query)) as CampaignHistoryView;
		async function hook(id: string) {
			const hooks = book.webhooks?.({
				taskId: id,
				checkSession: async () => true,
				veto: () => false,
			});
			if (!hooks) throw new Error("missing hooks");
			return hooks.create({ name: "Build reports" });
		}
		const { webhook, token } = await hook(taskId);
		async function deliver(count: number) {
			const accept = await ledger.incoming?.(webhook.id, token);
			expect(await accept?.("ready")).toBe(true);
			await until(async () => {
				const spent =
					await sql`SELECT 1 FROM ledger_task_inbox i JOIN ledger_turn_requests r ON r.lease=i.dispatched WHERE i.hook_id=${webhook.id} AND NOT r.pending`;
				return spent.length === count ? true : undefined;
			});
		}
		await deliver(1);
		const opening = (await page()).campaigns[0];
		if (!opening) throw new Error("missing campaign");
		const id = opening.conversationId;
		expect(opening.preview).toStartWith("Incoming task Webhook.");
		expect(opening.webhookName).toBe("Build reports");
		async function ownerCampaign(conversationId: string) {
			const page = await book.listCampaignsPage?.({
				taskId,
				conversationId,
				limit: 1,
			});
			const campaign = page?.campaigns[0];
			if (!campaign) throw new Error("missing owner campaign");
			expect(campaign.conversationId).toBe(conversationId);
			return campaign;
		}
		expect((await ownerCampaign(id)).webhookName).toBe("Build reports");
		const [scope]: { team_id: string; owner_id: string }[] =
			await sql`SELECT team_id, owner_id FROM ledger_task_webhooks WHERE id=${webhook.id}`;
		if (!scope) throw new Error("missing hook scope");
		// Keep the task number and spent receipt fixed. Change only one scope key at a time.
		for (const [team, owner] of [
			[crypto.randomUUID(), scope.owner_id],
			[scope.team_id, crypto.randomUUID()],
		] as const) {
			await sql.begin(async (tx) => {
				await tx`INSERT INTO ledger_tasks (team_id,owner_id,id,title,description)
					VALUES (${team},${owner},${taskId},'Other task','')`;
				await tx`UPDATE ledger_task_webhooks SET team_id=${team}, owner_id=${owner} WHERE id=${webhook.id}`;
			});
			try {
				const campaign = await ownerCampaign(id);
				expect(campaign.preview).toBe(opening.preview);
				expect(campaign).not.toHaveProperty("webhookName");
			} finally {
				await sql.begin(async (tx) => {
					await tx`UPDATE ledger_task_webhooks SET team_id=${scope.team_id}, owner_id=${scope.owner_id} WHERE id=${webhook.id}`;
					await tx`DELETE FROM ledger_tasks WHERE team_id=${team} AND owner_id=${owner} AND id=${taskId}`;
				});
			}
			expect((await ownerCampaign(id)).webhookName).toBe("Build reports");
		}
		expect(await get(`${root}/${id}`)).toMatchObject(opening);
		expect((await read(root, undefined, "other")).status).toBe(404);
		const home = agentRoomKey(app.surface, "guide");
		const manager = ledger.forTurn({
			speaker: app.speaker,
			channel: home,
			agent: { name: "guide", home, session: home },
		});
		expect(
			(await manager.listCampaignsPage?.({ taskId, limit: 1 }))?.campaigns[0],
		).not.toHaveProperty("webhookName");
		await sql`UPDATE ledger_messages SET role='user' WHERE conversation_id=${id} AND role='handoff'`;
		expect((await page()).campaigns[0]).not.toHaveProperty("webhookName");
		await sql`UPDATE ledger_messages SET role='handoff' WHERE conversation_id=${id} AND role='user'`;
		const foreign = await hook((await book.create()).id);
		await sql`UPDATE ledger_task_inbox SET hook_id=${foreign.webhook.id} WHERE hook_id=${webhook.id}`;
		expect((await page()).campaigns[0]).not.toHaveProperty("webhookName");
		await sql`UPDATE ledger_task_inbox SET hook_id=${webhook.id} WHERE hook_id=${foreign.webhook.id}`;
		const current = await book.get(taskId);
		if (!current) throw new Error("missing task");
		await book.change(current, { kind: "assign", agent: "old" });
		closing();
		await deliver(2);
		// Spending the receipt can precede the worker's closing.
		const closed = await until(async () => {
			const latest = (await book.listCampaignsPage?.({ taskId, limit: 1 }))
				?.campaigns[0];
			return latest?.closed ? latest : undefined;
		});
		delete app.controls.during;
		expect(closed.preview).toBe(report.result);
		expect(closed).not.toHaveProperty("webhookName");
		const head = await page("?limit=1");
		expect(head.campaigns[0]).toMatchObject({
			closed: true,
			preview: report.result,
		});
		expect(head.campaigns[0]).not.toHaveProperty("webhookName");
		expect(head.campaigns[0]?.conversationId).toBe(closed.conversationId);
		if (!head.more) throw new Error("missing cursor");
		expect(
			(await page(`?limit=1&cursor=${encodeURIComponent(head.cursor)}`))
				.campaigns,
		).toEqual([opening]);
		expect((await page("?query=Incoming")).matches).toBe(2);
		const spoof = await prepare(await book.get(taskId));
		await run(spoof.id, opening.preview);
		expect((await page()).campaigns[0]).not.toHaveProperty("webhookName");
	}, 15000);
	test("one dispatch-ordered snapshot, stable real numbers, literal closing matches, ties, late dispatch and closing", async () => {
		const late = await prepare();
		const a = await prepare(late.task),
			b = await prepare(a.task),
			c = await prepare(b.task),
			d = await prepare(c.task),
			unused = await prepare(d.task),
			legacy = await prepare(unused.task);
		const sql = app.host.context.database();
		await sql`UPDATE ledger_events SET campaign_enabled=false WHERE conversation_id=${legacy.id}`;
		await run(legacy.id, "Appendix %_");
		await run(a.id, "first");
		await run(b.id, "second", true);
		await run(c.id, "third");
		await run(d.id, "Appendix %_");
		await run(a.id, "closing later", true);
		const root = `tasks/${a.task.id}/campaign-history`;
		await sql`UPDATE ledger_campaigns SET started_at='2025-12-01' WHERE conversation_id IN (${a.id},${b.id},${c.id},${d.id})`;
		const query = `?limit=1&query=${encodeURIComponent("appendix %_")}`;
		expect(await get(root + query)).toMatchObject({
			total: 4,
			matches: 1,
			more: false,
			campaigns: [{ number: 4, conversationId: d.id, closed: false }],
		});
		const url = `${root}${query}&includeClosings=1`;
		const first = await get(url);
		expect(first).toMatchObject({
			total: 4,
			matches: 3,
			more: true,
			campaigns: [{ number: 4, conversationId: d.id }],
		});
		await run(c.id, "late closing", true);
		await run(late.id, "late", true);
		await sql`UPDATE ledger_campaigns SET started_at='2025-11-01' WHERE conversation_id=${late.id}`;
		const second = await get(`${url}&cursor=${first.cursor}`);
		expect(second).toMatchObject({
			total: 4,
			matches: 3,
			more: true,
			campaigns: [{ number: 2, conversationId: b.id, closed: true }],
		});
		expect(await get(`${url}&cursor=${second.cursor}`)).toMatchObject({
			total: 4,
			more: false,
			campaigns: [{ number: 1, conversationId: a.id }],
		});
		expect(
			(await read(`${root}${query}&cursor=${first.cursor}`)).status,
		).not.toBe(200);
		expect(await get(root)).toMatchObject({
			total: 5,
			matches: 5,
			campaigns: [
				{ number: 4 },
				{ number: 3 },
				{ number: 2 },
				{ number: 1 },
				{ number: 5 },
			],
		});
		expect(await get(`${root}/${a.id}`)).toMatchObject({
			number: 1,
			closing: report,
			total: 5,
		});
		for (const id of [unused.id, legacy.id])
			expect((await read(`${root}/${id}`)).status).toBe(404);
	});
	test("history identifies the closed link without exposing its receipt; live and legacy links still accept speech", async () => {
		const closed = await prepare();
		const live = await prepare(closed.task);
		const { task, id: legacy } = await prepare(live.task);
		const sql = app.host.context.database();
		await sql`UPDATE ledger_events SET campaign_enabled=false WHERE conversation_id=${legacy}`;
		await run(closed.id, "check", true);
		await run(live.id, "still open");
		await run(legacy, "older conversation");
		const root = `tasks/${task.id}/sessions`;
		const before = app.turns.length;
		for (const id of [live.id, legacy]) {
			expect(await get(`${root}/${id}/history`)).not.toHaveProperty(
				"campaignClosed",
			);
			expect((await read(`${root}/${id}/send`, input(task, id))).status).toBe(
				200,
			);
		}
		expect(app.turns.slice(before).map((turn) => turn.text)).toEqual([
			live.id,
			legacy,
		]);
		expect(await app.book.campaign?.(legacy)).toBeUndefined();
		const page = await get(`${root}/${closed.id}/history`);
		expect(JSON.stringify(page)).not.toContain(report.evidence);
		expect(page).toHaveProperty("campaignClosed", true);
	});
	for (const action of ["send", "resume"] as const)
		test(`a stale ${action} cannot wake a closed campaign, record speech or reopen the task`, async () => {
			const { task, id } = await prepare();
			await run(id, "check", true);
			const source =
				action === "resume"
					? await app.book.change(task, { kind: "complete" })
					: task;
			const before = app.turns.length;
			const history = await app.book.history(id);
			const response = await read(
				`tasks/${task.id}/sessions/${id}/${action}`,
				input(source, "stale speech"),
			);
			expect(app.turns.slice(before).map((turn) => turn.text)).toEqual([]);
			expect(response.status).toBe(409);
			expect(await app.book.history(id)).toEqual(history);
			expect(await app.book.get(task.id)).toEqual(source);
		});
	test("a campaign closes after the ordinary send was reserved but before the queue releases it", async () => {
		const { task, id } = await prepare();
		const handle = await app.team.taskConversation?.(app.speaker, app.book, id);
		if (!handle) throw new Error("missing conversation");
		const busy = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		app.controls.during = async ({ agent, channel, speaker, text }) => {
			if (text !== "original") return;
			busy.resolve();
			await finish.promise;
			await app.ledger
				.forTurn({ agent, channel, speaker })
				.closeCampaign?.(report);
		};
		const original = handle.run("original");
		await busy.promise;
		const before = app.turns.length;
		const body = input(task, "queued stale speech");
		const send = read(`tasks/${task.id}/sessions/${id}/send`, body);
		try {
			const sql = app.host.context.database();
			await until(
				async () =>
					(
						await sql`SELECT 1 FROM ledger_turn_requests WHERE conversation_id=${id} AND request_id=${body.requestId} AND pending`
					)[0],
			);
		} finally {
			finish.resolve();
			await Promise.allSettled([original, send]);
		}
		expect((await original).ok).toBe(true);
		expect(await app.book.closing?.(task.id, id)).toMatchObject(report);
		expect(app.turns.slice(before).map((turn) => turn.text)).toEqual([]);
		expect((await send).status).toBe(409);
		expect(
			(await app.book.history(id))?.messages.map((message) => message.text),
		).toEqual(["original", "done"]);
	}, 15000);
	for (const action of ["send", "followup"] as const)
		test(`only the exact stop can interrupt ${action} after closing`, async () => {
			const { task, id } = await prepare();
			if (action === "send") closing();
			else await run(id, "check", true);
			const question = input(task, "hold-open question");
			const route = action === "send" ? "sessions" : "campaign-history";
			const request = read(
				`tasks/${task.id}/${route}/${id}/${action}`,
				question,
			);
			const stop = async (requestId: string) =>
				(
					await read(`tasks/${task.id}/sessions/${id}/stop`, {
						assignmentVersion: task.assignmentVersion,
						requestId,
					})
				).json();
			const channel = `agenttask:${id}`;
			try {
				await until(async () => app.pending.get(channel));
				expect(await app.book.closing?.(task.id, id)).toMatchObject(report);
				expect(await stop(crypto.randomUUID())).toEqual({ stopped: false });
				expect(await stop(question.requestId)).toEqual({ stopped: true });
			} finally {
				app.pending.get(channel)?.({ ok: true, text: "cleanup" });
				await request;
			}
			expect(await (await request).json()).toMatchObject({ status: "stopped" });
		});
	for (const draft of [false, true])
		test(`follow-up stays closed; racing and replayed fresh requests spend one outing (draft=${draft})`, async () => {
			const original = await app.book.create({
				assignee: "scout",
				description: "never replay this",
				...(draft && { work: {} }),
			});
			closing();
			const id = draft
				? (
						await app.book.startDraft(original, {
							requestId: crypto.randomUUID(),
							recheck: async () => {},
							veto: () => false,
						})
					).session.conversationId
				: (await prepare(original)).id;
			if (!draft) await run(id, "check", true);
			delete app.controls.during;
			const task = await app.book.get(original.id);
			if (!task) throw new Error("missing task");
			const root = `tasks/${task.id}/campaign-history`;
			const path = `${root}/${id}`;
			const start = app.turns.length;
			const question = input(task, "Which table?");
			expect((await read(`${path}/followup`, question)).status).toBe(200);
			expect((await read(`${path}/followup`, question)).status).toBe(409);
			expect(app.turns[start]?.agent?.task?.conversationId).toBe(id);
			expect(app.turns[start]?.text).toContain(question.text);
			expect(await get(path)).toMatchObject({ closing: report, total: 1 });
			const again = input(task, "Recalculate from current data");
			const results = await Promise.all([
				read(`${path}/again`, again),
				read(`${path}/again`, again),
			]);
			expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
			const current = await app.book.get(task.id);
			if (!current) throw new Error("missing repeated task");
			expect(
				(await read(`${path}/again`, { ...again, version: current.version }))
					.status,
			).toBe(409);
			expect(app.turns.length).toBe(start + 2);
			const fresh = app.turns.at(-1);
			expect(fresh?.agent?.task?.taskId).toBe(task.id);
			expect(fresh?.agent?.task?.conversationId).not.toBe(id);
			expect(fresh?.text).toContain(again.text);
			expect(fresh?.text).not.toContain(original.description);
			expect(fresh?.byMessage).toBe(true);
			expect((await app.book.get(task.id))?.sessions).toHaveLength(2);
			expect(await get(path)).toMatchObject({ closing: report, total: 2 });
			expect(await get(root)).toMatchObject({
				campaigns: [
					{ number: 2, closed: false },
					{ number: 1, closed: true },
				],
			});
		});
	test("no unconfirmed draft, foreign link, stale assignment, missing pin, closed gate, or open campaign can dispatch", async () => {
		const { id, task } = await prepare();
		const other = await prepare();
		await run(other.id, "other", true);
		await run(id, "open");
		const url = `tasks/${task.id}/campaign-history`;
		const first = app.turns.length;
		for (const action of ["followup", "again"]) {
			for (const target of [id, other.id])
				expect(
					(await read(`${url}/${target}/${action}`, input(task, "test")))
						.status,
				).not.toBe(200);
		}
		expect(app.turns.length).toBe(first);
		await run(id, "done", true);
		const count = app.turns.length;
		const unconfirmed = await app.book.create({
			work: {},
			assignee: "scout",
			description: "not confirmed",
		});
		for (const action of ["followup", "again"]) {
			const path = `${url}/${id}/${action}`;
			const body = input(task, "test");
			expect((await read(path, body, "other")).status).not.toBe(200);
			expect(
				(await rest(app, path, { method: "POST", body: JSON.stringify(body) }))
					.status,
			).not.toBe(200);
			expect(
				(
					await read(
						`tasks/${unconfirmed.id}/campaign-history/${id}/${action}`,
						input(unconfirmed, "test"),
					)
				).status,
			).not.toBe(200);
			app.controls.blocked = true;
			expect((await read(path, body)).status).not.toBe(200);
			delete app.controls.blocked;
		}
		const moved = await app.book.change(task, {
			kind: "assign",
			agent: "guide",
		});
		const back = await app.book.change(moved, {
			kind: "assign",
			agent: "scout",
		});
		for (const action of ["followup", "again"])
			expect(
				(await read(`${url}/${id}/${action}`, input(back, "test"))).status,
			).not.toBe(200);
		expect(app.turns).toHaveLength(count);
	});
});

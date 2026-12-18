import { afterEach, expect, test } from "bun:test";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { taskLedger } from "../../builtin/task-ledger.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { registeredTools, toolNamed } from "../../testing/run-tool.ts";

const name = "task_standing_review";
const draft = {
	duplicateCheck: "No other active audit found",
	document: "Review next month's audit",
};
type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];
async function boot(team: string = crypto.randomUUID()) {
	const h = await draftHost(team, { campaigns: true });
	hosts.push(h);
	return h;
}
async function shutdown() {
	for (const h of hosts.splice(0)) await h.stop();
}
async function room(h: Host) {
	const home = agentRoomKey("app", "guide");
	const context = h.host.sessionContext({ session: home, home, name: "guide" });
	context.byMessage = () => true;
	context.speaker = () => h.speaker;
	async function tool(key: string) {
		const entry = h.host.context
			.sessions()
			.plan.tools.find((t) => t.name === `tool:${key}`);
		return toolNamed(
			await registeredTools(entry?.snapshot().factory(context)),
			key,
		);
	}
	const review = await tool(name);
	const get = await tool("task_get");
	return {
		context,
		run: (args: Record<string, unknown>, signal?: AbortSignal) =>
			review.execute("review", args, signal),
		get: (id: string, signal?: AbortSignal) =>
			get.execute("get", { id }, signal),
	};
}
async function linked(h: Host, legacy: boolean) {
	const id = h.speaker.principalId;
	await h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES ('review',${id},${id},'cli')`;
	if (!legacy) return { ...h.speaker, id: `review:${id}` };
	const contact = await h.identity.resolve({
		provider: "review",
		subject: id,
		legacyId: id,
		name: "Ada",
	});
	expect(contact).toMatchObject({ id, principalId: id, tier: "owner" });
	return contact;
}
async function request(h: Host) {
	const task = await h.book.create({ title: "Audit" });
	const pending = await h.book.requestStanding?.({
		taskId: task.id,
		requestId: crypto.randomUUID(),
	});
	if (!pending) throw new Error("missing request");
	return {
		action: "review",
		id: pending.id,
		version: pending.version,
		taskId: task.id,
		taskVersion: task.version,
		...draft,
	};
}

describeDb("direct owner coordinator review", () => {
	afterEach(shutdown);
	for (const kind of ["legacy", "qualified"]) {
		test(`unlinking a ${kind} login revokes inbox, continuation, review and task_get without removing owner`, async () => {
			const h = await boot();
			const input = await request(h);
			const newer = await request(h);
			const { context, run, get } = await room(h);
			const reader = await linked(h, kind === "legacy");
			context.speaker = () => reader;
			const list = { action: "list", limit: 1 };
			const first = await run(list);
			expect(first.content[0]?.text).toContain(newer.id);
			const { cursor } = JSON.parse(first.content[0]?.text ?? "null");
			expect(cursor).toBeString();
			const next = { ...list, cursor };
			expect((await run(next)).content[0]?.text).toContain(input.id);
			expect((await get(input.taskId)).content[0]?.text).toContain(
				input.taskId,
			);
			expect((await run(newer)).isError).not.toBe(true);

			const id = h.speaker.principalId;
			await h.sql`DELETE FROM principal_identities WHERE provider='review' AND subject=${id}`;
			expect(await h.identity.tierOf(id)).toBe("owner");
			const denied = {
				inbox: await run(list),
				next: await run(next),
				get: await get(input.taskId),
				review: await run(input),
			};
			const rows =
				await h.sql`SELECT request_id FROM ledger_standing_reviews WHERE request_id=${input.id}`;
			context.speaker = () => h.speaker;
			const reused = await run(next);
			expect({
				inbox: denied.inbox.isError,
				next: denied.next.isError,
				get: denied.get.isError,
				review: denied.review.isError,
				saved: rows.length,
				reused: reused.isError,
			}).toEqual({
				inbox: true,
				next: true,
				get: true,
				review: true,
				saved: 0,
				reused: true,
			});
			for (const secret of [input.id, newer.id, input.taskId, draft.document])
				expect(JSON.stringify(denied)).not.toContain(secret);
			expect((await run(list)).content[0]?.text).toContain(newer.id);
			expect((await get(input.taskId)).content[0]?.text).toContain(
				input.taskId,
			);
			expect((await run(input)).isError).not.toBe(true);
			expect(await h.book.standingRequest?.(input.id)).toMatchObject({
				review: draft,
			});
		});
	}
	test("task_get withholds a finished read after a same-id reader change or cancellation", async () => {
		const h = await boot();
		const { taskId } = await request(h);
		const { context, get } = await room(h);
		const contact = await linked(h, true);
		const controller = new AbortController();
		const forTurn = h.ledger.forTurn;
		let reads = 0;
		h.ledger.forTurn = (turn) => {
			const book = forTurn(turn);
			const read = book.get;
			book.get = async (id) => {
				const result = await read(id);
				if (result?.id === taskId) reads++;
				if (reads === 1) context.speaker = () => h.speaker;
				else controller.abort();
				return result;
			};
			return book;
		};
		context.speaker = () => contact;
		const switched = await get(taskId);
		context.speaker = () => contact;
		const cancelled = await get(taskId, controller.signal);
		expect(reads).toBe(2);
		for (const result of [switched, cancelled]) {
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result)).not.toContain(taskId);
		}
	});
	test("registration is not authority: indirect turns, lost role, unlinked identity and a final session veto cannot read or write", async () => {
		const h = await boot();
		const input = await request(h);
		const { context, run } = await room(h);
		async function deny() {
			for (const args of [input, { action: "list" }])
				expect(await run(args)).toMatchObject({ isError: true });
		}
		context.byMessage = () => false;
		await deny();
		context.byMessage = () => true;
		context.provenance = () => "handoff";
		await deny();
		context.provenance = () => undefined;
		context.speaker = () => ({ ...h.speaker, tier: "admin" });
		await deny();
		context.speaker = () => ({ ...h.speaker, id: `review:${h.speaker.id}` });
		await h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES ('review',${h.speaker.id},${h.speaker.principalId},'config')`;
		expect((await run({ action: "list" })).content[0]?.text).toContain(
			input.id,
		);
		await h.sql`DELETE FROM principal_identities WHERE provider='review' AND subject=${h.speaker.id}`;
		await deny();
		context.speaker = () => h.speaker;
		const original = h.server.team.coordinator;
		h.server.team.coordinator = () => "scout";
		try {
			await deny();
		} finally {
			h.server.team.coordinator = original;
		}
		expect(await run(input, AbortSignal.abort())).toMatchObject({
			isError: true,
		});
		let calls = 0;
		context.byMessage = () => ++calls < 4;
		expect(await run(input)).toMatchObject({ isError: true });
		expect(calls).toBe(4);
		expect(await h.book.standingRequest?.(input.id)).not.toHaveProperty(
			"review",
		);
		expect(
			await h.sql`SELECT * FROM ledger_standing_reviews WHERE request_id=${input.id}`,
		).toHaveLength(0);
	});
	test("the same task lock orders a pending review and a stale owner decision; no second writer can spend that revision", async () => {
		const h = await boot();
		const { run } = await room(h);
		const input = await request(h);
		const [review, decision] = await Promise.allSettled([
			run(input),
			h.book.dismissStanding?.(input, "refuse"),
		]);
		if (review.status !== "fulfilled") throw review.reason;
		const current = await h.book.standingRequest?.(input.id);
		expect(current?.version).toBe(2);
		if (current?.status === "pending") {
			expect(current.review).toMatchObject(draft);
			expect(review.value.isError).not.toBe(true);
			expect(decision).toMatchObject({
				status: "rejected",
				reason: { code: "conflict" },
			});
			expect(await h.book.dismissStanding?.(current, "refuse")).toMatchObject({
				version: 3,
			});
		} else {
			expect(current?.status).toBe("refused");
			expect(current).not.toHaveProperty("review");
			expect(review.value.isError).toBe(true);
			expect(decision.status).toBe("fulfilled");
		}
		expect(await run(input)).toMatchObject({ isError: true });
		expect(await h.book.get(input.taskId)).not.toHaveProperty(
			"standingPending",
		);
	});
	test("reviewing an older request between pages preserves membership and survives migration reruns and restart", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const input = await request(h);
		await request(h);
		const { run } = await room(h);
		const page = await h.book.listStandingRequestsPage?.({ limit: 1 });
		if (!page?.more) throw new Error("no page");
		const result = await run(input);
		expect(result.isError).not.toBe(true);
		const next = await h.book.listStandingRequestsPage?.({
			limit: 1,
			cursor: page.cursor,
		});
		const saved = next?.requests[0];
		expect(saved).toMatchObject({
			id: input.id,
			version: 2,
			review: { agent: "guide", ...draft },
		});
		const migration = taskLedger().migrations?.find(
			(m) => m.name === "standing-reviews",
		);
		if (!migration) throw new Error("no migration");
		await migration.up(h.sql);
		await migration.up(h.sql);
		await shutdown();
		const restarted = await boot(team);
		expect(await restarted.book.standingRequest?.(input.id)).toEqual(saved);
		expect(await (await room(restarted)).run(input)).toEqual(result);
		expect(restarted.runtime.turns).toEqual([]);
	}, 20000);
});

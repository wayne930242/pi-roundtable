import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { taskHandoffText } from "../../agents/agent-prompt.ts";
import { describeDb, requireDatabase } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import type { TaskLedgerView } from "./ledger.ts";
import { ledgerService } from "./service.ts";

const work = {
	description: "only the confirmed document",
	work: {},
	assignee: "scout",
};
const submit = (recheck = async () => {}) => ({
	requestId: crypto.randomUUID(),
	recheck,
	veto: () => false,
});

async function saved(book: TaskLedgerView, id: string) {
	const task = await book.get(id);
	if (!task) throw new Error("missing task");
	return task;
}

// Summarize outcomes so a failing assertion never prints a whole oversized source.
async function outcome(promise: Promise<unknown>) {
	return promise.then(
		() => "accepted",
		(error) => error.code ?? error.message,
	);
}

// Independent pools and ledger guards on the same team's real conversation queue.
describeDb("admission on a confirmed work assignment", () => {
	const team = crypto.randomUUID();
	let first: Awaited<ReturnType<typeof draftHost>>;
	let peer: Pick<typeof first, "sql" | "book" | "open">;
	beforeAll(async () => {
		first = await draftHost(team);
		const { server, identity, speaker } = first;
		const open = server.team.taskConversation;
		if (!open) throw new Error("missing task conversations");
		const sql = new SQL(requireDatabase());
		const book = ledgerService(sql, { server, identity }).ledger.forOwner(
			speaker,
		);
		peer = { sql, book, open: (id) => open(speaker, book, id) };
	}, 20_000);
	afterAll(async () => {
		await peer?.sql.close();
		await first?.stop();
	});

	async function requests(id: string) {
		return peer.sql`SELECT request_id, pending FROM ledger_turn_requests WHERE conversation_id=${id} ORDER BY admission`;
	}

	test("legacy prepare/start cannot send the hidden title and summary on a second link", async () => {
		const { book, runtime } = first;
		const draft = await book.change(
			await book.create({ ...work, title: "private title" }),
			{
				kind: "assign",
				agent: work.assignee,
				handoff: "private notes",
			},
		);
		const before = runtime.turns.length;
		const { session } = await book.startDraft(draft, submit());
		const started = await saved(peer.book, draft.id);
		const result = await outcome(
			peer.book
				.change(started, { kind: "newSession" })
				.then(async (prepared) => {
					const link = prepared.sessions.at(-1);
					if (!link) throw new Error("missing preparation");
					const handle = await first.open(link.conversationId);
					return handle.handoff(
						[prepared.title, prepared.description, prepared.handoff].join("\n"),
					);
				}),
		);
		expect({
			result,
			turns: runtime.turns.slice(before).map((t) => t.text),
			links: (await book.get(draft.id))?.sessions,
		}).toEqual({
			result: "conflict",
			turns: [taskHandoffText(work.description)],
			links: [session],
		});
		expect(await book.get(draft.id)).toEqual(started);
	});

	test("already stored extra links remain usable for speech but not for a legacy handoff on that assignment", async () => {
		const { book, sql } = first;
		const draft = await book.create(work);
		const { session } = await book.startDraft(draft, submit());
		const other = crypto.randomUUID();
		// A second link created by the old prepare path, before the fix.
		await sql`WITH task AS (UPDATE ledger_tasks SET version=version+1 WHERE team_id=${team} AND id=${draft.id} RETURNING *)
			INSERT INTO ledger_events (team_id,owner_id,task_id,version,at,agent,change,assignment_version,conversation_id,session_agent)
			SELECT team_id,owner_id,id,version,now(),NULL,'{"kind":"newSession"}',assignment_version,${other},assignee FROM task`;
		const old = await peer.open(other);
		await expect(old.handoff("private notes")).rejects.toMatchObject({
			code: "conflict",
		});
		expect((await old.run("continue here")).ok).toBe(true);
		expect((await book.history(other))?.messages[0]?.text).toBe(
			"continue here",
		);
		const edited = await book.change(await saved(book, draft.id), {
			kind: "edit",
			title: "edited",
			description: "not confirmed",
		});
		const reopened = await book.reopenSession(
			await book.change(edited, { kind: "complete" }),
			session.conversationId,
		);
		await expect(
			book.change(reopened, { kind: "newSession" }),
		).rejects.toMatchObject({ code: "conflict" });
		const reassigned = await book.change(reopened, {
			kind: "assign",
			agent: work.assignee,
			handoff: "new brief",
		});
		const next = await book.change(reassigned, { kind: "newSession" });
		const id = next.sessions.at(-1)?.conversationId;
		if (!id) throw new Error("missing new assignment");
		expect((await (await peer.open(id)).handoff(next.handoff)).ok).toBe(true);
		expect(await book.resolveSession(other)).toBeUndefined();
		expect(
			(await book.history(session.conversationId))?.messages[0]?.text,
		).toBe(work.description);
	});

	for (const stage of ["listed", "saved", "published"] as const) {
		test(`a second pool cannot displace the opening when ${stage}; rejected speech stays out of history`, async () => {
			const { book, runtime } = first;
			const draft = await book.create(work);
			const before = runtime.turns.length;
			const spoken = crypto.randomUUID();
			let result: string | undefined;
			const request = submit(async () => {
				if (result) return;
				const task = (await peer.book.list()).find((t) => t.id === draft.id);
				const id = task?.sessions[0]?.conversationId;
				if (!id) return;
				if (
					stage === "saved" &&
					!(await peer.book.history(id))?.messages.length
				)
					return;
				if (
					stage === "published" &&
					!(await peer.book.statusCards()).some(
						(c) => c.conversationId === id && c.status === "running",
					)
				)
					return;
				if (!task) throw new Error("missing linked task");
				// Before enqueue, drive the entire public run. Once the queue is busy,
				// probe the transport's reservation, not a wait behind our own turn.
				result = await outcome(
					stage === "listed"
						? (await peer.open(id)).run("hi", undefined, undefined, spoken)
						: first.submit(
								first.speaker,
								peer.book,
								{
									...submit(),
									requestId: spoken,
									taskId: draft.id,
									conversationId: id,
									version: task.version,
									resume: false,
								},
								async () => {},
							),
				);
			});
			const opened = await outcome(book.startDraft(draft, request));
			const id = (await saved(book, draft.id)).sessions[0]?.conversationId;
			if (!id) throw new Error("missing opening");
			expect({
				opened,
				result,
				sent: runtime.turns.slice(before).map((t) => [t.provenance, t.text]),
				messages: (await book.history(id))?.messages.map((m) => [
					m.role,
					m.text,
				]),
			}).toEqual({
				opened: "accepted",
				result: "conflict",
				sent: [["handoff", taskHandoffText(work.description)]],
				messages: [
					["handoff", work.description],
					["assistant", "scout ok"],
				],
			});
			expect(await requests(id)).toEqual([
				{ request_id: request.requestId, pending: false },
			]);
			expect(
				(await (await peer.open(id)).run("hi", undefined, undefined, spoken))
					.ok,
			).toBe(true);
			expect(
				runtime.turns.slice(before + 1).map((t) => [t.provenance, t.text]),
			).toEqual([[undefined, "hi"]]);
			expect((await book.history(id))?.messages[2]).toMatchObject({
				role: "user",
				text: "hi",
			});
		});
	}

	for (const stage of ["listed", "published"] as const) {
		test(`a direct publisher cannot take the opening when ${stage}`, async () => {
			const draft = await first.book.create(work);
			let result: string | undefined;
			const request = submit(async () => {
				const id = (await peer.book.get(draft.id))?.work?.initial
					?.conversationId;
				if (!id || result) return;
				if (
					stage === "published" &&
					!(await peer.book.statusCards()).some((c) => c.conversationId === id)
				)
					return;
				result = await outcome(peer.book.startRun(id));
			});
			const opened = await outcome(first.book.startDraft(draft, request));
			expect({ result, opened }).toEqual({
				result: "conflict",
				opened: "accepted",
			});
		});
	}

	for (const queued of [false, true]) {
		test(`exact Stop before recording (queued=${queued}) leaves no message or stale reservation`, async () => {
			const { book, runtime, queue } = first;
			const draft = await book.create(work);
			const before = runtime.turns.length;
			let stopped = false;
			const request = submit(async () => {
				const id = (await peer.book.get(draft.id))?.work?.initial
					?.conversationId;
				if (!id || stopped || (queued && !queue.size(`agenttask:${id}`)))
					return;
				const handle = await first.open(id);
				expect(await handle.stopRequest?.(crypto.randomUUID())).toBe(false);
				stopped = (await handle.stopRequest?.(request.requestId)) === true;
			});
			const {
				session: { conversationId: id },
				status,
			} = await book.startDraft(draft, request);
			expect({ stopped, status }).toEqual({ stopped: true, status: "stopped" });
			expect(await requests(id)).toEqual([
				{ request_id: request.requestId, pending: false },
			]);
			expect((await book.history(id))?.messages).toEqual([]);
			expect(runtime.turns).toHaveLength(before);
			const handle = await peer.open(id);
			await expect(handle.handoff(work.description)).rejects.toMatchObject({
				code: "conflict",
			});
			expect((await handle.run("manual")).ok).toBe(true);
		});
	}

	test("cancellation during preparation spends only the opening and frees the link", async () => {
		const draft = await first.book.create(work);
		const request = submit(async () => {
			if ((await peer.book.get(draft.id))?.work?.initial)
				throw new Error("login lost");
		});
		await expect(first.book.startDraft(draft, request)).rejects.toThrow(
			"login lost",
		);
		const started = await saved(peer.book, draft.id);
		const id = started.work?.initial?.conversationId;
		if (!id) throw new Error("missing link");
		expect(await requests(id)).toEqual([
			{ request_id: request.requestId, pending: false },
		]);
		await expect(peer.book.startDraft(started, submit())).rejects.toMatchObject(
			{ code: "conflict" },
		);
		expect((await (await peer.open(id)).run("manual")).ok).toBe(true);
	});

	test("a crash after commit needs neither a restart of the other host nor another handoff", async () => {
		const draft = await first.book.create(work);
		const root = mkdtempSync(join(tmpdir(), "draft-crash-"));
		try {
			const child = Bun.spawn(
				[
					process.execPath,
					"--no-env-file",
					join(import.meta.dir, "../../testing/fixtures/draft-host.ts"),
					team,
					draft.id,
				],
				{
					env: {
						TMPDIR: root,
						ROUNDTABLE_TEST_DATABASE_URL: requireDatabase(),
					},
					stderr: "inherit",
				},
			);
			expect(await child.exited).toBe(42);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
		const started = await saved(peer.book, draft.id);
		const id = started.work?.initial?.conversationId;
		if (!id) throw new Error("missing link");
		const handle = await peer.open(id);
		expect((await peer.book.history(id))?.messages).toEqual([]);
		await expect(peer.book.startDraft(started, submit())).rejects.toMatchObject(
			{ code: "conflict" },
		);
		expect((await handle.run("only this")).ok).toBe(true);
		expect((await peer.book.history(id))?.messages.map((m) => m.text)).toEqual([
			"only this",
			"scout ok",
		]);
		expect(
			(await requests(id)).map((r: { pending: boolean }) => r.pending),
		).toEqual([false, false]);
	}, 20_000);

	test("the source limit counts UTF-8 bytes before writing any task or event", async () => {
		const { book, sql } = first;
		const source = "📜".repeat(2048);
		expect(Buffer.byteLength(source)).toBe(8192);
		const title = crypto.randomUUID();
		const exact = await book.create({ title, work: { source } });
		expect(exact.work).toEqual({ source });
		const results = [];
		for (const text of [
			`${source}a`,
			"a".repeat(8193),
			"x".repeat(4 * 1024 * 1024),
		])
			results.push(
				await outcome(book.create({ title, work: { source: text } })),
			);
		const list = await peer.book.list({ query: title });
		const events =
			await sql`SELECT task_id FROM ledger_events WHERE team_id=${team} AND change->>'title'=${title}`;
		expect({
			results,
			sizes: list.map((t) => Buffer.byteLength(t.work?.source ?? "")),
			events,
		}).toEqual({
			results: ["invalid", "invalid", "invalid"],
			sizes: [8192],
			events: [{ task_id: exact.id }],
		});
	});
});

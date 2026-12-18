import { afterAll, beforeAll, expect, test } from "bun:test";
import { taskLedger } from "../../builtin/task-ledger.ts";
import type { TurnRequest } from "../../domain/ports.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import { taskTurnGuard } from "../../domain/task-turn-guard.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	TaskLedgerError,
	type TaskLedgerView,
	type TaskSession,
	type TaskSummary,
} from "./ledger.ts";
import { ledgerService } from "./service.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;
const report = {
	result: "47 lines checked 🍀",
	evidence: "Table A, row %_'\\\n 3",
	unfinished: ["ask Ada", "verify page ２"],
};
const denied = { code: "denied" };

async function prepare(h: Host, current?: TaskSummary) {
	const task = await h.book.change(
		current ??
			(await h.book.create({ assignee: "scout", title: "secret title" })),
		{ kind: "newSession" },
	);
	const session = task.sessions.at(-1);
	if (!session) throw new Error("missing session");
	return { task, session, id: session.conversationId };
}

function worker(h: Host, session: TaskSession) {
	const { conversationId, taskId, agent: name } = session;
	const home = taskChannel(conversationId);
	return h.ledger.forTurn({
		speaker: h.speaker,
		channel: home,
		agent: { name, home, session: home, task: { conversationId, taskId } },
	});
}

/** Run a tool in the real guarded dispatch, and surface assertions even when the
 * runtime translates a rejected callback into an unsuccessful turn. */
async function during<T>(
	h: Host,
	id: string,
	call: (book: TaskLedgerView, request: TurnRequest) => Promise<T>,
) {
	let result: { value: T } | { error: unknown } | undefined;
	h.runtime.during = async (request) => {
		try {
			const { speaker, channel, agent } = request;
			result = {
				value: await call(
					h.ledger.forTurn({ speaker, channel, agent }),
					request,
				),
			};
		} catch (error) {
			result = { error };
		}
	};
	try {
		const reply = await (await h.open(id)).run("secret input");
		if (!result) throw new Error("missing dispatch");
		if ("error" in result) throw result.error;
		expect(reply.ok).toBe(true);
		return result.value;
	} finally {
		h.runtime.during = undefined;
	}
}

describeDb("a closing belongs to one admitted campaign", () => {
	let h: Host;
	beforeAll(async () => {
		h = await draftHost(crypto.randomUUID(), { campaigns: true });
	}, 20_000);
	afterAll(async () => {
		await h?.stop();
	});

	test("explicit submission saves one result, evidence and unfinished work, not a task revision", async () => {
		const { task, session, id } = await prepare(h);
		const saved = await during(h, id, async (book) =>
			book.closeCampaign?.(report),
		);
		expect(await h.book.campaign?.(id)).toMatchObject({
			...session,
			opening: { text: "secret input" },
		});
		expect(await h.book.closing?.(task.id, id)).toEqual({
			...report,
			taskId: task.id,
			conversationId: id,
			agent: session.agent,
			assignmentVersion: session.assignmentVersion,
			closedAt: expect.any(Date),
		});
		expect(saved).toEqual(await h.book.closing?.(task.id, id));
		expect(await h.book.get(task.id)).toEqual(task);
	});

	test("a closing after the queue check prevents recording ordinary speech or taking the lease", async () => {
		const { task, id } = await prepare(h);
		const open = h.server.team.taskConversation;
		if (!open) throw new Error("missing conversation");
		const handle = await open(h.speaker, h.book, id);
		await handle.run("begin");
		const history = await h.book.history(id);
		const before = h.runtime.turns.length;
		const admission = {
			taskId: task.id,
			conversationId: id,
			version: task.version,
			requestId: crypto.randomUUID(),
			resume: false,
			requireUnclosed: true as const,
			recheck: async () => {},
			veto: () => false,
		};
		// Commit the peer's closing between the pending check and the input transaction.
		const close = async () => {
			await h.sql`INSERT INTO ledger_campaign_closings (conversation_id, result, evidence, unfinished)
				VALUES (${id}, ${report.result}, ${report.evidence}, ${report.unfinished}::jsonb) ON CONFLICT DO NOTHING`;
		};
		const result = await h
			.submit(h.speaker, h.book, admission, () =>
				handle.run("stale", close, admission.veto, admission.requestId),
			)
			.catch((error: unknown) => error);
		expect(await h.book.closing?.(task.id, id)).toMatchObject(report);
		expect(h.runtime.turns).toHaveLength(before);
		expect(result).toMatchObject({ code: "conflict" });
		expect(await h.book.history(id)).toEqual(history);
	});

	test("a reply, interrupted turn and standalone lease cannot manufacture a closing", async () => {
		const { task, session, id } = await prepare(h);
		const handle = await h.open(id);
		await handle.run("reply normally");
		h.runtime.stopNext = true;
		expect(await handle.run("interrupt")).toMatchObject({ stopped: true });
		const lease = await h.book.startRun(id);
		try {
			await expect(
				worker(h, session).closeCampaign?.(report),
			).rejects.toMatchObject(denied);
			await expect(h.book.closeCampaign?.(report)).rejects.toMatchObject(
				denied,
			);
		} finally {
			await lease.finish(1, "idle");
		}
		expect(
			await h.book.listClosingsPage?.({ taskId: task.id, limit: 5 }),
		).toEqual({ closings: [], more: false });
	});

	test("concurrent submissions and an explanatory follow-up cannot replace the original", async () => {
		const { task, id } = await prepare(h);
		const original = await during(h, id, async (book) => {
			const changed = { ...report, unfinished: [] };
			const attempts = await Promise.allSettled(
				[report, changed, report, changed].map((item) =>
					book.closeCampaign?.(item),
				),
			);
			const winners = attempts.filter((item) => item.status === "fulfilled");
			expect(winners).toHaveLength(2);
			expect(winners[0]?.value).toEqual(winners[1]?.value);
			for (const attempt of attempts)
				if (attempt.status === "rejected")
					expect(attempt.reason).toMatchObject({ code: "conflict" });
			return winners[0]?.value;
		});
		if (!original) throw new Error("missing receipt");
		await (await h.open(id)).run("where did the figure come from?");
		await during(h, id, async (book) => {
			expect(await book.closeCampaign?.(original)).toEqual(original);
			for (const field of ["result", "evidence"])
				await expect(
					book.closeCampaign?.({ ...original, [field]: "replacement" }),
				).rejects.toMatchObject({ code: "conflict" });
		});
		expect(
			await h.book.listClosingsPage?.({ taskId: task.id, limit: 1 }),
		).toEqual({ closings: [original], more: false });
		expect(await h.book.get(task.id)).toEqual(task);
	});

	test("captured views and a sibling campaign scope are not proof of the current dispatch", async () => {
		const one = await prepare(h);
		const two = await prepare(h, one.task);
		const stale = await during(h, one.id, async (book) => book);
		await during(h, two.id, async (book) => {
			await expect(
				worker(h, one.session).closeCampaign?.(report),
			).rejects.toMatchObject(denied);
			const submitted = {
				...report,
				conversationId: one.id,
				agent: "guide",
				source: "secret",
			};
			const pending = book.closeCampaign?.(submitted);
			submitted.result = "mutated";
			const receipt = await pending;
			expect(receipt).toMatchObject({
				...report,
				conversationId: two.id,
				agent: "scout",
			});
			expect(JSON.stringify(receipt)).not.toContain("secret");
		});
		await during(h, one.id, async () => {
			await expect(stale.closeCampaign?.(report)).rejects.toMatchObject(denied);
			await expect(stale.closing?.(one.task.id, two.id)).rejects.toMatchObject(
				denied,
			);
		});
		expect(await h.book.closing?.(one.task.id, one.id)).toBeUndefined();
	});

	test("invalid or incomplete submissions never leave a partial closing", async () => {
		const { task, id } = await prepare(h);
		await during(h, id, async (book) => {
			for (const bad of ["", " \n", "x\0", "\ud800"])
				for (const input of [
					{ result: bad },
					{ evidence: bad },
					{ unfinished: [bad] },
				])
					await expect(
						book.closeCampaign?.({ ...report, ...input }),
					).rejects.toMatchObject({ code: "invalid" });
			expect(await book.closing?.(task.id, id)).toBeUndefined();
			const input = { ...report, unfinished: [...report.unfinished] };
			const pending = book.closeCampaign?.(input);
			input.unfinished[0] = "changed";
			expect(await pending).toMatchObject(report);
		});
	});

	test("a successor can search predecessor closings but not private history or other tasks, even through a source link", async () => {
		const first = await prepare(h);
		const taskId = first.task.id;
		const saved = await during(h, first.id, async (book) =>
			book.closeCampaign?.(report),
		);
		if (!saved) throw new Error("missing predecessor closing");
		const next = await prepare(
			h,
			await h.book.change(first.task, { kind: "assign", agent: "guide" }),
		);
		const source = await h.book.create({
			work: { source: first.id },
			description: "secret source",
			assignee: "guide",
		});
		const branch = await h.book.startDraft(source, {
			requestId: crypto.randomUUID(),
			recheck: async () => {},
			veto: () => false,
		});
		const other = branch.session.conversationId;
		await during(h, other, async (book) => {
			await expect(book.closing?.(taskId, first.id)).rejects.toMatchObject(
				denied,
			);
			await expect(
				book.listClosingsPage?.({ taskId, limit: 1 }),
			).rejects.toMatchObject(denied);
			expect(await book.closing?.(source.id, first.id)).toBeUndefined();
			await book.closeCampaign?.({ ...report, result: "secret other result" });
		});
		await during(h, next.id, async (book) => {
			expect(await book.closing?.(taskId, first.id)).toEqual(saved);
			expect(await book.closing?.(taskId, other)).toBeUndefined();
			for (const query of [
				"lINes",
				"%_'\\",
				"verify page ２",
				"secret",
				"scout",
				"_A%",
				"ask Ada\nverify",
			]) {
				const hit = ["lINes", "%_'\\", "verify page ２"].includes(query);
				expect(
					await book.listClosingsPage?.({ taskId, limit: 1, query }),
				).toEqual({ closings: hit ? [saved] : [], more: false });
			}
			await expect(book.campaign?.(first.id)).rejects.toMatchObject(denied);
			await expect(book.history(first.id)).rejects.toMatchObject(denied);
			await expect(book.historyFile(first.id, "file")).rejects.toMatchObject(
				denied,
			);
			await expect(
				book.listClosingsPage?.({ taskId: source.id, limit: 1 }),
			).rejects.toMatchObject(denied);
		});
		expect(await h.book.closing?.(taskId, other)).toBeUndefined();
		const archived = await h.book.change(next.task, { kind: "archive" });
		expect(archived.status).toBe("archived");
		expect(await h.book.closing?.(taskId, first.id)).toEqual(saved);
	});

	test("equal times, inserted campaigns and replayed cursors preserve the first search", async () => {
		const a = await prepare(h);
		const b = await prepare(h, a.task);
		const c = await prepare(h, b.task);
		const insert = (id: string) =>
			during(h, id, async (book) => book.closeCampaign?.(report));
		for (const link of [c, a, b]) await insert(link.id);
		// Fixture: all three receipts share the exact same instant, in a different
		// order from their campaign links. Only insertion order may break the tie.
		await h.sql`UPDATE ledger_campaign_closings SET closed_at = '2026-01-01' WHERE conversation_id IN (${a.id},${b.id},${c.id})`;
		const filter = { taskId: a.task.id, limit: 1, query: "%_" };
		const page = await h.book.listClosingsPage?.(filter);
		if (!page?.more) throw new Error("missing cursor");
		expect(page.closings.map((r) => r.conversationId)).toEqual([b.id]);
		const d = await prepare(h, c.task);
		await insert(d.id);
		const more = { ...filter, cursor: page.cursor };
		for (const invalid of [
			{ cursor: "expired" },
			{ query: "row" },
			{ taskId: crypto.randomUUID() },
			{ limit: 0 },
			{ limit: 101 },
			{ limit: 1.5 },
		])
			await expect(
				h.book.listClosingsPage?.({ ...more, ...invalid }),
			).rejects.toMatchObject({ code: "invalid" });
		for (let i = 0; i < 2; i++) {
			const rest = await h.book.listClosingsPage?.({ ...more, limit: 2 });
			expect(rest?.closings.map((r) => r.conversationId)).toEqual([a.id, c.id]);
			expect(rest?.more).toBe(false);
		}
		expect(
			(await h.book.listClosingsPage?.(filter))?.closings[0]?.conversationId,
		).toBe(d.id);
		const workerCursor = await during(h, d.id, async (book) => {
			const first = await book.listClosingsPage?.(filter);
			await expect(book.listClosingsPage?.(more)).rejects.toMatchObject({
				code: "invalid",
			});
			return first?.cursor;
		});
		if (!workerCursor) throw new Error("missing worker cursor");
		await during(h, d.id, async (book) => {
			const second = await book.listClosingsPage?.({
				...filter,
				cursor: workerCursor,
			});
			expect(second?.closings[0]?.conversationId).toBe(b.id);
		});
		await during(h, c.id, async (book) => {
			// Bun's .rejects blocks the synchronous dispatch stack until the promise
			// settles. A follow-up first has to release its dispatch transaction.
			const [attempt] = await Promise.allSettled([
				book.listClosingsPage?.({ ...filter, cursor: workerCursor }),
			]);
			expect(attempt).toMatchObject({
				status: "rejected",
				reason: { code: "invalid" },
			});
		});
	});

	for (const reason of ["stop", "takeover", "reassign twice"] as const) {
		test(`${reason} revokes reads and submission before the previous turn exits`, async () => {
			const a = await prepare(h);
			const b = await prepare(h, a.task);
			const c = await prepare(h, b.task);
			for (const { id } of [a, b])
				await during(h, id, async (book) => book.closeCampaign?.(report));
			const handle = await h.open(c.id);
			const key = crypto.randomUUID();
			const stop = h.runtime.stop;
			const filter = { taskId: c.task.id, limit: 1 };
			let outcomes: PromiseSettledResult<unknown>[] = [];
			let revoked = false;
			h.runtime.during = async ({ speaker, channel, agent }) => {
				const book = h.ledger.forTurn({ speaker, channel, agent });
				const page = await book.listClosingsPage?.(filter);
				if (!page?.more) throw new Error("no history");
				if (reason === "stop") {
					h.runtime.stop = () => true;
					revoked = (await handle.stopRequest?.(key)) === true;
				} else if (reason === "takeover") {
					revoked = await (await h.book.startRun(c.id)).finish(1, "idle");
				} else {
					const away = await h.book.change(c.task, {
						kind: "assign",
						agent: "guide",
					});
					const back = await h.book.change(away, {
						kind: "assign",
						agent: "scout",
					});
					revoked = back.assignee === c.session.agent;
				}
				outcomes = await Promise.allSettled([
					book.closing?.(filter.taskId, a.id),
					book.listClosingsPage?.({ ...filter, cursor: page.cursor }),
					book.closeCampaign?.(report),
				]);
			};
			try {
				const turn = handle.run("check", undefined, undefined, key);
				if (reason === "stop")
					await expect(turn).resolves.toMatchObject({ stopped: true });
				else await expect(turn).rejects.toThrow();
			} finally {
				h.runtime.during = undefined;
				h.runtime.stop = stop;
			}
			expect(revoked).toBe(true);
			expect(outcomes).toHaveLength(3);
			for (const outcome of outcomes)
				expect(outcome).toMatchObject({ status: "rejected", reason: denied });
			expect(await h.book.closing?.(filter.taskId, c.id)).toBeUndefined();
		});
	}

	test("a revoked linked login cannot serve a manager page, worker read or closing", async () => {
		const first = await prepare(h);
		const next = await prepare(h, first.task);
		const taskId = first.task.id;
		await during(h, first.id, async (book) => book.closeCampaign?.(report));
		const identity = { provider: "closing-test", subject: crypto.randomUUID() };
		await h.sql`INSERT INTO principal_identities (provider, subject, principal_id, source)
			VALUES (${identity.provider},${identity.subject},${h.speaker.principalId},'config')`;
		const manager = h.ledger.forOwner({ ...h.speaker, identity });
		const open = h.server.team.taskConversation;
		if (!open) throw new Error("missing conversations");
		const linked = { ...h, open: (id: string) => open(h.speaker, manager, id) };
		await during(linked, next.id, async (book) => {
			expect(await book.closing?.(taskId, first.id)).toMatchObject(report);
			await h.sql`DELETE FROM principal_identities WHERE provider=${identity.provider} AND subject=${identity.subject}`;
			for (const view of [book, manager]) {
				await expect(view.closing?.(taskId, first.id)).rejects.toMatchObject(
					denied,
				);
				await expect(
					view.listClosingsPage?.({ taskId, limit: 1 }),
				).rejects.toMatchObject(denied);
			}
			await expect(book.closeCampaign?.(report)).rejects.toMatchObject(denied);
			// The enclosing turn still needs its login to commit the reply.
			await h.sql`INSERT INTO principal_identities (provider, subject, principal_id, source)
				VALUES (${identity.provider},${identity.subject},${h.speaker.principalId},'config')`;
		});
		expect(await h.book.closing?.(taskId, next.id)).toBeUndefined();
	});

	test("an older dispatcher that knows the opening but not the turn lifetime cannot submit", async () => {
		const { id, task } = await prepare(h);
		const manager = h.ledger.forOwner(h.speaker);
		const guard = taskTurnGuard(manager);
		const open = h.server.team.taskConversation;
		if (!guard || !open) throw new Error("missing dispatch guard");
		const reserve = guard.reserve;
		guard.reserve = async (...args) => {
			const next = await reserve(...args);
			return {
				...next,
				decide: (lease, effect, stopper, dispatch) =>
					next.decide(
						lease,
						effect,
						stopper,
						dispatch && {
							turnId: dispatch.turnId,
							cancelled: dispatch.cancelled,
						},
					),
			};
		};
		await during(
			{ ...h, open: (id: string) => open(h.speaker, manager, id) },
			id,
			async (book) => {
				await expect(book.closeCampaign?.(report)).rejects.toMatchObject(
					denied,
				);
			},
		);
		expect(await h.book.campaign?.(id)).toBeDefined();
		expect(await h.book.closing?.(task.id, id)).toBeUndefined();
	});

	test("a transactional veto leaves no closing or side effect and cannot undo an accepted retry", async () => {
		const { task, id } = await prepare(h);
		let veto = true;
		let checks = 0;
		const { ledger } = ledgerService(h.sql, {
			identity: h.identity,
			server: h.server,
			campaigns: true,
			async checkClosing(tx, campaign) {
				checks++;
				expect(campaign).toMatchObject({ taskId: task.id, conversationId: id });
				if (!veto) return;
				await tx`UPDATE ledger_tasks SET title='must roll back' WHERE id=${task.id}`;
				throw new TaskLedgerError("transition");
			},
		});
		const open = h.server.team.taskConversation;
		if (!open) throw new Error("missing conversations");
		const custom = {
			...h,
			ledger,
			open: (id: string) => open(h.speaker, ledger.forOwner(h.speaker), id),
		};
		await during(custom, id, async (book) => {
			await expect(book.closeCampaign?.(report)).rejects.toMatchObject({
				code: "transition",
			});
			expect(await h.book.closing?.(task.id, id)).toBeUndefined();
			expect(await h.book.get(task.id)).toEqual(task);
			veto = false;
			const receipt = await book.closeCampaign?.(report);
			veto = true;
			expect(await book.closeCampaign?.(report)).toEqual(receipt);
		});
		expect(checks).toBe(2);
	});
});

describeDb("closing storage across boots", () => {
	test("legacy links stay unadmitted, disabled hosts preserve saved results, team moves retain ownership and expire cursors", async () => {
		const from = crypto.randomUUID();
		const to = crypto.randomUUID();
		const first = await draftHost(from);
		let legacy: Awaited<ReturnType<typeof prepare>>;
		try {
			legacy = await prepare(first);
			expect(first.book.closeCampaign).toBeUndefined();
			await (await first.open(legacy.id)).run("legacy");
		} finally {
			await first.stop();
		}
		const active = await draftHost(from, { campaigns: true });
		const taskId = legacy.task.id;
		let cursor: string | undefined;
		let receipt:
			| Awaited<ReturnType<NonNullable<TaskLedgerView["closeCampaign"]>>>
			| undefined;
		try {
			const a = await prepare(active, legacy.task);
			const b = await prepare(active, a.task);
			receipt = await during(active, a.id, async (book) =>
				book.closeCampaign?.(report),
			);
			await during(active, b.id, async (book) => book.closeCampaign?.(report));
			await during(active, legacy.id, async (book) => {
				await expect(book.closeCampaign?.(report)).rejects.toMatchObject(
					denied,
				);
				await expect(book.closing?.(taskId, a.id)).rejects.toMatchObject(
					denied,
				);
			});
			const migration = taskLedger().migrations?.find(
				(m) => m.name === "campaign-closings",
			);
			if (!migration) throw new Error("missing migration");
			await migration.up(active.sql);
			await migration.up(active.sql);
			cursor = (await active.book.listClosingsPage?.({ taskId, limit: 1 }))
				?.cursor;
		} finally {
			await active.stop();
		}
		if (!receipt || !cursor) throw new Error("missing saved results");
		const id = receipt.conversationId;
		for (const campaigns of [false, true]) {
			const next = await draftHost(to, {
				campaigns,
				principal: from,
				formerIds: [from],
			});
			try {
				expect(await next.book.closing?.(taskId, id)).toEqual(receipt);
				expect(await next.book.closing?.(taskId, legacy.id)).toBeUndefined();
				await expect(
					next.book.listClosingsPage?.({ taskId, limit: 1, cursor }),
				).rejects.toMatchObject({ code: "invalid" });
				if (campaigns)
					expect(
						await during(next, id, async (book) =>
							book.closeCampaign?.(report),
						),
					).toEqual(receipt);
				else expect(next.book.closeCampaign).toBeUndefined();
				expect(
					(await next.book.listClosingsPage?.({ taskId, limit: 5 }))?.closings,
				).toHaveLength(2);
			} finally {
				await next.stop();
			}
		}
	}, 30_000);
});

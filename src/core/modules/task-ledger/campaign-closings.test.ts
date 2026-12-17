import { afterAll, beforeAll, expect, test } from "bun:test";
import { taskLedger } from "../../builtin/task-ledger.ts";
import type { TurnRequest } from "../../domain/ports.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import type { TaskLedgerView, TaskSession, TaskSummary } from "./ledger.ts";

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
});

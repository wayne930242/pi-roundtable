import { afterEach, beforeEach, expect, test } from "bun:test";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { ledgerService } from "./service.ts";

const day = 86_400_000;
const old = new Date(Date.now() - 32 * day);
type Host = Awaited<ReturnType<typeof draftHost>>;

async function outing(h: Host) {
	const task = await h.book.change(await h.book.create({ assignee: "scout" }), {
		kind: "newSession",
	});
	const conversationId = task.sessions[0]?.conversationId;
	if (!conversationId) throw new Error("no conversation");
	return { task, conversationId };
}

/** Hold all clocks except the activity being exercised outside the inactivity window. */
async function age(h: Host, taskId: string, conversationId?: string) {
	await h.sql`UPDATE ledger_tasks SET updated_at=${old} WHERE id=${taskId}`;
	if (!conversationId) return;
	await h.sql`UPDATE ledger_messages SET at=${old} WHERE conversation_id=${conversationId}`;
	await h.sql`UPDATE ledger_status_cards SET updated_at=${old} WHERE conversation_id=${conversationId}`;
	await h.sql`UPDATE ledger_todos SET activity_at=${old} WHERE conversation_id=${conversationId}`;
}

// Sweep through another instance, as on startup. No in-memory request or turn
// handles from the writer are available to the archive check.
async function sweep(h: Host, days = 0) {
	await ledgerService(h.sql, { server: h.server, identity: h.identity }).sweep(
		{ all: async () => [] },
		h.queue,
		new Date(Date.now() + days * day),
	);
}

function initiate(h: Host, taskId: string) {
	return h.book.requestStanding?.({ taskId, requestId: crypto.randomUUID() });
}

describeDb("archive activity outside task revisions", () => {
	let h: Host;
	beforeEach(async () => {
		h = await draftHost(crypto.randomUUID(), { campaigns: true });
	}, 20_000);
	afterEach(async () => {
		await h?.stop();
	});

	for (const origin of ["owner", "campaign"] as const) {
		test(`${origin} pending requests and recent decisions protect just their task`, async () => {
			const unrelated = await h.book.create();
			await age(h, unrelated.id);
			const { task, conversationId } =
				origin === "owner"
					? { task: await h.book.create(), conversationId: undefined }
					: await outing(h);
			if (conversationId) {
				h.runtime.during = async ({ channel, speaker, agent }) => {
					const view = h.ledger.forTurn({ channel, speaker, agent });
					await view.createTodo?.({
						conversationId,
						title: "outstanding",
						assignee: "scout",
					});
					await view.proposeStanding?.({
						reason: "more issues expected",
						suggestedSchedule: "Monday",
						futureWork: "review each issue",
					});
				};
				expect(await (await h.open(conversationId)).run("work")).toMatchObject({
					ok: true,
				});
				h.runtime.during = undefined;
			}
			await age(h, task.id, conversationId);
			if (!conversationId) await initiate(h, task.id);
			const [pending] =
				(await h.book.listStandingRequestsPage?.({ taskId: task.id, limit: 1 }))
					?.requests ?? [];
			if (!pending) throw new Error("missing request");
			expect(pending.conversationId).toBe(conversationId ?? null);
			await h.sql`UPDATE ledger_standing_requests SET created_at=${old} WHERE id=${pending.id}`;
			const unchanged = await h.book.get(task.id);
			await sweep(h);
			expect((await h.book.get(unrelated.id))?.status).toBe("archived");
			expect(await h.book.get(task.id)).toEqual(unchanged);
			const dismissed = await h.book.dismissStanding?.(
				pending,
				conversationId ? "refuse" : "cancel",
			);
			expect(dismissed?.decidedAt).toBeInstanceOf(Date);
			await sweep(h, 29);
			if (!unchanged) throw new Error("missing task");
			const { standingPending, check, ...original } = unchanged;
			expect(standingPending).toBe(true);
			expect(check?.request).toBe(pending.id);
			expect(await h.book.get(task.id)).toEqual(original);
			await sweep(h, 31);
			expect((await h.book.get(task.id))?.status).toBe("archived");
		});
	}

	test("an owner request committed after candidate selection wins before the sweep locks the task", async () => {
		const task = await h.book.create();
		await age(h, task.id);
		let committed = false;
		const reader = ledgerService(h.sql, {
			server: h.server,
			identity: {
				...h.identity,
				async tierOf(id) {
					if (!committed) committed = !!(await initiate(h, task.id));
					return h.identity.tierOf(id);
				},
			},
		});
		await reader.sweep({ all: async () => [] }, h.queue);
		expect(committed).toBe(true);
		expect(await h.book.get(task.id)).toMatchObject({
			status: "open",
			version: task.version,
		});
	});

	test("a recent decision does not extend the completion clock, and pending does not override manual archive", async () => {
		const task = await h.book.create();
		const request = await initiate(h, task.id);
		if (!request) throw new Error("no request");
		const archived = await h.book.change(task, { kind: "archive" });
		await expect(
			h.book.dismissStanding?.(request, "cancel"),
		).rejects.toMatchObject({ code: "denied" });
		const reopened = await h.book.change(archived, { kind: "reopen" });
		await h.book.dismissStanding?.(request, "cancel");
		await h.book.change(reopened, { kind: "complete" });
		await sweep(h, 8);
		expect((await h.book.get(task.id))?.status).toBe("archived");
	});

	for (const activity of ["todo", "dispatch"] as const) {
		test(`${activity} still protects idle work without a standing request`, async () => {
			const { task, conversationId } = await outing(h);
			await (await h.open(conversationId)).run("work");
			await age(h, task.id, conversationId);
			const item = await h.book.createTodo?.({
				conversationId,
				title: "follow up",
				assignee: "scout",
			});
			if (!item) throw new Error("no item");
			if (activity === "dispatch") {
				await age(h, task.id, conversationId);
				h.runtime.during = async () => sweep(h);
				expect(await h.book.startTodo?.(item, crypto.randomUUID())).toBe(
					"answered",
				);
			} else await sweep(h);
			expect((await h.book.get(task.id))?.status).toBe("open");
			await sweep(h, 31);
			expect((await h.book.get(task.id))?.status).toBe("archived");
		});
	}
});

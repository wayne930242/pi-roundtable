import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { agentRoomKey } from "../../agents/team-keys.ts";
import type { TurnRequest } from "../../domain/ports.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	disposeRunnerHosts,
	offered,
	runnerHost,
} from "../../testing/fixtures/runner-host.ts";
import type { TaskLedgerView } from "./ledger.ts";
import { ledgerService } from "./service.ts";

const denied = { code: "denied" };
const conflict = { code: "conflict" };
type Host = Awaited<ReturnType<typeof draftHost>>;
async function seed(h: Host) {
	const task = await h.book.change(
		await h.book.create({
			title: "PRIVATE TASK",
			description: "PRIVATE BRIEF",
			assignee: "scout",
		}),
		{ kind: "newSession" },
	);
	const conversationId = task.sessions[0]?.conversationId;
	if (!conversationId) throw new Error("no session");
	await (await h.open(conversationId)).run("PRIVATE MAIN");
	const make = (title: string) =>
		h.book.createTodo?.({ conversationId, title, assignee: "scout" });
	const sibling = await make("PRIVATE SIBLING");
	const first = await make("Find source A");
	if (!first || !sibling) throw new Error("missing items");
	const started = await h.book.commentTodo?.(first, "prior note");
	const before = h.runtime.turns.length;
	const item = await h.book.assignTodo?.(first, "guide");
	if (!item) throw new Error("no assignment");
	expect(h.runtime.turns).toHaveLength(before);
	expect(item.threadId).toBe(started?.threadId ?? null);
	return { task, conversationId, item, sibling, first };
}

function coordinator(h: Host) {
	const home = agentRoomKey("app", "guide");
	return h.ledger.forTurn({
		speaker: h.speaker,
		channel: home,
		agent: { name: "guide", home, session: home },
	});
}

describeDb("start from one assigned todo", () => {
	let h: Host;
	beforeAll(async () => {
		h = await draftHost(crypto.randomUUID(), { campaigns: true });
	}, 20_000);
	afterAll(async () => {
		await h?.stop();
	});
	async function dispatch(
		manager: TaskLedgerView,
		item: { id: string; version: number },
		run: (
			book: TaskLedgerView,
			request: TurnRequest,
			key: string,
		) => Promise<void>,
		expected: "answered" | "stopped" = "answered",
	) {
		const key = crypto.randomUUID();
		let error: unknown;
		let calls = 0;
		h.runtime.during = async (request) => {
			calls++;
			try {
				const { speaker, channel, agent } = request;
				await run(h.ledger.forTurn({ speaker, channel, agent }), request, key);
			} catch (e) {
				error = e;
			}
		};
		try {
			const result = await manager.startTodo?.(item, key);
			if (error) throw error;
			expect(result).toBe(expected);
			expect(calls).toBe(1);
		} finally {
			h.runtime.during = undefined;
		}
		return key;
	}

	test("a knight without a campaign gets the one existing discussion, not a room, task, file, sibling or manager powers", async () => {
		const { task, conversationId, item, sibling } = await seed(h);
		const history = await h.book.history(conversationId);
		const cards = await h.book.statusCards();
		const before = h.runtime.turns.length;
		let stale: TaskLedgerView | undefined;
		let captured: TurnRequest | undefined;
		await dispatch(h.book, item, async (book, request) => {
			stale = book;
			captured = request;
			expect(request.agent?.name).toBe("guide");
			expect(request.agent?.task).toBeUndefined();
			expect(request.channel).not.toBe(`agenttask:${conversationId}`);
			expect(request.agent?.session).toBe(request.channel);
			expect(request.provenance).toBe("handoff");
			expect(request.text).toContain(item.title);
			expect(JSON.stringify(request)).not.toContain("PRIVATE");
			expect(await book.todo?.(item.id)).toEqual(item);
			const thread = await book.todoDiscussionPage?.({ id: item.id, limit: 5 });
			expect(thread?.comments.map((c) => c.text)).toEqual(["prior note"]);
			if (!item.threadId) throw new Error("missing original thread");
			expect((await book.commentTodo?.(item, "continued"))?.threadId).toBe(
				item.threadId,
			);
			const attempts = await Promise.allSettled([
				book.todo?.(sibling.id),
				book.todoDiscussionPage?.({ id: sibling.id, limit: 1 }),
				book.listTodosPage?.({ conversationId, limit: 5 }),
				book.createTodo?.({ conversationId, title: "new", assignee: "guide" }),
				book.assignTodo?.(item, "scout"),
				book.startTodo?.(item, crypto.randomUUID()),
				book.get(task.id),
				book.list(),
				book.campaign?.(conversationId),
				book.history(conversationId),
				book.historyFile(conversationId, "file"),
				book.closing?.(task.id, conversationId),
				book.statusCards(),
				book.resolveSession(conversationId),
			]);
			for (const attempt of attempts)
				expect(attempt).toMatchObject({ status: "rejected", reason: denied });
			const saved = await book.completeTodo?.(item, "confirmed");
			expect(saved?.result).toBe("confirmed");
			expect(await book.completeTodo?.(item, "confirmed")).toEqual(saved);
		});
		expect(h.runtime.turns).toHaveLength(before + 1);
		if (!captured || !stale) throw new Error("missing turn");
		await expect(stale.todo?.(item.id)).rejects.toMatchObject(denied);
		const { speaker, channel, agent } = captured;
		await expect(
			h.ledger.forTurn({ speaker, channel, agent }).todo?.(item.id),
		).rejects.toMatchObject(denied);
		expect(h.runtime.deleted).toContain(captured.channel);
		expect(await h.book.history(conversationId)).toEqual(history);
		expect(await h.book.statusCards()).toEqual(cards);
		expect(await h.book.get(task.id)).toEqual(task);
		expect(
			(
				await h.book.todoDiscussionPage?.({ id: item.id, limit: 5 })
			)?.comments.map((c) => c.text),
		).toEqual(["continued", "prior note"]);
		expect((await h.book.todo?.(item.id))?.result).toBe("confirmed");
	});

	test("a coordinator can start, but replay, stale revision and A-B-A cannot restore a dispatch", async () => {
		const { item, first } = await seed(h);
		const manager = coordinator(h);
		const before = h.runtime.turns.length;
		await expect(
			manager.startTodo?.(first, crypto.randomUUID()),
		).rejects.toMatchObject(conflict);
		const key = await dispatch(manager, item, async (book) => {
			const away = await h.book.assignTodo?.(item, "scout");
			if (!away) throw new Error("no reassignment");
			const back = await h.book.assignTodo?.(away, "guide");
			if (!back) throw new Error("no return");
			await expect(book.todo?.(item.id)).rejects.toMatchObject(denied);
			await expect(book.commentTodo?.(back, "late")).rejects.toMatchObject(
				denied,
			);
			await expect(book.completeTodo?.(back, "late")).rejects.toMatchObject(
				denied,
			);
		});
		const current = await h.book.todo?.(item.id);
		if (!current) throw new Error("missing item");
		await expect(manager.startTodo?.(current, key)).rejects.toMatchObject(
			conflict,
		);
		expect(h.runtime.turns).toHaveLength(before + 1);
		await dispatch(manager, current, async (book) => {
			expect(await book.todo?.(current.id)).toEqual(current);
			await expect(book.completeTodo?.(item, "old")).rejects.toMatchObject(
				conflict,
			);
		});
	});

	test("a linked login and the exact recipient definition are checked again on every operation and start", async () => {
		const { item } = await seed(h);
		const identity = {
			provider: "todo-recipient",
			subject: crypto.randomUUID(),
		};
		const link = () =>
			h.sql`INSERT INTO principal_identities(provider,subject,principal_id,source) VALUES (${identity.provider},${identity.subject},${h.speaker.principalId},'config')`;
		await link();
		const manager = h.ledger.forOwner({ ...h.speaker, identity });
		const team = h.server.team.teamId ?? h.server.team.guildId;
		await dispatch(manager, item, async (book) => {
			expect(await book.todo?.(item.id)).toEqual(item);
			await h.sql`DELETE FROM principal_identities WHERE provider=${identity.provider} AND subject=${identity.subject}`;
			try {
				await expect(book.todo?.(item.id)).rejects.toMatchObject(denied);
				await expect(book.completeTodo?.(item, "late")).rejects.toMatchObject(
					denied,
				);
			} finally {
				await link();
			}
			await h.sql`UPDATE agents SET created_at=created_at+interval '1 microsecond' WHERE guild_id=${team} AND name=${item.assignee}`;
			await expect(book.todo?.(item.id)).rejects.toMatchObject(denied);
			await expect(book.commentTodo?.(item, "late")).rejects.toMatchObject(
				denied,
			);
		});
		try {
			await expect(
				manager.startTodo?.(item, crypto.randomUUID()),
			).rejects.toMatchObject(denied);
		} finally {
			await h.sql`UPDATE agents SET created_at=created_at-interval '1 microsecond' WHERE guild_id=${team} AND name=${item.assignee}`;
		}
		expect(await manager.todo?.(item.id)).toEqual(item);
	});

	test("a real runtime starts fresh without implicit tools, personal memory or unrelated inputs", async () => {
		const { item } = await seed(h);
		const requests: TranscriptContext[] = [];
		const policies: string[] = [];
		try {
			const runtime = await runnerHost({
				agentTools: "full",
				sessionTools: [
					{
						name: "record-policy",
						phase: "tools",
						snapshot: () => ({
							revision: 0,
							factory(session) {
								policies.push(session.memory);
								return null;
							},
						}),
					},
				],
				steps: [
					(context: TranscriptContext) => {
						requests.push(context);
						return fauxAssistantMessage("reply only");
					},
				],
			});
			const { ledger } = ledgerService(h.sql, {
				identity: h.identity,
				server: { ...h.server, runtime },
				campaigns: true,
			});
			expect(
				await ledger.forOwner(h.speaker).startTodo?.(item, crypto.randomUUID()),
			).toBe("answered");
			expect(policies).toEqual(["none"]);
			const [input] = requests;
			if (!input) throw new Error("no model input");
			expect(offered(input)).toEqual([]);
			expect(JSON.stringify(input)).toContain(item.title);
			expect(JSON.stringify(input)).not.toContain("PRIVATE");
			expect(await h.book.todo?.(item.id)).toEqual(item);
		} finally {
			disposeRunnerHosts();
		}
	}, 20_000);

	test("only an exact stop revokes the run; stopped work stays open", async () => {
		const { item } = await seed(h);
		await dispatch(
			h.book,
			item,
			async (book, request, key) => {
				expect(await h.book.stopTodo?.(item.id, crypto.randomUUID())).toBe(
					false,
				);
				expect(await book.todo?.(item.id)).toEqual(item);
				expect(await h.book.stopTodo?.(item.id, key)).toBe(false);
				expect(await book.todo?.(item.id)).toEqual(item);
				expect(h.runtime.stops).toContain(request.channel);
				const stop = h.runtime.stop;
				h.runtime.stop = (channel) => channel === request.channel;
				try {
					expect(await h.book.stopTodo?.(item.id, key)).toBe(true);
				} finally {
					h.runtime.stop = stop;
				}
				await expect(book.todo?.(item.id)).rejects.toMatchObject(denied);
				await expect(book.completeTodo?.(item, "late")).rejects.toMatchObject(
					denied,
				);
			},
			"stopped",
		);
		expect(await h.book.todo?.(item.id)).toEqual(item);
	});
});

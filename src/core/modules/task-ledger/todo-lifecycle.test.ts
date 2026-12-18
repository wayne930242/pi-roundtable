import { afterAll, beforeAll, expect, test } from "bun:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { toolTurn } from "../../plugin-api/tool-turn.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	disposeRunnerHosts,
	runnerHost,
} from "../../testing/fixtures/runner-host.ts";
import type { TaskLedgerView } from "./ledger.ts";
import { ledgerService } from "./service.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;
const denied = { code: "denied" };
async function seed(h: Host) {
	const task = await h.book.change(await h.book.create({ assignee: "guide" }), {
		kind: "newSession",
	});
	const conversationId = task.sessions[0]?.conversationId;
	if (!conversationId) throw new Error("missing campaign");
	await (await h.open(conversationId)).run("start");
	const item = await h.book.createTodo?.({
		conversationId,
		title: "item only",
		assignee: "scout",
	});
	if (!item) throw new Error("missing todo");
	return { task, item, conversationId };
}

describeDb("todo dispatch lifetime", () => {
	let h: Host;
	beforeAll(async () => {
		h = await draftHost(crypto.randomUUID(), { campaigns: true });
	}, 20_000);
	afterAll(async () => {
		await h?.stop();
	});

	for (const reason of ["archive", "complete", "retire"] as const) {
		for (const timing of ["pending", "running"] as const) {
			test(`${timing} dispatch stays revoked after ${reason} and restore`, async () => {
				const { item, task } = await seed(h);
				const revoke = async () => {
					if (reason === "retire") {
						await h.server.team.archive(undefined, "scout");
						await h.server.team.restore("scout");
					} else {
						const closed = await h.book.change(task, { kind: reason });
						await h.book.change(closed, { kind: "reopen" });
					}
				};
				if (timing === "pending") {
					const { ledger } = ledgerService(h.sql, {
						server: h.server,
						campaigns: true,
						identity: {
							...h.identity,
							tierOf: h.identity.tierOf.bind(h.identity),
							async speakerFor(owner) {
								await revoke();
								return h.identity.speakerFor(owner);
							},
						},
					});
					const before = h.runtime.turns.length;
					await expect(
						ledger.forOwner(h.speaker).startTodo?.(item, crypto.randomUUID()),
					).rejects.toMatchObject(denied);
					expect(h.runtime.turns).toHaveLength(before);
				} else {
					let outcomes: PromiseSettledResult<unknown>[] = [];
					h.runtime.during = async ({ agent, speaker, channel }) => {
						const view = h.ledger.forTurn({ agent, speaker, channel });
						await view.todo?.(item.id);
						await revoke();
						outcomes = await Promise.allSettled([
							view.todo?.(item.id),
							view.todoDiscussionPage?.({ id: item.id, limit: 1 }),
							view.commentTodo?.(item, "stale"),
							view.reportTodo?.(item, { status: "pending" }),
							view.completeTodo?.(item, "old turn"),
						]);
					};
					try {
						await h.book.startTodo?.(item, crypto.randomUUID());
					} finally {
						h.runtime.during = undefined;
					}
					expect(outcomes).toHaveLength(5);
					for (const result of outcomes)
						expect(result).toMatchObject({
							status: "rejected",
							reason: denied,
						});
				}
				expect(await h.book.todo?.(item.id)).toEqual(item);
				expect(await h.book.startTodo?.(item, crypto.randomUUID())).toBe(
					"answered",
				);
			}, 20_000);
		}
	}

	test("an older or copied runtime cannot receive the item through generic runTurn", async () => {
		const { item } = await seed(h);
		const runtime = Object.create(h.runtime) as Host["runtime"];
		const { ledger } = ledgerService(h.sql, {
			server: { ...h.server, runtime },
			identity: h.identity,
			campaigns: true,
		});
		const before = h.runtime.turns.length;
		await expect(
			ledger.forOwner(h.speaker).startTodo?.(item, crypto.randomUUID()),
		).rejects.toMatchObject(denied);
		expect(h.runtime.turns).toHaveLength(before);
	});

	test("stop during Pi session preparation reports refusal if the runtime cannot yet abort", async () => {
		const { item } = await seed(h);
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		let prompts = 0;
		try {
			const runtime = await runnerHost({
				agentTools: "full",
				confirmations: {
					load: async () => {
						entered.resolve();
						await resume.promise;
						return undefined;
					},
					save: async () => {},
				},
				steps: [
					() => {
						prompts++;
						return fauxAssistantMessage("answer");
					},
				],
			});
			const { ledger } = ledgerService(h.sql, {
				server: { ...h.server, runtime },
				identity: h.identity,
				campaigns: true,
			});
			const manager = ledger.forOwner(h.speaker);
			const key = crypto.randomUUID();
			const running = manager.startTodo?.(item, key);
			await entered.promise;
			const accepted = await manager.stopTodo?.(item.id, key);
			resume.resolve();
			const result = await running;
			expect({ accepted, result, prompts }).toEqual({
				accepted: false,
				result: "answered",
				prompts: 1,
			});
		} finally {
			resume.resolve();
			disposeRunnerHosts();
		}
	}, 20_000);

	test("coordinator abort during Pi preparation prevents even the first item prompt", async () => {
		const { task, conversationId, item } = await seed(h);
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const deleted = Promise.withResolvers<void>();
		let prompts = 0;
		try {
			const runtime = await runnerHost({
				agentTools: "full",
				confirmations: {
					load: async () => {
						entered.resolve();
						await resume.promise;
						return undefined;
					},
					save: async () => {},
				},
				steps: [
					() => {
						prompts++;
						return fauxAssistantMessage("answer");
					},
				],
			});
			const remove = runtime.deleteConversation.bind(runtime);
			runtime.deleteConversation = async (channel) => {
				await remove(channel);
				deleted.resolve();
			};
			const { coordinatorTodo } = ledgerService(h.sql, {
				server: { ...h.server, runtime },
				identity: h.identity,
				campaigns: true,
			});
			if (!coordinatorTodo) throw new Error("missing coordinator tool");
			const home = agentRoomKey("app", "guide");
			const context = h.host.sessionContext({
				name: "guide",
				home,
				session: home,
			});
			context.speaker = () => h.speaker;
			context.byMessage = () => true;
			const stop = new AbortController();
			const running = coordinatorTodo
				.invoke(
					toolTurn(context, stop.signal),
					{
						action: "start",
						taskId: task.id,
						conversationId,
						id: item.id,
						version: item.version,
						requestId: crypto.randomUUID(),
					},
					() => !stop.signal.aborted,
				)
				.catch((error) => error);
			await entered.promise;
			stop.abort();
			resume.resolve();
			expect(await running).toMatchObject(denied);
			await deleted.promise;
			expect(prompts).toBe(0);
		} finally {
			resume.resolve();
			disposeRunnerHosts();
		}
	}, 20_000);

	test("pending stop needs no runtime abort and never invokes the agent", async () => {
		const { item } = await seed(h);
		const key = crypto.randomUUID();
		let manager: TaskLedgerView;
		let stopped = false;
		const { ledger } = ledgerService(h.sql, {
			server: h.server,
			campaigns: true,
			identity: {
				...h.identity,
				tierOf: h.identity.tierOf.bind(h.identity),
				async speakerFor(owner) {
					stopped = (await manager.stopTodo?.(item.id, key)) === true;
					return h.identity.speakerFor(owner);
				},
			},
		});
		manager = ledger.forOwner(h.speaker);
		const before = h.runtime.turns.length;
		expect(await manager.startTodo?.(item, key)).toBe("stopped");
		expect(stopped).toBe(true);
		expect(h.runtime.turns).toHaveLength(before);
	});

	test("a sweep sees running work across ledger instances and the latest committed activity, but not forever", async () => {
		const { task, conversationId, item } = await seed(h);
		const { sweep } = ledgerService(h.sql, {
			server: h.server,
			identity: h.identity,
			campaigns: true,
		});
		const old = new Date(Date.now() - 32 * 86_400_000);
		await h.sql`UPDATE ledger_tasks SET updated_at=${old} WHERE id=${task.id}`;
		await h.sql`UPDATE ledger_status_cards SET updated_at=${old} WHERE conversation_id=${conversationId}`;
		await h.sql`UPDATE ledger_messages SET at=${old} WHERE conversation_id=${conversationId}`;
		const status = async (days = 0) => {
			await sweep(
				{ all: async () => [] },
				h.queue,
				new Date(Date.now() + days * 86_400_000),
			);
			return (await h.book.get(task.id))?.status;
		};
		expect(await status()).toBe("open");
		const age = () =>
			h.sql`UPDATE ledger_todos SET activity_at=${old} WHERE id=${item.id}`;
		await age();
		const assigned = await h.book.assignTodo?.(item, "scout");
		if (!assigned) throw new Error("missing assignment");
		expect(await status()).toBe("open");
		for (const body of ["first comment", "another comment"]) {
			await age();
			await h.book.commentTodo?.(assigned, body);
			expect(await status()).toBe("open");
		}
		await age();
		const progress = await h.book.reportTodo?.(assigned, {
			status: "working",
			text: "half",
		});
		if (!progress) throw new Error("missing progress");
		expect(await status()).toBe("open");
		await age();
		let during: string | undefined;
		h.runtime.during = async ({ agent, speaker, channel }) => {
			const book = h.ledger.forTurn({ agent, speaker, channel });
			during = await status(31);
			await book.completeTodo?.(progress, "saved");
		};
		try {
			await h.book.startTodo?.(progress, crypto.randomUUID());
		} finally {
			h.runtime.during = undefined;
		}
		expect(during).toBe("open");
		expect((await h.book.todo?.(item.id))?.result).toBe("saved");
		expect(await status()).toBe("open");
		expect(await status(31)).toBe("archived");
	});
});

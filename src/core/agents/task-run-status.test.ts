import { afterEach, beforeEach, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { TASK_LEDGER, taskLedger } from "../builtin/task-ledger.ts";
import type { AgentRuntime } from "../contract/runtime.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { TurnRequest } from "../domain/ports.ts";
import {
	bindTaskHistory,
	type TaskSettlement,
	taskHistoryWriter,
} from "../domain/task-history.ts";
import { type TurnTimeout, TurnTimeoutError } from "../domain/turn-timeout.ts";
import {
	type LedgerTask,
	TaskLedgerError,
	type TaskLedgerView,
} from "../modules/task-ledger/ledger.ts";
import { AGENTS, IDENTITY } from "../plugin-api/services.ts";
import { describeDb } from "../testing/database.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	runnerHost,
} from "../testing/fixtures/runner-host.ts";
import { type TestHost, testHost } from "../testing/test-host.ts";
import { FakeRuntime } from "./agent-team-fake-runtime.ts";
import { agentRoomKey } from "./team-keys.ts";

class Runtime extends FakeRuntime implements AgentRuntime {
	async steer() {
		return false;
	}
	pendingConfirmation(key: ChannelKey) {
		return this.held.get(key);
	}
}

async function agentHost(withLedger: boolean) {
	const runtime = new Runtime();
	const roomTraffic: ChannelKey[] = [];
	const host = await testHost({
		discord: false,
		runtime,
		config: {
			access: {
				owners: [{ name: "Ada", principal: "ada", identities: ["desk:ada"] }],
			},
			team: { id: crypto.randomUUID() },
			coordinator: "guide",
			agents: ["guide", "scout"].map((name) => ({
				name,
				displayName: name,
				prompt: "Check the totals.",
			})),
		},
		plugins: [
			...(withLedger ? [taskLedger()] : []),
			{
				name: "desk",
				setup: () => ({
					surfaces: [
						{
							surface: "desk",
							agentRooms: true,
							agentRoomsOwnersOnly: true,
							start: async () => undefined,
							sendReply: async (channel) => {
								roomTraffic.push(channel);
							},
							progress: (channel) => {
								roomTraffic.push(channel);
							},
						},
					],
				}),
			},
		],
	});
	try {
		const { services, queue } = host.context;
		const { directory, team } = services.get(AGENTS);
		const open = team.taskConversation;
		if (!open) throw new Error("no task conversations");
		const deadline = Date.now() + 3000;
		while (!directory.agent("scout") && Date.now() < deadline)
			await Bun.sleep(10);
		const ada = await services.get(IDENTITY).speakerFor("ada");
		return { host, queue, ada, runtime, open, roomTraffic };
	} catch (error) {
		await host.stop();
		throw error;
	}
}

async function boot() {
	const server = await agentHost(true);
	const { host, open, ada } = server;
	try {
		const view = () => host.context.services.get(TASK_LEDGER).forOwner(ada);
		const book = view();
		const session = async (parent?: LedgerTask) => {
			const task = await book.change(
				parent ?? (await book.create({ assignee: "scout" })),
				{ kind: "newSession" },
			);
			const id = task.sessions.at(-1)?.conversationId;
			if (!id) throw new Error("missing conversation");
			return { id, task, conversation: await open(ada, book, id) };
		};
		const card = async (id: string) => {
			const rows = (await book.statusCards()).filter(
				(row) => row.conversationId === id,
			);
			expect(rows).toHaveLength(1);
			if (!rows[0]) throw new Error("no card");
			return rows[0];
		};
		return { ...server, book, session, card, view };
	} catch (error) {
		await host.stop();
		throw error;
	}
}

// Keep the real view and lease. Successful terminal reports are part of the reply
// transaction; a separate resolver wrapping the ledger no longer has dispatch authority.
function onCommit(
	manager: TaskLedgerView,
	observe: (
		settlement: TaskSettlement,
		save: () => Promise<void>,
	) => Promise<void>,
) {
	const writer = taskHistoryWriter(manager);
	if (!writer) throw new Error("missing history writer");
	bindTaskHistory(manager, async (request) => {
		const finish = await writer(request);
		return (answer, settlement) => {
			if (!settlement) throw new Error("missing terminal report");
			return observe(settlement, () => finish(answer, settlement));
		};
	});
}

function traced(manager: TaskLedgerView) {
	const starts: string[] = [];
	const reports: (string | number | undefined)[][] = [];
	const updates: Promise<boolean>[] = [];
	const { startRun } = manager;
	manager.startRun = async (id) => {
		starts.push(id);
		const lease = await startRun(id);
		const { update, finish } = lease;
		lease.update = (...args) => {
			reports.push([...args]);
			const saved = update(...args);
			updates.push(saved);
			return saved;
		};
		lease.finish = (...args) => {
			reports.push([...args]);
			return finish(...args);
		};
		return lease;
	};
	onCommit(manager, ({ sequence, status }, save) => {
		reports.push([sequence, status]);
		return save();
	});
	return { starts, reports, updates, manager };
}

const canary = "private: waiting blocked stopped done";
const text = { type: "text", delta: canary } as const;
const tool = {
	type: "tool_start",
	tool: canary,
	id: "1",
	preview: canary,
} as const;
const end = { type: "tool_end", tool: canary, id: "1", ok: false } as const;

function pause() {
	const entered = Promise.withResolvers<TurnRequest>();
	const release = Promise.withResolvers<void>();
	return {
		started: entered.promise,
		resume: release.resolve,
		during(request: TurnRequest) {
			entered.resolve(request);
			return release.promise;
		},
	};
}

describeDb("a host without a ledger", () => {
	test("plain resolvers still run and only the room receives ordinary progress", async () => {
		const { host, open, ada, runtime, roomTraffic } = await agentHost(false);
		try {
			expect(host.context.services.find(TASK_LEDGER)).toBeUndefined();
			const manager = {
				async resolveSession(conversationId: string) {
					return { conversationId, taskId: "work", agent: "scout" };
				},
			};
			const plain = await open(ada, manager, crypto.randomUUID());
			runtime.during = (request) => request.progress?.(text);
			expect(await plain.run("hello")).toMatchObject({ ok: true });
			expect(runtime.turns[0]?.progress).toBeUndefined();
			const labels: string[] = [];
			const custom = await open(
				ada,
				{
					...manager,
					async startRun() {
						return {
							async update(sequence, label) {
								labels.push(`${sequence}:${label}`);
								return true;
							},
							async finish(sequence, label) {
								labels.push(`${sequence}:${label}`);
								return true;
							},
						};
					},
				},
				crypto.randomUUID(),
			);
			expect(await custom.run("custom")).toMatchObject({ ok: true });
			expect(labels).toEqual(["1:writing", "2:idle"]);
			await roomTurn(host);
			expect(roomTraffic).toEqual([room, room]);
		} finally {
			await host.stop();
		}
	});
});

const room = agentRoomKey("desk", "scout");
function roomTurn(host: TestHost) {
	return host.conversations.handle({
		channel: room,
		messageId: crypto.randomUUID(),
		actor: { provider: "desk", subject: "ada", name: "Ada" },
		authorId: "ada",
		authorName: "Ada",
		authorIsBot: false,
		isDirect: false,
		mentionsBot: false,
		repliesToBot: false,
		text: "hello",
		attachments: [],
	});
}

describeDb("task turns in the agent server", () => {
	let h: Awaited<ReturnType<typeof boot>>;
	beforeEach(async () => {
		h = await boot();
	});
	afterEach(async () => {
		disposeRunnerHosts();
		await h.host.stop();
	});

	test("real Pi tool and text events publish only labels even if a tool fails before the answer", async () => {
		const { ada, open, runtime, card, roomTraffic } = h;
		const { id } = await h.session();
		const { manager, reports, updates } = traced(h.view());
		const runner = new FakeRunner();
		const pi = await runnerHost({
			agentTools: "full",
			runner,
			steps: [
				fauxAssistantMessage([fauxToolCall("read", { path: canary })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(canary),
			],
		});
		runtime.runTurn = pi.runTurn.bind(pi);
		runtime.heldActions = pi.heldActions.bind(pi);
		const conversation = await open(ada, manager, id);
		expect(await conversation.run(canary)).toMatchObject({
			ok: true,
			text: canary,
		});
		await Promise.all(updates);
		expect(reports).toEqual([
			[1, "using-tool"],
			[2, "running"],
			[3, "writing"],
			[4, "idle"],
		]);
		expect((await card(id)).status).toBe("idle");
		expect(roomTraffic).toEqual([]);
	}, 15000);

	test("a sibling waits to publish until the main finishes and a late callback cannot report on the next turn", async () => {
		const { book, ada, open, runtime, queue, card } = h;
		const a = await h.session();
		const b = await h.session(a.task);
		const { starts, manager, reports, updates } = traced(h.view());
		const first = await open(ada, manager, a.id);
		const again = await open(ada, manager, a.id);
		await first.recentTranscript(3);
		await book.list();
		expect(await book.statusCards()).toEqual([]);
		expect(starts).toEqual([]);
		const one = pause();
		const two = pause();
		runtime.reply = () => canary;
		runtime.during = (request) => {
			if (request.channel === first.channel)
				return (request.provenance ? one : two).during(request);
		};
		const running = first.handoff(canary);
		const turn = await one.started;
		const next = again.run(canary);
		const queued = b.conversation.run(canary);
		try {
			// Admission precedes the queue, but never waits for the first model turn.
			const deadline = Date.now() + 3000;
			while (
				(queue.size(first.channel) !== 2 ||
					!queue.size(b.conversation.channel)) &&
				Date.now() < deadline
			)
				await Bun.sleep(10);
			expect(queue.size(first.channel)).toBe(2);
			expect(queue.size(b.conversation.channel)).toBe(1);
			expect(starts).toEqual([a.id]);
			expect(turn).toMatchObject({
				provenance: "handoff",
				channel: first.channel,
			});
			expect(turn.byMessage).toBeUndefined();
			expect(turn.interim).toBeUndefined();
			const initial = await card(a.id);
			expect(initial).toMatchObject({ status: "running", revision: 1 });
			expect(
				(await book.statusCards()).some((c) => c.conversationId === b.id),
			).toBe(false);
			turn.progress?.(tool);
			turn.progress?.({ ...tool, id: "2" });
			turn.progress?.(end);
			turn.progress?.(end);
			await Promise.all(updates);
			expect(await card(a.id)).toMatchObject({
				status: "using-tool",
				revision: 2,
			});
			turn.progress?.({ ...end, id: "2" });
			await Promise.all(updates);
			expect(await card(a.id)).toMatchObject({
				status: "running",
				revision: 3,
			});
			for (let i = 0; i < 200; i++) turn.progress?.(text);
			await Promise.all(updates);
			expect(await card(a.id)).toMatchObject({
				status: "writing",
				revision: 4,
			});
			one.resume();
			expect(await running).toMatchObject({ ok: true, text: canary });
			const after = await two.started;
			expect(after.byMessage).toBe(true);
			expect(starts).toEqual([a.id, a.id]);
			turn.progress?.(tool);
			expect(await card(a.id)).toMatchObject({
				status: "running",
				revision: 6,
			});
			after.progress?.(text);
			await Promise.all(updates);
			two.resume();
			expect(await next).toMatchObject({ ok: true, text: canary });
			expect(reports).toEqual([
				[1, "using-tool"],
				[2, "running"],
				[3, "writing"],
				[4, "idle"],
				[1, "writing"],
				[2, "idle"],
			]);
			expect(await card(a.id)).toMatchObject({
				status: "idle",
				revision: 8,
				placement: initial.placement,
				placedAt: initial.placedAt,
			});
			expect(await queued).toMatchObject({ ok: true });
			const sibling = await card(b.id);
			expect(sibling).toMatchObject({ status: "idle", revision: 2 });
			expect((await book.statusCards()).at(-1)).toEqual(sibling);
			expect(await book.get(b.task.id)).toEqual(b.task);
			expect(h.roomTraffic).toEqual([]);
		} finally {
			one.resume();
			two.resume();
			await Promise.allSettled([running, next, queued, ...updates]);
		}
	});

	test("a staged approval settles as waiting without becoming a text confirmation", async () => {
		const { id, conversation } = await h.session();
		const runtime: AgentRuntime = h.runtime;
		runtime.hasHeldActions = async (key) => key === conversation.channel;
		try {
			expect(await conversation.handoff(canary)).toMatchObject({ ok: true });
			expect(await runtime.heldActions(conversation.channel)).toBeUndefined();
			expect((await h.card(id)).status).toBe("waiting");
		} finally {
			delete runtime.hasHeldActions;
		}
	});

	test("a held action waits; a stop stays stopped, a crash blocks, and recovery does not finish the task", async () => {
		const { runtime, card, book } = h;
		const { id, conversation, task } = await h.session();
		const { channel } = conversation;
		await conversation.run(canary);
		const initial = await card(id);
		runtime.during = () =>
			runtime.held.set(channel, {
				principalId: h.ada.principalId,
				heldAt: new Date(),
				selectionId: "agent",
				calls: [{ action: canary, tool: canary, input: "{}" }],
			});
		expect(await conversation.handoff("yes")).toMatchObject({ ok: true });
		const waiting = await card(id);
		expect(waiting.status).toBe("waiting");
		expect(waiting.placement).toBeGreaterThan(initial.placement);
		const stop = pause();
		runtime.during = stop.during;
		runtime.stop = (key) => {
			if (key !== channel) return false;
			runtime.stopNext = true;
			stop.resume();
			return true;
		};
		const running = conversation.handoff("again");
		try {
			await stop.started;
			expect(await conversation.stop()).toBe(true);
		} finally {
			stop.resume();
		}
		expect(await running).toMatchObject({ ok: false, stopped: true });
		expect(await card(id)).toMatchObject({
			status: "stopped",
			placement: waiting.placement,
		});
		runtime.during = () => {
			throw new Error(canary);
		};
		expect(await conversation.handoff(canary)).toMatchObject({ ok: false });
		const blocked = await card(id);
		expect(blocked.status).toBe("blocked");
		expect(blocked.placement).toBeGreaterThan(waiting.placement);
		expect(blocked.failure).toBeUndefined();
		// A time limit is a reason of its own, and only until the next turn.
		const { runTurn } = runtime;
		const error = new TurnTimeoutError({} as TurnTimeout, canary);
		runtime.runTurn = async () => ({ ok: false, error });
		await conversation.run(canary);
		runtime.runTurn = runTurn;
		expect(await card(id)).toMatchObject({
			status: "blocked",
			failure: "timeout",
		});
		runtime.held.clear();
		runtime.during = undefined;
		expect(await conversation.run("done")).toMatchObject({ ok: true });
		const over = await card(id);
		expect(over).toMatchObject({ status: "idle" });
		expect(over).not.toHaveProperty("failure");
		expect(await book.get(task.id)).toEqual(task);
	});

	test("reassignment revokes the current result and the next queued request before it can start a lease", async () => {
		const { runtime, book, ada, open, card } = h;
		const { id, task } = await h.session();
		const { starts, manager } = traced(h.view());
		const conversation = await open(ada, manager, id);
		const gate = pause();
		runtime.during = gate.during;
		const first = conversation.run(canary);
		await gate.started;
		const next = conversation.run("queued");
		try {
			await book.change(task, { kind: "assign", agent: "scout" });
		} finally {
			gate.resume();
		}
		const results = await Promise.allSettled([first, next]);
		expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
		expect(starts).toEqual([id]);
		expect(runtime.turns).toHaveLength(1);
		expect(await card(id)).toMatchObject({
			status: "reassigned",
			readOnly: true,
		});
	});

	test("a newer lease wins even when the session still resolves; a late write cannot alter the new turn", async () => {
		const { book, ada, open, card, runtime } = h;
		const { id } = await h.session();
		const delayed = Promise.withResolvers<void>();
		const reports: Promise<boolean>[] = [];
		const manager = h.view();
		const { startRun } = manager;
		manager.startRun = async (key) => {
			const lease = await startRun(key);
			const { update } = lease;
			lease.update = (...args) => {
				const write = delayed.promise.then(() => update(...args));
				reports.push(write);
				return write;
			};
			return lease;
		};
		const first = await open(ada, manager, id);
		runtime.during = async (request) => {
			request.progress?.(text);
			const newer = await book.startRun(id);
			await newer.update(1, "using-tool");
			delayed.resolve();
		};
		await expect(first.run(canary)).rejects.toThrow(TaskLedgerError);
		expect(await Promise.all(reports)).toEqual([false]);
		expect(await card(id)).toMatchObject({ status: "using-tool", revision: 2 });
	});

	test("access is checked after both start and finish, including changes during either write", async () => {
		const { runtime, ada, open, card } = h;
		for (const when of ["start", "finish"]) {
			const { id } = await h.session();
			let revoked = false;
			const manager = h.view();
			const { resolveSession, startRun } = manager;
			manager.resolveSession = async (key) =>
				revoked ? undefined : resolveSession(key);
			manager.startRun = async (key) => {
				const lease = await startRun(key);
				revoked = when === "start";
				return lease;
			};
			onCommit(manager, async (_settlement, save) => {
				await save();
				revoked = true;
			});
			const conversation = await open(ada, manager, id);
			await expect(conversation.run(canary)).rejects.toThrow(AgentError);
			expect(runtime.turns).toHaveLength(when === "start" ? 0 : 1);
			expect((await card(id)).status).toBe(
				when === "start" ? "blocked" : "idle",
			);
		}
	});

	test("a failed hold lookup closes the lease; a failed live update cannot break the next turn", async () => {
		const { runtime, ada, open, card } = h;
		const { id, conversation } = await h.session();
		const held = runtime.heldActions.bind(runtime);
		runtime.heldActions = async () => {
			throw new Error("hold lookup failed");
		};
		await expect(conversation.handoff(canary)).rejects.toThrow(
			"hold lookup failed",
		);
		expect((await card(id)).status).toBe("blocked");
		runtime.heldActions = held;
		const manager = h.view();
		const { startRun } = manager;
		manager.startRun = async (key) => {
			const lease = await startRun(key);
			lease.update = async () => {
				throw new Error("progress failed");
			};
			return lease;
		};
		runtime.during = (request) => request.progress?.(text);
		const next = await open(ada, manager, id);
		expect(await next.run("again")).toMatchObject({ ok: true });
		expect((await card(id)).status).toBe("idle");
	});

	test("a failed start runs nothing, a failed finish delivers nothing and neither poisons the queue", async () => {
		const { book, runtime, ada, open, card } = h;
		const { id, conversation } = await h.session();
		let failStart = true;
		const manager = h.view();
		const { startRun } = manager;
		manager.startRun = async (key) => {
			if (failStart) throw new Error("start failed");
			return startRun(key);
		};
		onCommit(manager, async () => {
			throw new Error("finish failed");
		});
		const faulty = await open(ada, manager, id);
		await expect(faulty.run("one")).rejects.toThrow("start failed");
		expect(runtime.turns).toHaveLength(0);
		expect(await book.statusCards()).toEqual([]);
		failStart = false;
		await expect(faulty.run("two")).rejects.toThrow("finish failed");
		expect(runtime.turns).toHaveLength(1);
		expect(await conversation.run("three")).toMatchObject({ ok: true });
		expect((await card(id)).status).toBe("idle");
	});

	test("an assigned agent's room never writes to its task card", async () => {
		const { runtime, roomTraffic, book, host } = h;
		const { conversation } = await h.session();
		runtime.during = (request) => request.progress?.(text);
		expect(await conversation.run("hello")).toMatchObject({ ok: true });
		const before = await book.statusCards();
		expect(before).toHaveLength(1);
		expect(roomTraffic).toEqual([]);
		await roomTurn(host);
		expect(roomTraffic).toEqual([room, room]);
		expect(await book.statusCards()).toEqual(before);
	});
});

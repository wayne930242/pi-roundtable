import { afterAll, beforeAll, expect, test } from "bun:test";
import { TASK_LEDGER, taskLedger } from "../builtin/task-ledger.ts";
import type { AgentRuntime } from "../contract/runtime.ts";
import { AGENTS, IDENTITY } from "../plugin-api/services.ts";
import type { TaskSessionResolver } from "../plugin-api/task-conversation.ts";
import { attachReplyFile } from "../shared/reply-files.ts";
import { describeDb } from "../testing/database.ts";
import { testHost } from "../testing/test-host.ts";

async function boot() {
	let run: AgentRuntime["runTurn"] = async () => ({ ok: true, text: "ok" });
	let deliveries = 0;
	const host = await testHost({
		discord: false,
		config: {
			team: { id: crypto.randomUUID() },
			access: { owners: [{ name: "Ada", principal: "ada" }] },
			coordinator: "guide",
			agents: ["guide", "scout"].map((name) => ({
				name,
				displayName: name,
				prompt: "Answer questions.",
			})),
		},
		runtime: {
			runTurn: (request) => run(request),
			steer: async () => false,
			stop: () => false,
			startFresh: async () => undefined,
			deleteConversation: async () => undefined,
			pendingConfirmation: () => undefined,
			heldActions: async () => undefined,
			recentTranscript: async () => [],
		},
		plugins: [
			taskLedger(),
			{
				name: "desk",
				setup: () => ({
					surfaces: [
						{
							surface: "desk",
							agentRooms: true,
							agentRoomsOwnersOnly: true,
							start: async () => undefined,
							sendReply: async () => {
								deliveries++;
							},
						},
					],
				}),
			},
		],
	});
	try {
		const { services } = host.context;
		const server = services.get(AGENTS);
		const deadline = Date.now() + 3000;
		while (!server.directory.agent("scout") && Date.now() < deadline)
			await Bun.sleep(10);
		const speaker = await services.get(IDENTITY).speakerFor("ada");
		const book = services.get(TASK_LEDGER).forOwner(speaker);
		const open = (id: string, manager: TaskSessionResolver = book) => {
			if (!server.team.taskConversation)
				throw new Error("missing task support");
			return server.team.taskConversation(speaker, manager, id);
		};
		async function start() {
			const task = await book.change(await book.create({ assignee: "scout" }), {
				kind: "newSession",
			});
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("missing task session");
			return { id, task, handle: await open(id) };
		}
		return {
			book,
			open,
			start,
			stop: host.stop,
			deliveries: () => deliveries,
			answer(fn: AgentRuntime["runTurn"]) {
				run = fn;
			},
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

const file = { name: "answer.txt", data: new Uint8Array([65, 0, 66]) };

describeDb("queued task history", () => {
	let h: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		h = await boot();
	});
	afterAll(async () => {
		await h?.stop();
	});

	test("a handoff stays context; requests commit before inference, with no copies in a room", async () => {
		const { handle, id } = await h.start();
		const seen: string[] = [];
		h.answer(async () => {
			const page = await h.book.history(id);
			seen.push(page?.messages.at(-1)?.text ?? "missing");
			return { ok: true, text: "reply", thinking: "private" };
		});
		expect((await h.book.history(id))?.messages).toEqual([]);
		await handle.handoff("notes");
		await handle.run("go");
		expect(seen).toEqual(["notes", "go"]);
		const messages = (await h.book.history(id))?.messages ?? [];
		expect(messages.map(({ role, text }) => [role, text])).toEqual([
			["handoff", "notes"],
			["assistant", "reply"],
			["user", "go"],
			["assistant", "reply"],
		]);
		expect(messages[0]?.turnId).toBe(messages[1]?.turnId);
		expect(messages[2]?.turnId).toBe(messages[3]?.turnId);
		expect(messages[2]?.turnId).not.toBe(messages[0]?.turnId);
		expect(h.deliveries()).toBe(0);
	});

	for (const method of ["run", "handoff"] as const) {
		for (const stage of ["history", "lease"] as const) {
			test(`${method} rejects stale admission after committing the ${stage}`, async () => {
				const { handle, id } = await h.start();
				let calls = 0;
				h.answer(async () => {
					calls++;
					return { ok: true, text: "should not run" };
				});
				const card = async () =>
					(await h.book.statusCards()).find((c) => c.conversationId === id);
				const guard = async () => {
					const stale =
						stage === "history"
							? (await h.book.history(id))?.messages.length
							: await card();
					if (stale) throw new Error("admission expired");
				};
				await expect(handle[method]("request", guard)).rejects.toThrow(
					"admission expired",
				);
				expect(calls).toBe(0);
				expect((await h.book.history(id))?.messages.map((m) => m.text)).toEqual(
					["request"],
				);
				expect((await card())?.status).toBe(
					stage === "lease" ? "blocked" : undefined,
				);
			});
		}
	}

	test("a tool attachment is downloadable from its own conversation and nowhere else", async () => {
		const { task, handle, id } = await h.start();
		const next = await h.book.change(task, { kind: "newSession" });
		const other = next.sessions[1]?.conversationId;
		if (!other) throw new Error("missing second session");
		h.answer(async () => {
			attachReplyFile(file);
			return { ok: true, text: "" };
		});
		expect(await handle.run("export")).toMatchObject({
			ok: true,
			files: [file],
		});
		const page = await h.book.history(id);
		const receipt = page?.messages.at(-1)?.files[0];
		expect(receipt).toMatchObject({
			name: file.name,
			size: file.data.byteLength,
		});
		if (!receipt) throw new Error("missing result file");
		expect(await h.book.historyFile(id, receipt.id)).toEqual(file);
		expect(await h.book.historyFile(other, receipt.id)).toBeUndefined();
		expect((await h.book.history(other))?.messages).toEqual([]);
		expect(h.deliveries()).toBe(0);
	});

	test("a failed turn keeps only the request and copied resolvers gain no writer or file support", async () => {
		const { handle, id } = await h.start();
		h.answer(async () => ({ ok: false, error: new Error("private failure") }));
		expect(await handle.run("try")).toMatchObject({ ok: false });
		const plain = await h.open(id, { resolveSession: h.book.resolveSession });
		h.answer(async () => ({ ok: true, text: "unsupported", files: [file] }));
		expect(await plain.run("outside")).toMatchObject({ ok: false });
		expect((await h.book.history(id))?.messages.map((m) => m.text)).toEqual([
			"try",
		]);
	});

	test("a second host copy can record files only on the original manager", async () => {
		const path = `${import.meta.dir}/../domain/task-history.ts?copy=host`;
		const copy = (await import(
			path
		)) as typeof import("../domain/task-history.ts");
		const { id, task } = await h.start();
		const session = task.sessions[0];
		if (!session) throw new Error("missing original session");
		expect(copy.taskHistoryWriter({ ...h.book })).toBeUndefined();
		expect(copy.taskHistoryWriter(Object.create(h.book))).toBeUndefined();
		const writer = copy.taskHistoryWriter(h.book);
		expect(writer).toBeFunction();
		if (!writer) throw new Error("missing history writer in host copy");
		const finish = await writer({
			principalId: "ada",
			session,
			channel: `agenttask:${id}`,
			turnId: crypto.randomUUID(),
			role: "user",
			text: "export",
		});
		await finish({ ok: true, text: "saved", files: [file] });
		const result = (await h.book.history(id))?.messages.at(-1);
		expect(result?.text).toBe("saved");
		expect(result?.files[0]?.name).toBe(file.name);
	});

	test("a failed history commit cannot leave an idle card", async () => {
		const { handle, id } = await h.start();
		h.answer(async () => ({ ok: true, text: "invalid\0reply" }));
		await expect(handle.run("try")).rejects.toThrow();
		const card = (await h.book.statusCards()).find(
			(c) => c.conversationId === id,
		);
		expect(card?.status).toBe("blocked");
		expect((await h.book.history(id))?.messages.map((m) => m.text)).toEqual([
			"try",
		]);
	});

	test("a replaced lease cannot append an answer or attachment to the current history", async () => {
		const { handle, id } = await h.start();
		h.answer(async () => {
			const newer = await h.book.startRun(id);
			await newer.update(1, "writing");
			return { ok: true, text: "expired", files: [file] };
		});
		await expect(handle.run("first")).rejects.toThrow();
		const card = (await h.book.statusCards()).find(
			(c) => c.conversationId === id,
		);
		expect(card?.status).toBe("writing");
		expect((await h.book.history(id))?.messages.map((m) => m.text)).toEqual([
			"first",
		]);
	});

	for (const change of ["assign", "reopen"] as const) {
		test(`a late result cannot write or return after ${change}`, async () => {
			const { task, handle, id } = await h.start();
			h.answer(async () => {
				if (change === "assign")
					await h.book.change(task, { kind: "assign", agent: "guide" });
				else {
					const archived = await h.book.change(task, { kind: "archive" });
					await h.book.change(archived, { kind: "reopen" });
				}
				return { ok: true, text: "late", files: [file] };
			});
			await expect(handle.run("before")).rejects.toThrow();
			expect((await h.book.history(id))?.messages.map((m) => m.text)).toEqual([
				"before",
			]);
			expect(h.deliveries()).toBe(0);
		});
	}
});

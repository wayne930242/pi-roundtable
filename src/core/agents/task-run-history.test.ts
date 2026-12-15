import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	test,
} from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { agentSessionTools } from "../builtin/agent-server.ts";
import { TASK_LEDGER, taskLedger } from "../builtin/task-ledger.ts";
import type { Judge } from "../contract/providers.ts";
import type { AgentRuntime } from "../contract/runtime.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { isTaskHelperChannel } from "../domain/task-channel.ts";
import { silentLogger } from "../kernel/log.ts";
import { AGENTS, IDENTITY } from "../plugin-api/services.ts";
import type { TaskSessionResolver } from "../plugin-api/task-conversation.ts";
import { attachReplyFile } from "../shared/reply-files.ts";
import { describeDb } from "../testing/database.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	type RunnerHostOptions,
	runnerHost,
} from "../testing/fixtures/runner-host.ts";
import { taskIdentityCases } from "../testing/fixtures/task-identity-cases.ts";
import { restartHelperCase } from "../testing/fixtures/task-restart-helper.ts";
import { exitedChild } from "../testing/fixtures/task-runner.ts";
import { taskStopCases } from "../testing/fixtures/task-stop-cases.ts";
import { testHost } from "../testing/test-host.ts";
import { AgentServerTeam } from "./agent-team.ts";

export type HistoryHost = Awaited<ReturnType<typeof boot>>;
export type HistoryBarrier = ReturnType<typeof barrier>;

async function boot(
	judge?: Judge,
	resume?: { principal: string; team: string },
) {
	let run: AgentRuntime["runTurn"] = async () => ({ ok: true, text: "ok" });
	let deliveries = 0;
	const principal = resume?.principal ?? (judge ? crypto.randomUUID() : "ada");
	const team = resume?.team ?? crypto.randomUUID();
	const identity = { provider: "task-test", subject: principal };
	const host = await testHost({
		discord: false,
		config: {
			team: { id: team },
			access: {
				owners: [
					{ name: "Ada", principal, identities: [`task-test:${principal}`] },
				],
			},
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
				...(judge && { providers: { judge } }),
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
		const speaker = await services.get(IDENTITY).speakerFor(principal);
		const login = { ...speaker, id: `task-test:${principal}`, identity };
		const book = services.get(TASK_LEDGER).forOwner(login);
		const open = (id: string, manager: TaskSessionResolver = book) => {
			if (!server.team.taskConversation)
				throw new Error("missing task support");
			return server.team.taskConversation(speaker, manager, id);
		};
		async function start(assignee = "scout") {
			const task = await book.change(await book.create({ assignee }), {
				kind: "newSession",
			});
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("missing task session");
			return { id, task, handle: await open(id) };
		}
		return {
			book,
			config: { principal, team },
			async lose(id: string) {
				const sql = host.context.database();
				const [row] =
					await sql`SELECT * FROM ledger_status_cards WHERE conversation_id = ${id}`;
				expect(row.runner_pid).toBe(process.pid);
				await sql`UPDATE ledger_status_cards SET runner_pid = ${await exitedChild()} WHERE conversation_id = ${id}`;
			},
			queue: host.context.queue,
			anotherBook: () => services.get(TASK_LEDGER).forOwner(speaker),
			server,
			speaker,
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
		const guards = (await import(
			`${import.meta.dir}/../domain/task-turn-guard.ts?copy=host`
		)) as typeof import("../domain/task-turn-guard.ts");
		expect(guards.taskTurnGuard(h.book)).toBeDefined();
		expect(guards.taskTurnGuard({ ...h.book })).toBeUndefined();
		expect(guards.taskTurnGuard(Object.create(h.book))).toBeUndefined();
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

function barrier() {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	return {
		pause() {
			entered.resolve();
			return release.promise;
		},
		reached(during: Promise<unknown>) {
			return Promise.race([
				entered.promise,
				during.then(() => {
					throw new Error("Operation completed before the barrier");
				}),
			]);
		},
		resume: release.resolve,
	};
}

describeDb("task ownership across publication and dispatch", () => {
	const name = "totals";
	let h: Awaited<ReturnType<typeof boot>>;
	let session: Awaited<ReturnType<typeof h.start>>;
	let judged: unknown[];
	beforeEach(async () => {
		judged = [];
		h = await boot({
			askYesNo: async () => ({}),
			askScore: async () => [],
			askChoice: async ({ owner_reply }, question) => {
				if (question === "confirmation") judged.push(owner_reply);
				return {
					choice: owner_reply === "yes" ? "approve" : "decline",
					confidence: 1,
				};
			},
		});
		await h.server.team.createAgent(h.speaker, {
			name,
			displayName: "Totals",
			prompt: "Check the totals.",
		});
		session = await h.start(name);
	}, 30_000);
	afterEach(async () => {
		await h?.stop();
		disposeRunnerHosts();
	});

	async function card() {
		return (await h.book.statusCards()).find(
			(c) => c.conversationId === session.id,
		);
	}

	async function withPi(
		steps: RunnerHostOptions["steps"],
		runner?: FakeRunner,
	) {
		const { runtime, team } = h.server;
		if (!(team instanceof AgentServerTeam))
			throw new Error("missing built-in team");
		const pi = await runnerHost({
			agentTools: "full",
			runner,
			steps,
			sessionTools: agentSessionTools(team, silentLogger()),
		});
		const turns: TurnRequest[] = [];
		const stops: [string, boolean][] = [];
		const aborted: string[] = [];
		h.answer(async (request) => {
			turns.push(request);
			const result = await pi.runTurn(request);
			if (!result.ok && result.stopped) aborted.push(request.channel);
			return result;
		});
		runtime.heldActions = pi.heldActions.bind(pi);
		runtime.pendingConfirmation = pi.pendingConfirmation.bind(pi);
		runtime.startFresh = pi.startFresh.bind(pi);
		runtime.deleteConversation = pi.deleteConversation.bind(pi);
		runtime.stop = (key) => {
			const stopped = pi.stop(key);
			stops.push([key, stopped]);
			return stopped;
		};
		return { pi, turns, stops, aborted };
	}

	for (const revoke of [false, "archive and restore", "runner exit"]) {
		test(`confirmed input ${revoke ? `cannot dispatch after ${revoke}` : "runs once on its own lease"}`, async () => {
			const { handle, task, id } = session;
			const runner = new FakeRunner();
			const attempt = () => [
				fauxAssistantMessage(
					[fauxToolCall("bash", { command: "echo note > /outside.txt" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("noted"),
			];
			const { pi, turns } = await withPi([...attempt(), ...attempt()], runner);
			const executions = () =>
				runner.calls.filter((c) => c.op === "exec").length;
			expect(await handle.run("write a note")).toMatchObject({ ok: true });
			const pending = await pi.heldActions(handle.channel);
			expect(pending?.calls).toHaveLength(1);
			expect(executions()).toBe(0);
			expect((await card())?.status).toBe("waiting");
			const gate = barrier();
			const { startRun } = h.book;
			h.book.startRun = async (key) => {
				const lease = await startRun(key);
				await gate.pause();
				return lease;
			};
			const approval = handle.run("yes");
			try {
				await gate.reached(approval);
				expect(judged).toEqual(["yes"]);
				expect(turns).toHaveLength(1);
				expect((await card())?.status).toBe("running");
				const recorded = (await h.book.history(id))?.messages;
				expect(recorded?.at(-1)).toMatchObject({ role: "user", text: "yes" });
				if (revoke === "runner exit") {
					await h.lose(id);
					expect((await card())?.status).toBe("stopped");
				} else if (revoke) {
					await h.server.team.archive(undefined, name);
					await h.server.team.restore(name);
				}
				expect(await h.book.get(task.id)).toEqual(task);
				expect(await h.book.resolveSession(id)).toEqual(task.sessions[0]);
				expect(await pi.heldActions(handle.channel)).toEqual(pending);
				gate.resume();
				if (!revoke) {
					expect(await approval).toMatchObject({ ok: true });
					expect(turns.slice(1).map((t) => [t.channel, t.confirmed])).toEqual([
						[handle.channel, true],
					]);
					expect(executions()).toBe(1);
					expect(await pi.heldActions(handle.channel)).toBeUndefined();
					return;
				}
				await expect(approval).rejects.toThrow();
				expect((await card())?.status).toBe("stopped");
				expect((await h.book.history(id))?.messages).toEqual(recorded);
				expect({
					invoked: turns.slice(1).map((t) => [t.text, t.confirmed]),
					executed: executions(),
					stillHeld: (await pi.heldActions(handle.channel))?.calls.length ?? 0,
				}).toEqual({ invoked: [], executed: 0, stillHeld: 1 });
				expect(await pi.heldActions(handle.channel)).toEqual(pending);
			} finally {
				gate.resume();
				await Promise.allSettled([approval]);
			}
		}, 15_000);
	}

	for (const result of ["failure", "abort", "reply with files"]) {
		for (const change of ["none", "restore", "takeover", "runner exit"]) {
			test(`settling a dispatched ${result} after ownership change: ${change}`, async () => {
				const { handle, id } = session;
				const gate = barrier();
				h.answer(async () => {
					await gate.pause();
					if (result === "reply with files") {
						attachReplyFile(file);
						return { ok: true, text: "answer" };
					}
					return {
						ok: false,
						error: new Error(result),
						...(result === "abort" && { stopped: true as const }),
					};
				});
				const running = handle.run("request");
				try {
					await gate.reached(running);
					const initial = await card();
					expect(initial?.status).toBe("running");
					if (change === "restore") {
						await h.server.team.archive(undefined, name);
						await h.server.team.restore(name);
					}
					if (change === "runner exit") {
						await h.lose(id);
						expect((await card())?.status).toBe("stopped");
					}
					const replacement =
						change === "takeover" || change === "runner exit"
							? await h.anotherBook().startRun(id)
							: undefined;
					const live = await card();
					if (change === "restore") expect(live?.status).toBe("stopped");
					else if (change === "runner exit")
						expect(live?.status).toBe("running");
					else expect(live).toEqual(initial);
					gate.resume();
					if (change === "none") {
						const answer = await running;
						if (result === "reply with files") {
							expect(answer).toMatchObject({ ok: true, files: [file] });
							expect(
								(await h.book.history(id))?.messages.at(-1)?.files,
							).toHaveLength(1);
							expect((await card())?.status).toBe("idle");
							return;
						}
						expect(answer.ok).toBe(false);
						expect((await card())?.status).toBe(
							result === "abort" ? "stopped" : "blocked",
						);
					} else {
						// Even a duplicate stopped -> stopped finish must not be accepted.
						await expect(running).rejects.toThrow();
						expect(await card()).toEqual(live);
						if (replacement)
							expect(await replacement.finish(1, "idle")).toBe(true);
					}
					expect(
						(await h.book.history(id))?.messages.map((m) => [
							m.role,
							m.text,
							m.files,
						]),
					).toEqual([["user", "request", []]]);
				} finally {
					gate.resume();
					await Promise.allSettled([running]);
				}
			});
		}
	}

	restartHelperCase(() => ({
		h,
		session,
		withPi,
		barrier,
		restart: async () => {
			await h.stop();
			h = await boot(undefined, h.config);
			return h;
		},
	}));
	taskIdentityCases(() => ({ h, session, barrier }));
	taskStopCases(() => ({ h, session, name, judged, card, withPi, barrier }));

	for (const delay of [false, true]) {
		const when = delay ? "delayed" : "immediate";
		test(`${when} Stop from before archive does not abort fresh input or its helper`, async () => {
			const { handle, id, task } = session;
			const publication = barrier();
			const lookup = barrier();
			const helper = barrier();
			const { turns, stops, aborted } = await withPi([
				fauxAssistantMessage(
					[
						fauxToolCall("helper_create", {
							display_name: "Reader",
							prompt: "Check the sum.",
							task: "Read the totals.",
						}),
					],
					{ stopReason: "toolUse" },
				),
				async () => {
					await helper.pause();
					return fauxAssistantMessage("checked");
				},
				fauxAssistantMessage("answer"),
			]);
			const { startRun } = h.book;
			const finishes: [string, boolean][] = [];
			h.book.startRun = async (key) => {
				const lease = await startRun(key);
				const finish = lease.finish.bind(lease);
				lease.finish = async (sequence, status) => {
					const accepted = await finish(sequence, status);
					finishes.push([status, accepted]);
					return accepted;
				};
				await publication.pause();
				return lease;
			};
			const old = handle.run("old");
			const jobs: Promise<unknown>[] = [old];
			try {
				await publication.reached(old);
				expect((await card())?.status).toBe("running");
				const other = h.anotherBook();
				const controls = await h.open(id, other);
				const { resolveSession } = other;
				// Delay the real Stop lookup, never its answer or a fabricated admission.
				other.resolveSession = async (key) => {
					await lookup.pause();
					return resolveSession(key);
				};
				const stop = controls.stop();
				jobs.push(stop);
				await lookup.reached(stop);
				if (!delay) {
					lookup.resume();
					expect(await stop).toBe(true);
				}
				await h.server.team.archive(undefined, name);
				publication.resume();
				await expect(old).rejects.toThrow();
				expect(turns).toHaveLength(0);
				expect(finishes).toEqual([["blocked", false]]);
				await h.server.team.restore(name);
				expect(await card()).toMatchObject({
					status: "stopped",
					readOnly: false,
				});
				expect(await h.book.resolveSession(id)).toEqual(task.sessions[0]);
				const fresh = (await h.open(id, h.anotherBook())).run("fresh");
				jobs.push(fresh);
				await helper.reached(fresh);
				expect(turns).toHaveLength(2);
				expect(turns[0]).toMatchObject({
					channel: handle.channel,
					text: "fresh",
				});
				const child = turns[1];
				if (!child || !isTaskHelperChannel(child.channel))
					throw new Error("missing task helper");
				if (delay) expect(stops).toEqual([]);
				lookup.resume();
				const acknowledged = await stop;
				helper.resume();
				const answer = await fresh;
				const label = (key: string) =>
					key === handle.channel
						? "fresh"
						: key === child.channel
							? "helper"
							: key;
				expect({
					acknowledged,
					accepted: stops.filter(([, ok]) => ok).map(([key]) => label(key)),
					aborted: aborted.map(label),
					answered: answer.ok,
					status: (await card())?.status,
					history: (await h.book.history(id))?.messages.map((m) => m.text),
				}).toEqual({
					acknowledged: !delay,
					accepted: [],
					aborted: [],
					answered: true,
					status: "idle",
					history: ["old", "fresh", "answer"],
				});
			} finally {
				publication.resume();
				lookup.resume();
				helper.resume();
				await Promise.allSettled(jobs);
			}
		}, 20_000);
	}
});

import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type {
	HistoryBarrier,
	HistoryHost,
} from "../../agents/task-run-history.test.ts";
import type { TurnRequest } from "../../domain/ports.ts";
import type { TaskStatusCard } from "../../modules/task-ledger/ledger-status.ts";
import { FakeRunner } from "../fake-runner.ts";
import type { RunnerHostOptions, runnerHost } from "./runner-host.ts";

interface Fixture {
	h: HistoryHost;
	session: Awaited<ReturnType<HistoryHost["start"]>>;
	name: string;
	judged: unknown[];
	card(): Promise<TaskStatusCard | undefined>;
	withPi(
		steps: RunnerHostOptions["steps"],
		runner?: FakeRunner,
	): Promise<{
		pi: Awaited<ReturnType<typeof runnerHost>>;
		turns: TurnRequest[];
		stops: [string, boolean][];
	}>;
	barrier(): HistoryBarrier;
}

function pauseStart({ h, barrier }: Fixture, published: boolean) {
	const gate = barrier();
	const { startRun } = h.book;
	h.book.startRun = async (...args) => {
		if (!published) await gate.pause();
		const lease = await startRun(...args);
		if (published) await gate.pause();
		return lease;
	};
	return gate;
}

export function taskStopCases(current: () => Fixture) {
	for (const published of [false, true]) {
		test(`identified Stop after saving, ${published ? "after" : "before"} publication, cancels instead of invoking Pi`, async () => {
			const f = current();
			const {
				h,
				session: { handle, id },
				card,
			} = f;
			const { turns, stops } = await f.withPi([fauxAssistantMessage("answer")]);
			const gate = pauseStart(f, published);
			const running = handle.run("first");
			try {
				await gate.reached(running);
				const messages = async () =>
					(await h.book.history(id))?.messages.map((m) => m.text);
				expect(await messages()).toEqual(["first"]);
				expect((await card())?.status).toBe(published ? "running" : undefined);
				const controls = await h.open(id, h.anotherBook());
				const accepted = await controls.stop();
				expect(turns).toHaveLength(0);
				gate.resume();
				const result = await running;
				expect({
					accepted,
					stops,
					invoked: turns.map((t) => t.text),
					stopped: !result.ok && result.stopped,
					history: await messages(),
					status: (await card())?.status,
				}).toEqual({
					accepted: true,
					stops: [],
					invoked: [],
					stopped: true,
					history: ["first"],
					status: published ? "stopped" : undefined,
				});
				expect(await controls.stop()).toBe(false);
				expect(await controls.run("fresh")).toMatchObject({ ok: true });
				expect(await messages()).toEqual(["first", "fresh", "answer"]);
				expect(turns.map((t) => t.text)).toEqual(["fresh"]);
			} finally {
				gate.resume();
				await Promise.allSettled([running]);
			}
		}, 15_000);
	}

	for (const change of ["restore", "takeover", "rename"]) {
		test(`no prior card: ${change} between record and publication`, async () => {
			const f = current();
			const {
				h,
				session: { handle, id },
				name,
				card,
			} = f;
			const invoked: string[] = [];
			h.answer(async (t) => {
				invoked.push(t.text);
				return { ok: true, text: "reply" };
			});
			const gate = pauseStart(f, false);
			const old = handle.run("old");
			try {
				await gate.reached(old);
				expect(await card()).toBeUndefined();
				expect((await h.book.history(id))?.messages.map((m) => m.text)).toEqual(
					["old"],
				);
				if (change === "restore") {
					await h.server.team.archive(undefined, name);
					await h.server.team.restore(name);
				} else if (change === "rename")
					await h.server.team.update(name, { displayName: "New label" });
				const other =
					change === "takeover"
						? await h.anotherBook().startRun(id)
						: undefined;
				const prior = await card();
				gate.resume();
				const outcome = await Promise.allSettled([old]);
				if (change === "rename") {
					expect(invoked).toEqual(["old"]);
					expect((await old).ok).toBe(true);
					return;
				}
				expect(invoked).toEqual([]);
				expect(outcome[0].status).toBe("rejected");
				expect(await card()).toEqual(prior);
				if (other) expect(await other.finish(1, "idle")).toBe(true);
				expect((await handle.run("fresh")).ok).toBe(true);
				expect(invoked).toEqual(["fresh"]);
			} finally {
				gate.resume();
				await Promise.allSettled([old]);
			}
		});
	}

	test("an acknowledged Stop does not release a running lease, even when the runtime eventually returns files", async () => {
		const {
			h,
			session: { handle, id },
			card,
			barrier,
		} = current();
		const gate = barrier();
		const requestId = crypto.randomUUID();
		let signals = 0;
		h.server.runtime.stop = () => {
			signals++;
			return true;
		};
		h.answer(async () => {
			await gate.pause();
			return {
				ok: true,
				text: "late",
				files: [{ name: "late.txt", data: new Uint8Array([42]) }],
			};
		});
		const running = handle.run("save", undefined, undefined, requestId);
		try {
			await gate.reached(running);
			const initial = await card();
			expect(initial?.status).toBe("running");
			expect(initial).not.toHaveProperty("requestId");
			expect(
				(await h.book.statusCards({ requests: true })).find(
					(c) => c.conversationId === id,
				)?.requestId,
			).toBe(requestId);
			const copy = await h.open(id, { ...h.book });
			expect(await copy.stop()).toBe(false);
			expect(await copy.stopRequest?.(requestId)).toBe(false);
			expect(await handle.stopRequest?.(null)).toBe(false);
			expect(await handle.stopRequest?.(crypto.randomUUID())).toBe(false);
			await expect(
				handle.stopRequest?.(requestId, () => true),
			).rejects.toThrow();
			expect(signals).toBe(0);
			expect(await handle.stopRequest?.(requestId)).toBe(true);
			expect(await handle.stopRequest?.(requestId)).toBe(false);
			expect(signals).toBe(1);
			expect(await card()).toEqual(initial);
			gate.resume();
			expect(await running).toMatchObject({ ok: false, stopped: true });
			expect((await card())?.status).toBe("stopped");
			expect(
				(await h.book.history(id))?.messages.map((m) => [m.text, m.files]),
			).toEqual([["save", []]]);
		} finally {
			gate.resume();
			await Promise.allSettled([running]);
		}
	});

	test("even a substituted handle from the same manager cannot be dispatched or settled by the original request", async () => {
		const {
			h,
			session: { handle },
			card,
		} = current();
		const { startRun } = h.book;
		let replacement: Awaited<ReturnType<typeof startRun>> | undefined;
		h.book.startRun = async (key) => {
			await startRun(key);
			replacement = await startRun(key);
			return replacement;
		};
		let invoked = false;
		h.answer(async () => {
			invoked = true;
			return { ok: true, text: "late" };
		});
		await expect(handle.run("old")).rejects.toThrow();
		expect(invoked).toBe(false);
		expect((await card())?.status).toBe("running");
		expect(await replacement?.finish(1, "idle")).toBe(true);
	});

	test("the locked dispatch compares the actual revision, not the value returned before a concurrent edit", async () => {
		const {
			h,
			session: { handle, task, id },
			card,
		} = current();
		let published = false;
		let edited = false;
		const { get, startRun } = h.book;
		h.book.startRun = async (...args) => {
			const lease = await startRun(...args);
			published = true;
			return lease;
		};
		h.book.get = async (key) => {
			const before = await get(key);
			if (published && !edited) {
				edited = true;
				await h.anotherBook().change(task, {
					kind: "edit",
					title: "Updated",
					description: "new text",
				});
			}
			return before;
		};
		const turns: string[] = [];
		h.answer(async (t) => {
			turns.push(t.text);
			return { ok: true, text: "stale" };
		});
		await expect(
			handle.handoff("initial", undefined, (v) => v !== task.version),
		).rejects.toThrow();
		expect(edited).toBe(true);
		expect(turns).toEqual([]);
		expect((await h.book.history(id))?.messages.map((m) => m.text)).toEqual([
			"initial",
		]);
		expect((await card())?.status).toBe("blocked");
	});

	for (const takeover of [false, true]) {
		test(`Stop with a live helper after rename and progress: takeover=${takeover}`, async () => {
			const f = current();
			const {
				h,
				session: { handle, id, task },
				name,
				card,
			} = f;
			const gate = f.barrier();
			const { turns, stops } = await f.withPi([
				fauxAssistantMessage(
					[
						fauxToolCall("helper_create", {
							display_name: "Reader",
							prompt: "Check the sum.",
							task: "Check the totals.",
						}),
					],
					{ stopReason: "toolUse" },
				),
				async () => {
					await gate.pause();
					return fauxAssistantMessage("checked");
				},
				fauxAssistantMessage("answer"),
			]);
			const running = handle.run("totals");
			try {
				await gate.reached(running);
				expect(turns).toHaveLength(2);
				await h.book.change(task, { kind: "progress", text: "add" });
				await h.server.team.update(name, { displayName: "New label" });
				const other = takeover ? await h.anotherBook().startRun(id) : undefined;
				const before = await card();
				const accepted = await (await h.open(id, h.anotherBook())).stop();
				expect({
					accepted,
					signals: stops
						.filter(([, ok]) => ok)
						.map(([key]) => key)
						.sort(),
				}).toEqual({
					accepted: !takeover,
					signals: takeover ? [] : turns.map((t) => t.channel).sort(),
				});
				expect(await card()).toEqual(before);
				gate.resume();
				if (other) {
					await expect(running).rejects.toThrow();
					expect(await other.finish(1, "idle")).toBe(true);
				} else
					expect(await running).toMatchObject({ ok: false, stopped: true });
			} finally {
				gate.resume();
				await Promise.allSettled([running]);
			}
		}, 15_000);
	}

	test("a runtime miss before registration is not a cancellation; a settled turn has no Stop target", async () => {
		const {
			h,
			session: { handle },
			barrier,
		} = current();
		const gate = barrier();
		let signals = 0;
		h.server.runtime.stop = () => {
			signals++;
			return false;
		};
		h.answer(async () => {
			await gate.pause();
			return { ok: true, text: "answer" };
		});
		const running = handle.run("first");
		try {
			await gate.reached(running);
			expect(await handle.stop()).toBe(false);
			expect(signals).toBe(1);
			gate.resume();
			expect(await running).toMatchObject({ ok: true, text: "answer" });
			expect(await handle.stop()).toBe(false);
			expect(signals).toBe(1);
		} finally {
			gate.resume();
			await Promise.allSettled([running]);
		}
	});

	test("early admission: queued successors do not revoke their predecessor or each other", async () => {
		const f = current();
		const {
			h,
			session: { handle },
		} = f;
		const gate = pauseStart(f, false);
		const invoked: string[] = [];
		h.answer(async (request) => {
			invoked.push(request.text);
			return { ok: true, text: "done" };
		});
		const first = handle.run("one");
		await gate.reached(first);
		const all = [first, handle.run("two"), handle.run("three")];
		try {
			await waitQueued(h, handle.channel, 3);
			gate.resume();
			expect((await Promise.all(all)).every((r) => r.ok)).toBe(true);
			expect(invoked).toEqual(["one", "two", "three"]);
		} finally {
			gate.resume();
			await Promise.allSettled(all);
		}
	});

	for (const [first, fresh, cancel, queued] of [
		["yes", "yes", true, false],
		["yes", "no", false, false],
		["no", "yes", false, false],
		["yes", "yes", false, true],
	] as const) {
		test(`${queued ? "early admission: queued" : cancel ? "cancel" : "revoke"} judged ${first}, then a fresh ${fresh} alone decides the held action`, async () => {
			const f = current();
			const {
				h,
				session: { handle, id },
				name,
				judged,
				card,
			} = f;
			const runner = new FakeRunner();
			const attempt = () => [
				fauxAssistantMessage(
					[fauxToolCall("bash", { command: "echo note > /outside.txt" })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("noted"),
			];
			const { pi, turns } = await f.withPi(
				[
					...attempt(),
					fauxAssistantMessage("context"),
					...(fresh === "yes" ? attempt() : [fauxAssistantMessage("declined")]),
				],
				runner,
			);
			const executions = () =>
				runner.calls.filter((c) => c.op === "exec").length;
			await handle.run("write a note");
			const held = await pi.heldActions(handle.channel);
			expect(held?.calls).toHaveLength(1);
			const gate = queued ? f.barrier() : pauseStart(f, !cancel);
			const blocker = queued
				? h.queue.run(handle.channel, () => gate.pause())
				: undefined;
			const old = handle.run(first);
			try {
				await gate.reached(old);
				if (queued) await waitQueued(h, handle.channel, 2);
				else {
					expect(judged).toEqual([first]);
					expect((await h.book.history(id))?.messages.at(-1)?.text).toBe(first);
				}
				if (cancel) await handle.stop();
				else {
					await h.server.team.archive(undefined, name);
					await h.server.team.restore(name);
				}
				gate.resume();
				await Promise.allSettled([old]);
				expect({
					invoked: turns.slice(1).map((t) => t.text),
					calls: executions(),
					pending: await pi.heldActions(handle.channel),
				}).toEqual({ invoked: [], calls: 0, pending: held });
				await handle.handoff("yes");
				expect(await pi.heldActions(handle.channel)).toEqual(held);
				expect(executions()).toBe(0);
				expect((await handle.run(fresh)).ok).toBe(true);
				expect(judged).toEqual(queued ? [fresh] : [first, fresh]);
				expect(turns.map((t) => t.confirmed)).toEqual([
					undefined,
					undefined,
					fresh === "yes" ? true : undefined,
				]);
				expect(executions()).toBe(fresh === "yes" ? 1 : 0);
				expect(await pi.heldActions(handle.channel)).toBeUndefined();
				expect((await card())?.status).toBe("idle");
			} finally {
				gate.resume();
				await Promise.allSettled([old, blocker]);
			}
		}, 15_000);
	}
}

async function waitQueued(
	h: HistoryHost,
	channel: TurnRequest["channel"],
	size: number,
) {
	const deadline = Date.now() + 3000;
	while (h.queue.size(channel) !== size) {
		if (Date.now() > deadline)
			throw new Error("submission never entered the queue");
		await Bun.sleep(10);
	}
}

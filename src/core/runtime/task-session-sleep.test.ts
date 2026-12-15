import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxToolCall,
	registerSessionResourceCleanup,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
	ChannelKey,
	PendingConfirmation,
} from "../domain/conversation.ts";
import type { AgentTurnScope, TurnRequest } from "../domain/ports.ts";
import { taskChannel } from "../domain/task-channel.ts";
import { TurnTimeoutError } from "../domain/turn-timeout.ts";
import { silentLogger } from "../kernel/log.ts";
import { holdChain } from "../plugin-api/holds.ts";
import { runnerShellRule } from "../runner/runner-holds.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import { SETTINGS } from "../testing/fixtures/runner-host.ts";
import { OWNER_SPEAKER, TEST_OWNER } from "../testing/owner.ts";
import { PiAgentRuntime } from "./pi-agent-runtime.ts";

function task(): AgentTurnScope {
	const conversationId = crypto.randomUUID();
	const session = taskChannel(conversationId);
	return {
		name: "infra",
		home: session,
		session,
		task: { taskId: "work-1", conversationId },
	};
}

const turn = (agent: AgentTurnScope, text: string): TurnRequest => ({
	agent,
	channel: agent.session,
	text,
	speaker: OWNER_SPEAKER,
	selection: { id: "agent", tools: ["bash"], groups: [] },
});

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Observe real Pi resource cleanup separately from opening a session and reading its files. */
async function host(
	steps: FauxResponseStep[],
	hooks: {
		loaded?: () => void;
		shutdown?: () => Promise<void>;
		revision?: (opened: number) => number;
	} = {},
) {
	const dir = mkdtempSync(join(tmpdir(), "task-session-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	const core = createFauxCore({ provider: "faux", models: [{ id: "faux-1" }] });
	core.setResponses(steps);
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	modelRuntime.registerProvider("faux", {
		api: core.api,
		apiKey: "test",
		baseUrl: "http://faux.invalid",
		streamSimple: core.streamSimple,
		models: core.models,
	});
	const runner = new FakeRunner();
	const held = new Map<ChannelKey, PendingConfirmation | undefined>();
	const opened: ChannelKey[] = [];
	const released: string[] = [];
	const lifecycle: string[] = [];
	cleanups.push(
		registerSessionResourceCleanup((id) => {
			lifecycle.push("dispose");
			if (id) released.push(id);
		}),
	);
	const agents = {
		workDir: join(dir, "agents"),
		skills: () => [],
		modelOf: () => ({ model: "faux/faux-1", thinking: "off" as const }),
		turnChannel: ({ session }: AgentTurnScope) => {
			opened.push(session);
			return session;
		},
		runnerHome: ({ home }: AgentTurnScope) => home,
	};
	const confirmations = {
		load: async (key: ChannelKey) => held.get(key),
		save: async (key: ChannelKey, pending: PendingConfirmation | undefined) => {
			held.set(key, pending);
		},
	};
	const boot = () => {
		const runtime = new PiAgentRuntime({
			owner: { ...TEST_OWNER, id: OWNER_SPEAKER.principalId },
			agentDir: join(dir, "agent"),
			dataDir: dir,
			modelRuntime,
			model: { provider: "faux", id: "faux-1" },
			thinking: "off",
			effort: { judge: async () => "off" },
			agents,
			logger: silentLogger(),
			turnAbortGraceMs: 30,
			runner: { settings: SETTINGS, port: () => runner },
			confirmations,
			sessions: () => ({
				holds: holdChain([runnerShellRule]),
				piPackages: [],
				chatCommands: { loaded: () => hooks.loaded?.() },
				plan: {
					tools: [],
					mcp: [
						{
							name: "lifecycle",
							phase: "mcp",
							snapshot: () => ({
								revision: hooks.revision?.(opened.length) ?? 0,
								factory: () => (pi) => {
									pi.on("session_shutdown", async () => {
										lifecycle.push("shutdown");
										await hooks.shutdown?.();
									});
								},
							}),
						},
					],
				},
				seeds: [],
				prompt: [],
				persona: () => undefined,
				requiredTools: [],
				agentTools: [],
				agentSelection: () => ({ tools: [], groups: [] }),
			}),
		});
		cleanups.push(() => runtime.dispose());
		return runtime;
	};
	return {
		runtime: boot(),
		boot,
		opened,
		released,
		lifecycle,
		agents,
		runner,
		held,
		confirmations,
	};
}

const ok = () => fauxAssistantMessage("done");
const attempt = () => [
	fauxAssistantMessage(
		[fauxToolCall("bash", { command: "echo note > /outside.txt" })],
		{
			stopReason: "toolUse",
		},
	),
	ok,
];

test("sleep follows confirmation storage; transcript and approval survive a restart without opening Pi", async () => {
	const a = task();
	const { runtime, boot, confirmations, held, opened, released, runner } =
		await host([...attempt(), ...attempt()]);
	const saving = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const save = confirmations.save;
	confirmations.save = async (key, pending) => {
		saving.resolve();
		await finish.promise;
		await save(key, pending);
	};
	const first = runtime.runTurn(turn(a, "write note"));
	try {
		await saving.promise;
		expect(released).toEqual([]);
	} finally {
		finish.resolve();
		await first;
	}
	expect((await first).ok).toBe(true);
	expect(released).toHaveLength(1);
	const pending = runtime.pendingConfirmation(a.session);
	expect(pending?.calls).toHaveLength(1);
	expect(held.get(a.session)).toEqual(pending);
	expect(runner.calls).toEqual([]);
	runtime.dispose();
	const restarted = boot();
	expect(await restarted.heldActions(a.session)).toEqual(pending);
	expect(
		(await restarted.recentTranscript(a.session, 10)).map(
			(entry) => entry.text,
		),
	).toEqual(["write note", "done"]);
	expect(opened).toEqual([a.session]);
	expect(
		(await restarted.runTurn({ ...turn(a, "yes"), confirmed: true })).ok,
	).toBe(true);
	expect(runner.calls.map((call) => call.op)).toEqual(["exec"]);
	expect(restarted.pendingConfirmation(a.session)).toBeUndefined();
	expect(opened).toEqual([a.session, a.session]);
	expect(released).toHaveLength(2);
});

test("a held call cannot follow a sleeping session to a different runner workspace", async () => {
	const a = task();
	const { runtime, agents, runner, released } = await host([
		...attempt(),
		...attempt(),
	]);
	expect((await runtime.runTurn(turn(a, "write note"))).ok).toBe(true);
	expect(runtime.pendingConfirmation(a.session)?.calls).toHaveLength(1);
	agents.runnerHome = () => "app:other";
	expect(
		(await runtime.runTurn({ ...turn(a, "yes"), confirmed: true })).ok,
	).toBe(true);
	expect(runner.calls).toEqual([]);
	expect(runtime.pendingConfirmation(a.session)?.calls).toHaveLength(1);
	expect(released).toHaveLength(2);
});

test("a failed helper cleanup cannot move its approval into the next workspace on retry", async () => {
	const room: AgentTurnScope = {
		name: "infra-1",
		session: "app:agent.infra-1",
		home: "app:agent.infra-1",
	};
	const { runtime, agents, runner } = await host([...attempt(), ...attempt()]);
	agents.runnerHome = () => "app:agent.infra";
	expect((await runtime.runTurn(turn(room, "write note"))).ok).toBe(true);
	expect(runtime.pendingConfirmation(room.session)?.calls).toHaveLength(1);
	agents.runnerHome = () => room.home;
	const yes = { ...turn(room, "yes"), confirmed: true };
	const unregister = registerSessionResourceCleanup(() => {
		throw new Error("workspace cleanup failed");
	});
	try {
		await expect(runtime.runTurn(yes)).rejects.toThrow(AggregateError);
	} finally {
		unregister();
	}
	expect((await runtime.runTurn(yes)).ok).toBe(true);
	expect(runner.calls).toEqual([]);
	expect(runtime.pendingConfirmation(room.session)?.calls).toHaveLength(1);
});

test("only the settled task sleeps, not another task or room of the same knight", async () => {
	const a = task();
	const b = task();
	const room: AgentTurnScope = {
		name: a.name,
		session: "app:agent.infra",
		home: "app:agent.infra",
	};
	const entered = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const ids: (string | undefined)[] = [];
	const id = (index: number) => {
		const session = ids[index];
		if (!session) throw new Error(`Missing Pi session id for request ${index}`);
		return session;
	};
	const { runtime, opened, released } = await host([
		async (_, options) => {
			ids.push(options?.sessionId);
			entered.resolve();
			await finish.promise;
			return ok();
		},
		(_, options) => {
			ids.push(options?.sessionId);
			return ok();
		},
		ok,
		ok,
		ok,
	]);
	const first = runtime.runTurn(turn(a, "A"));
	try {
		await entered.promise;
		expect((await runtime.runTurn(turn(b, "B"))).ok).toBe(true);
		expect(id(0)).not.toBe(id(1));
		expect(released).toEqual([id(1)]);
		expect(runtime.contextUsage(b.session)).toBeDefined();
		expect(
			(await runtime.runTurn({ ...turn(room, "report"), unattended: true })).ok,
		).toBe(true);
		expect((await runtime.runTurn(turn(room, "hello"))).ok).toBe(true);
		expect((await runtime.runTurn(turn(b, "again"))).ok).toBe(true);
		expect(opened).toEqual([a.session, b.session, room.session, b.session]);
		expect(released).toEqual([id(1), id(1)]);
		expect(runtime.stop(a.session)).toBe(true);
		expect(released).toHaveLength(2);
	} finally {
		finish.resolve();
		await first;
	}
	expect(await first).toMatchObject({ ok: false, stopped: true });
	expect(released).toEqual([id(1), id(1), id(0)]);
});

test("every rebuilt task session stops its extensions before Pi invalidates it", async () => {
	const a = task();
	const { runtime, lifecycle, opened } = await host([ok], {
		revision: (count) => Math.min(1, count),
		shutdown: async () => {
			await Promise.resolve();
			lifecycle.push("closed");
		},
	});
	expect((await runtime.runTurn(turn(a, "first"))).ok).toBe(true);
	expect(opened).toEqual([a.session, a.session]);
	expect(lifecycle).toEqual([
		"shutdown",
		"closed",
		"dispose",
		"shutdown",
		"closed",
		"dispose",
	]);
});

test("failed factory setup closes the session even if cleanup throws, preserving the original error", async () => {
	const a = task();
	const { runtime, lifecycle } = await host([], {
		loaded: () => {
			throw new Error("command registration failed");
		},
	});
	cleanups.push(
		registerSessionResourceCleanup(() => {
			throw new Error("cleanup failed");
		}),
	);
	await expect(runtime.runTurn(turn(a, "first"))).rejects.toThrow(
		"command registration failed",
	);
	expect(lifecycle).toEqual(["shutdown", "dispose"]);
});

test("a failed freshness check releases the task session it just opened", async () => {
	const a = task();
	const { runtime, opened, released, agents } = await host([ok]);
	const skills = agents.skills;
	agents.skills = () => {
		if (opened.length) throw new Error("skills unavailable");
		return [];
	};
	await expect(runtime.runTurn(turn(a, "first"))).rejects.toThrow(
		"skills unavailable",
	);
	expect(released).toHaveLength(1);
	agents.skills = skills;
	expect((await runtime.runTurn(turn(a, "retry"))).ok).toBe(true);
	expect(opened).toEqual([a.session, a.session]);
});

test("failure before or after prompting releases the session and leaves the next turn runnable", async () => {
	const a = task();
	const { runtime, opened, released, agents } = await host([
		fauxAssistantMessage(""),
		ok,
	]);
	const model = agents.modelOf;
	agents.modelOf = () => ({ model: "missing/model", thinking: "off" });
	await expect(runtime.runTurn(turn(a, "first"))).rejects.toThrow(
		"not available",
	);
	expect(released).toHaveLength(1);
	agents.modelOf = model;
	expect((await runtime.runTurn(turn(a, "second"))).ok).toBe(false);
	expect(released).toHaveLength(2);
	expect((await runtime.runTurn(turn(a, "third"))).ok).toBe(true);
	expect(opened).toEqual([a.session, a.session, a.session]);
	expect(released).toHaveLength(3);
});

test("an abort that outlives its grace releases once, without waiting for the old prompt", async () => {
	const a = task();
	const finish = Promise.withResolvers<void>();
	const { runtime, opened, released, lifecycle } = await host(
		[
			async () => {
				await finish.promise;
				return ok();
			},
			ok,
		],
		{ shutdown: () => finish.promise },
	);
	try {
		const result = await runtime.runTurn({
			...turn(a, "late"),
			timeLimitMs: 50,
		});
		expect(!result.ok && result.error).toBeInstanceOf(TurnTimeoutError);
		expect(lifecycle).toEqual(["shutdown", "dispose"]);
		expect(released).toHaveLength(1);
		expect((await runtime.runTurn(turn(a, "next"))).ok).toBe(true);
		expect(opened).toEqual([a.session, a.session]);
		expect(released).toHaveLength(2);
	} finally {
		finish.resolve();
	}
});

import { afterEach, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { agentSessionTools } from "../builtin/agent-server.ts";
import { memorySessionTool } from "../builtin/stores.ts";
import { AgentError } from "../domain/errors.ts";
import type { AgentTurnScope, TurnRequest } from "../domain/ports.ts";
import type { Speaker } from "../identity/speakers.ts";
import { silentLogger } from "../kernel/log.ts";
import { describeDb } from "../testing/database.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	offered,
	runnerHost,
} from "../testing/fixtures/runner-host.ts";
import { OWNER_SPEAKER, TEST_OWNER } from "../testing/owner.ts";
import { registeredTools, toolNamed } from "../testing/run-tool.ts";
import {
	eventLog,
	fx,
	identity,
	script,
	useTeamFixture,
} from "./agent-team-fixture.ts";
import { SCOUT } from "./helper-test-kit.ts";

const A: string = crypto.randomUUID();
const B: string = crypto.randomUUID();
const member: Speaker = {
	principalId: "bo",
	id: "7",
	name: "Bo",
	tier: "member",
};
const input = {
	display_name: SCOUT.displayName,
	prompt: SCOUT.prompt,
	task: SCOUT.task,
};

function tasks(speaker = OWNER_SPEAKER) {
	identity.current = { speakerFor: async () => speaker };
	const sessions = new Map(
		[A, B].map((id) => [
			id,
			{ conversationId: id, agent: "infra", taskId: "42" },
		]),
	);
	const manager = { resolveSession: async (id: string) => sessions.get(id) };
	return {
		sessions,
		open: (id = A) => fx.team.taskConversation(speaker, manager, id),
	};
}

async function pi(
	steps: Parameters<typeof runnerHost>[0]["steps"],
	runner?: FakeRunner,
	memory?: ReturnType<typeof memorySessionTool>,
) {
	const runtime = await runnerHost({
		agentTools: "full",
		steps,
		runner,
		modes: {
			peek: () => ({ yolo: true, longRunning: false }),
			autoApproved: () => undefined,
		},
		sessionTools: [
			...agentSessionTools(fx.team, silentLogger()),
			...(memory ? [memory] : []),
		],
	});
	fx.runtime.runTurn = (request) => {
		fx.runtime.turns.push(request);
		return runtime.runTurn(request);
	};
	fx.runtime.stop = (key) => {
		fx.runtime.stops.push(key);
		return runtime.stop(key);
	};
	fx.runtime.heldActions = runtime.heldActions.bind(runtime);
	fx.runtime.recentTranscript = runtime.recentTranscript.bind(runtime);
	fx.runtime.deleteConversation = async (key) => {
		fx.runtime.deleted.push(key);
		await runtime.deleteConversation(key);
	};
	return runtime;
}

const ask = (task: string) =>
	fauxAssistantMessage([fauxToolCall("helper_create", { ...input, task })], {
		stopReason: "toolUse",
	});
const capture =
	(at: TranscriptContext[], answer: string) => (context: TranscriptContext) => {
		at.push(context);
		return fauxAssistantMessage(answer);
	};

async function create(scope: AgentTurnScope) {
	return toolNamed(
		await registeredTools(fx.team.extension(scope)),
		"helper_create",
	);
}

// A failed tool invocation should fail the test immediately, not leave it waiting for an unreachable child.
async function entered(start: Promise<void>, running: Promise<unknown>) {
	await Promise.race([
		start,
		running.then((result) => {
			throw new Error(`No helper: ${JSON.stringify(result)}`);
		}),
	]);
}

describeDb("task helpers switched off", () => {
	useTeamFixture({ local: true, helpers: false });
	test("the host switch applies even to duplicate tool contributions and direct calls", async () => {
		const a = await tasks().open();
		script.tools = [
			"helper_create",
			"helper_preset_list",
			"message_agent",
			"agent_create",
		];
		const available: string[] = [];
		fx.runtime.during = async ({ agent, selection }) => {
			if (!agent) throw new Error("no scope");
			available.push(
				...selection.tools,
				...(await registeredTools(fx.team.extension(agent))).map((t) => t.name),
			);
			expect(fx.team.systemPrompt(agent)).not.toContain("helper_create");
			await expect(fx.team.helperCreate(agent, SCOUT)).rejects.toThrow(
				AgentError,
			);
		};
		expect(await a.run("check")).toMatchObject({ ok: true });
		expect(available.filter((tool) => script.tools.includes(tool))).toEqual([]);
		expect(fx.runtime.turns).toHaveLength(1);
	});
});

describeDb("helpers joined to the invoking task turn", () => {
	useTeamFixture({ local: true });
	afterEach(disposeRunnerHosts);

	test("a one-call helper receives the brief, never the parent's private prompt memory", async () => {
		const a = await tasks().open();
		const fact = "only-in-the-speakers-private-memory";
		const unused = async (): Promise<never> => {
			throw new Error("unexpected memory operation");
		};
		const reads: string[] = [];
		const memory = memorySessionTool(
			{
				forSpeaker: (id) => ({
					forPrompt: async () => {
						reads.push(id);
						return {
							core: [{ id: 1, kind: "core", fact, eventDate: null }],
							events: [],
						};
					},
					list: unused,
					add: unused,
					search: unused,
					update: unused,
					removeById: unused,
					remove: unused,
				}),
			},
			{ ...TEST_OWNER, id: OWNER_SPEAKER.principalId },
		);
		const parent: TranscriptContext[] = [];
		const child: TranscriptContext[] = [];
		await pi(
			[
				(context) => {
					parent.push(context);
					return ask("brief only");
				},
				capture(child, "report"),
				fauxAssistantMessage("done"),
			],
			undefined,
			memory,
		);
		expect(await a.run("question")).toMatchObject({ ok: true, text: "done" });
		expect(JSON.stringify(parent[0]?.messages)).toContain(fact);
		expect(JSON.stringify(child[0]?.messages)).toContain("brief only");
		expect(JSON.stringify(child[0]?.messages).includes(fact)).toBe(false);
		expect(reads).toEqual([OWNER_SPEAKER.principalId]);
	}, 20000);

	for (const changed of [
		"expired",
		"reassigned",
		"identity",
		"tier",
	] as const) {
		test(`discard the helper result before returning to Pi: ${changed}`, async () => {
			const { open, sessions } = tasks();
			const a = await open();
			const results: unknown[] = [];
			fx.runtime.reply = () => "stale-secret";
			fx.runtime.during = async ({ agent, channel }) => {
				if (agent && channel === a.channel) {
					const tool = await create(agent);
					results.push(
						await tool.execute("first", input),
						await tool.execute("after", input),
					);
				} else if (changed === "expired") sessions.delete(A);
				else if (changed === "reassigned")
					sessions.set(A, { conversationId: A, agent: "doctor", taskId: "42" });
				else
					identity.current = {
						speakerFor: async () =>
							changed === "tier"
								? { ...OWNER_SPEAKER, tier: "member" }
								: member,
					};
			};
			await a.run("check").catch(() => undefined);
			expect(results).toMatchObject([{ isError: true }, { isError: true }]);
			expect(JSON.stringify(results)).not.toContain("stale-secret");
			expect(fx.runtime.turns).toHaveLength(2);
			expect(fx.runtime.deleted).toHaveLength(1);
		});
	}

	test("a member can use a shared role and own skills, not upgrade its authority or change any presets or rooms", async () => {
		const a = await tasks(member).open();
		await fx.skills.attach("infra", ["kit-do"], []);
		const preset = {
			name: "look",
			displayName: "Look",
			prompt: "Review this brief.",
			skills: ["kit-do"],
		};
		await fx.team.savePreset("doctor", preset, ["infra"]);
		await fx.team.savePreset("doctor", { ...preset, name: "other" });
		await fx.team.savePreset("infra", {
			...preset,
			name: "upgraded",
			thinking: "high",
		});
		const seen: string[] = [];
		const attempts: unknown[] = [];
		let scope: AgentTurnScope | undefined;
		fx.runtime.during = async ({ agent, channel, speaker }) => {
			if (!agent) throw new Error("missing scope");
			const tools = await registeredTools(fx.team.extension(agent));
			if (channel !== a.channel) {
				seen.push(
					fx.team.systemPrompt(agent),
					...fx.team.skillsOf(agent.name).map((s) => s.name),
				);
				expect(speaker).toEqual(member);
				expect(tools).toEqual([]);
				await expect(fx.team.helperCreate(agent, SCOUT)).rejects.toThrow(
					AgentError,
				);
				return;
			}
			scope = agent;
			expect(
				tools.filter((t) => t.name.startsWith("helper_")).map((t) => t.name),
			).toEqual(["helper_create", "helper_preset_list"]);
			const list = await toolNamed(tools, "helper_preset_list").execute(
				"list",
				{},
			);
			expect(JSON.stringify(list)).toContain("doctor/look");
			expect(JSON.stringify(list)).not.toContain("doctor/other");
			expect(fx.team.systemPrompt(agent)).toContain("helper_create");
			expect(fx.team.systemPrompt(agent)).not.toContain("helper_end");
			const make = toolNamed(tools, "helper_create");
			for (const override of [
				{ preset: "doctor/other" },
				{ preset: "upgraded" },
				{ model: "a/b" },
				{ thinking: "high" },
				{ skills: ["unknown"] },
				{ name: "../x" },
				{ prompt: " " },
				{ display_name: " " },
				{ task: " " },
				{ task: "x".repeat(4001) },
			]) {
				attempts.push(await make.execute("bad", { ...input, ...override }));
			}
			for (const wrong of [
				{ ...agent, name: "doctor" },
				{ ...agent, home: "app:agent.infra" as const },
				{ ...agent, task: undefined },
				{ ...agent, group: "other" },
			]) {
				await expect(fx.team.helperCreate(wrong, SCOUT)).rejects.toThrow(
					AgentError,
				);
				expect(() => fx.team.message(wrong, "coordinator", "leak")).toThrow(
					AgentError,
				);
			}
			await expect(fx.team.helperEnd(agent, "finished")).rejects.toThrow(
				AgentError,
			);
			await expect(
				fx.team.helperPreset(agent, { kind: "delete", name: "upgraded" }),
			).rejects.toThrow(AgentError);
			await expect(
				fx.team.helperPreset(agent, { kind: "set", preset }),
			).rejects.toThrow(AgentError);
			attempts.push(
				await make.execute("good", {
					preset: "doctor/look",
					task: "look here",
				}),
			);
		};
		expect(await a.run("look")).toMatchObject({ ok: true });
		if (!scope) throw new Error("missing parent");
		await expect(fx.team.helperCreate(scope, SCOUT)).rejects.toThrow(
			AgentError,
		);
		expect(attempts).toHaveLength(11);
		expect(attempts.slice(0, -1)).toMatchObject(
			Array(10).fill({ isError: true }),
		);
		expect(attempts.at(-1)).not.toMatchObject({ isError: true });
		expect(seen[0]).toContain(preset.prompt);
		expect(seen).toContain("kit-do");
		expect(fx.runtime.turns).toHaveLength(2);
		expect(fx.surfaces.replies).toEqual([]);
	});

	test("simultaneous helper calls share the cap, not a transcript, and cannot borrow another live parent's scope", async () => {
		const { open } = tasks();
		const a = await open();
		const b = await open(B);
		const release = Promise.withResolvers<void>();
		const ready = Promise.withResolvers<AgentTurnScope>();
		const children: TurnRequest[] = [];
		const attempts: PromiseSettledResult<string>[] = [];
		fx.runtime.during = async (r) => {
			const { agent } = r;
			if (!agent) throw new Error("no agent");
			if (r.channel === b.channel) {
				ready.resolve(agent);
				await release.promise;
				return;
			}
			if (r.channel !== a.channel) {
				children.push(r);
				await release.promise;
				return;
			}
			await expect(
				fx.team.helperCreate(await ready.promise, SCOUT),
			).rejects.toThrow(AgentError);
			let refused = 0;
			attempts.push(
				...(await Promise.allSettled(
					Array.from({ length: 6 }, () =>
						fx.team.helperCreate(agent, SCOUT).catch((error) => {
							if (++refused === 2) release.resolve();
							throw error;
						}),
					),
				)),
			);
		};
		const other = b.run("B");
		try {
			expect(await a.run("A")).toMatchObject({ ok: true });
		} finally {
			release.resolve();
			await other;
		}
		expect(attempts.filter((a) => a.status === "rejected")).toHaveLength(2);
		expect(new Set(children.map((c) => c.channel)).size).toBe(4);
	});

	test("two Pi conversations, same task and agent: each report is a tool result only in its own turn; no shared history on re-use", async () => {
		const { open, sessions } = tasks();
		const a = await open();
		const b = await open(B);
		const start = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const children: TranscriptContext[] = [];
		const parents: TranscriptContext[] = [];
		script.tools = [
			"message_agent",
			"agent_create",
			"notify",
			"task_update",
			"other_write",
		];
		script.withheld = ["other_write"];
		await pi([
			ask("brief-A"),
			async (context) => {
				children.push(context);
				start.resolve();
				await finish.promise;
				return fauxAssistantMessage("private-A");
			},
			ask("brief-B"),
			capture(children, "private-B"),
			capture(parents, "B done"),
			capture(parents, "A done"),
			ask("brief-next"),
			capture(children, "private-next"),
			capture(parents, "next done"),
		]);
		const first = a.run("job-A");
		try {
			await entered(start.promise, first);
			expect(await b.handoff("job-B")).toMatchObject({
				ok: true,
				text: "B done",
			});
		} finally {
			finish.resolve();
			await Promise.allSettled([first]);
		}
		expect(await first).toMatchObject({ ok: true, text: "A done" });
		expect(await (await open()).run("job-next")).toMatchObject({
			ok: true,
			text: "next done",
		});
		expect(children).toHaveLength(3);
		for (const [index, id] of ["A", "B", "next"].entries()) {
			const child = children[index];
			if (!child) throw new Error("missing helper context");
			const text = JSON.stringify(child.messages);
			expect(text).toContain(`brief-${id}`);
			expect(text).not.toContain("job-");
			expect(text).not.toContain("private-");
			expect(offered(child)).not.toContain("helper_create");
		}
		expect(JSON.stringify(parents[0]?.messages)).toContain("private-B");
		expect(JSON.stringify(parents[0]?.messages)).not.toContain("private-A");
		expect(JSON.stringify(parents[1]?.messages)).toContain("private-A");
		expect(JSON.stringify(parents[1]?.messages)).not.toContain("private-B");
		expect(JSON.stringify(parents[2]?.messages)).toContain("private-next");
		const childrenRun = fx.runtime.turns.filter(
			(r) => r.channel !== a.channel && r.channel !== b.channel,
		);
		expect(new Set(childrenRun.map((r) => r.channel)).size).toBe(3);
		expect(new Set(fx.runtime.deleted)).toEqual(
			new Set(childrenRun.map((r) => r.channel)),
		);
		for (const child of childrenRun) {
			expect(child.agent?.home).toBe(child.channel);
			expect(child.agent?.session).toBe(child.channel);
			expect(child.agent?.task).toBeUndefined();
			expect(child.selection.groups).toEqual([]);
			expect(
				child.selection.tools.every((t) =>
					["read", "bash", "edit", "write"].includes(t),
				),
			).toBe(true);
			expect(child.speaker).toEqual(OWNER_SPEAKER);
			expect(child.provenance).toBe("handoff");
			expect(child.confirmed).not.toBe(true);
			expect(child.byMessage).not.toBe(true);
		}
		expect(sessions.get(A)?.agent).toBe("infra");
		expect(fx.team.helpersOf("infra")).toEqual([]);
		expect(fx.store.conversations.latest("infra")).toBeUndefined();
		expect(fx.surfaces.replies).toEqual([]);
		expect(fx.surfaces.rounds).toEqual([]);
		expect(eventLog.filter((e) => e.startsWith("turnStarted"))).toEqual(
			Array(3).fill("turnStarted infra"),
		);
	}, 20000);

	test("stop from another handle interrupts just that joined child and drops its late text", async () => {
		const { open } = tasks();
		const a = await open();
		const b = await open(B);
		const start = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		await pi([
			ask("stopping"),
			async () => {
				start.resolve();
				await finish.promise;
				return fauxAssistantMessage("late-A");
			},
			ask("continuing"),
			fauxAssistantMessage("ok-B"),
			fauxAssistantMessage("done-B"),
		]);
		const running = a.run("first");
		try {
			await entered(start.promise, running);
			expect(await (await open()).stop()).toBe(true);
			const child = fx.runtime.turns[1];
			if (!child || child.channel === a.channel)
				throw new Error("missing child turn");
			expect(fx.runtime.stops).toContain(child.channel);
			expect(await b.run("second")).toMatchObject({ ok: true, text: "done-B" });
		} finally {
			finish.resolve();
			await Promise.allSettled([running]);
		}
		expect(await running).toMatchObject({ ok: false, stopped: true });
		expect(fx.runtime.deleted).toHaveLength(2);
		expect(JSON.stringify(await a.recentTranscript(10))).not.toContain(
			"late-A",
		);
	}, 20000);

	test("held child actions cannot borrow approval or replace the parent's pending batch, even with automatic approval enabled", async () => {
		const a = await tasks().open();
		const runner = new FakeRunner();
		const write = (id: string) =>
			fauxAssistantMessage(
				[fauxToolCall("bash", { command: `echo ${id} > /outside.txt` })],
				{ stopReason: "toolUse" },
			);
		const parents: TranscriptContext[] = [];
		const runtime = await pi(
			[
				write("parent"),
				fauxAssistantMessage("held"),
				ask("yes"),
				write("child"),
				fauxAssistantMessage("false success"),
				capture(parents, "waiting"),
			],
			runner,
		);
		expect(await a.run("write")).toMatchObject({ ok: true });
		const pending = await runtime.heldActions(a.channel);
		expect(pending?.calls).toHaveLength(1);
		expect(await a.handoff("yes")).toMatchObject({ ok: true, text: "waiting" });
		expect(await runtime.heldActions(a.channel)).toEqual(pending);
		expect(runner.calls.filter((c) => c.op === "exec")).toEqual([]);
		expect(JSON.stringify(parents[0]?.messages)).not.toContain("false success");
		expect(JSON.stringify(parents[0]?.messages)).toContain("approval");
		expect(fx.runtime.deleted).toHaveLength(1);
	}, 20000);
});

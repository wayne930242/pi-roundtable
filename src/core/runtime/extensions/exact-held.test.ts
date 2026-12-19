import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { SessionContext } from "../../domain/sessions.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { defineTool, type ToolTurn } from "../../plugin-api/define.ts";
import { holdChain } from "../../plugin-api/holds.ts";
import { toolTurn } from "../../plugin-api/tool-turn.ts";
import { secretMaskExtension } from "../../shared/secret-mask.ts";
import { ANN, context, seat } from "../../testing/module-sessions.ts";
import { TEST_OWNER } from "../../testing/owner.ts";
import { runningCalls, scopedCalls } from "../tool-call-scope.ts";
import { toolTiers } from "../tool-tiers.ts";
import {
	ConfirmationGate,
	confirmationGateExtension,
} from "./confirmation-gate.ts";
import type { ExactHold, ExactSource } from "./exact-held.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const dispose of cleanup.splice(0).reverse()) dispose();
});

const requester = {
	id: "sam",
	principalId: "p_sam",
	name: "Sam",
	tier: "member" as const,
};
const name = "send_bundle";

async function fixture(options: { unnamed?: true; privateTo?: string } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "exact-held-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const core = createFauxCore({ provider: "faux", models: [{ id: "faux-1" }] });
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	let models = 0;
	modelRuntime.registerProvider("faux", {
		api: core.api,
		apiKey: "test",
		baseUrl: "http://faux.invalid",
		streamSimple: (...args) => {
			models++;
			return core.streamSimple(...args);
		},
		models: [
			{
				id: "faux-1",
				name: "Faux",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100_000,
				maxTokens: 1_000,
			},
		],
	});
	const held: ExactHold[] = [];
	const effects: {
		target: string;
		turn: ToolTurn;
		items: string[];
		calls: readonly string[];
	}[] = [];
	const hooks: string[] = [];
	const audit: string[] = [];
	const state = {
		target: "A:1",
		provider: "mail:1",
		prompt: undefined as string | undefined,
		expiresAt: undefined as number | undefined,
		withdraw: new AbortController(),
		speakerOnly: false,
		admitted: true,
		describe: async () => "Send bundle",
		named: async (): Promise<string[]> => [ANN.principalId],
		speaker: requester as Speaker,
		proven: undefined as string | undefined,
		failProof: false,
		speech: false,
		declines: 0,
		normalize: (items: string[]) => items,
		failStart: false,
		before: async (_input: unknown) => {},
		block: false,
		effect: async (_turn: ToolTurn) => {},
	};
	const tool = defineTool({
		name,
		description: "Send the items to the selected mailbox.",
		parameters: Type.Object({ items: Type.Array(Type.String()) }),
		minTier: "member",
		hold: async () => ({
			text: await state.describe(),
			supersede: state.withdraw.signal,
			...(state.speakerOnly ? { approval: "speaker" as const } : {}),
			onDeclined: () => {
				state.declines++;
			},
		}),
		...(options.unnamed ? {} : { approvers: () => state.named() }),
		run: async ({ items }, turn) => {
			effects.push({
				target: state.target,
				items,
				turn,
				calls: runningCalls(),
			});
			await state.effect(turn);
			return "sent private-value";
		},
	});
	if (!tool.hold) throw new Error("missing hold");
	const holds = holdChain([{ ...tool.hold, approvalTier: () => "admin" }]);
	const gate = new ConfirmationGate(
		holds,
		TEST_OWNER,
		undefined,
		{},
		toolTiers({ [name]: "member" }),
		undefined,
		50,
	);
	const ctx: SessionContext = {
		...context(seat),
		...(options.privateTo
			? {
					conversation: {
						visibility: "private" as const,
						principalId: options.privateTo,
					},
				}
			: {}),
		speaker: () => state.speaker,
		byMessage: () => state.speech,
		workspace: { workspace: dir },
		provenance: () => "handoff",
		approvedBy: (id) => gate.approvedBy(id),
		approvedPrompt: (id) => gate.approvedPrompt(id),
	};
	const factory = tool.session.snapshot().factory(ctx);
	if (!factory) throw new Error("missing factory");
	let session: AgentSession;
	const source: ExactSource = {
		context: ctx,
		session: () => session,
		tool: name,
		registration: `<inline:${tool.session.name}>`,
		resolve: () => ({
			target: state.target,
			provider: state.provider,
			requesterPrincipalId: state.proven,
			generation: "seat:1",
			selection: "mail",
			prompt: state.prompt,
			expiresAt: state.expiresAt,
		}),
		admits: () => {
			if (state.failProof) throw new Error("identity lookup failed");
			return state.admitted;
		},
		observe: (event) => {
			audit.push(`${event.type}:${event.toolCallId}`);
			if (event.type === "tool_execution_start" && state.failStart)
				throw new Error("observer unavailable");
		},
		capture: (hold) => {
			held.push(hold);
		},
	};
	const turn = (signal: AbortSignal) => toolTurn(ctx, signal);
	const loader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
		extensionFactories: [
			{ name: tool.session.name, factory: scopedCalls(factory) },
			(pi) => {
				pi.on("tool_call", (event) => {
					if (
						event.toolName === name &&
						"items" in event.input &&
						Array.isArray(event.input.items)
					) {
						event.input.items = state.normalize(event.input.items);
					}
				});
			},
			confirmationGateExtension(gate, undefined, turn, source),
			(pi) => {
				pi.on("tool_execution_start", (event) => {
					hooks.push(`start:${event.toolCallId}`);
				});
				pi.on("tool_execution_end", (event) => {
					hooks.push(`end:${event.toolCallId}`);
				});
				pi.on("tool_call", async (event) => {
					hooks.push(`call:${event.toolCallId}`);
					await state.before(event.input);
					if (state.block) return { block: true, reason: "denied" };
					return undefined;
				});
				pi.on("tool_result", (event) => {
					hooks.push(`result:${event.toolCallId}`);
				});
			},
			secretMaskExtension(() => ({ TEST_TOKEN: "private-value" })),
		],
	});
	await loader.reload();
	({ session } = await createAgentSession({
		cwd: dir,
		agentDir: dir,
		modelRuntime,
		model: modelRuntime.getModel("faux", "faux-1"),
		resourceLoader: loader,
		sessionManager: SessionManager.inMemory(dir),
		settingsManager: SettingsManager.inMemory({}),
	}));
	cleanup.push(() => session.dispose());
	session.setActiveToolsByName([name]);
	async function attempt(target = "A:1") {
		state.target = target;
		gate.beginTurn("mail", false, undefined, state.speaker);
		core.setResponses([
			fauxAssistantMessage([fauxToolCall(name, { items: '["a","b"]' })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Waiting."),
		]);
		const count = held.length;
		await session.prompt("Send the bundle.");
		gate.endTurn();
		expect(session.getActiveToolNames()).toEqual([name]);
		expect(effects).toHaveLength(0);
		expect(gate.pending()).toBeUndefined();
		return held[count];
	}
	async function issue(target?: string) {
		const hold = await attempt(target);
		if (!hold) throw new Error("no occurrence captured");
		return hold;
	}
	return {
		issue,
		attempt,
		state,
		session,
		gate,
		effects,
		hooks,
		audit,
		models: () => models,
	};
}

test("one prepared occurrence executes on its bound target without a model turn or a sibling credit", async () => {
	const f = await fixture();
	const a = await f.issue();
	f.state.prompt = "native:3";
	const b = await f.issue("B:2");
	const other = await f.issue("B:2");
	expect(new Set([a.id, b.id, other.id]).size).toBe(3);
	const messages = structuredClone(f.session.messages);
	const models = f.models();
	const approved = b.approve(ANN);
	if (!approved) throw new Error("approval refused");
	expect(b.approve(ANN)).toBeUndefined();
	const [result, duplicate] = await Promise.all([
		approved.run(new AbortController().signal),
		approved.run(new AbortController().signal),
	]);
	expect(duplicate.status).toBe("spent");
	expect(result).toMatchObject({
		status: "succeeded",
		result: { content: [{ type: "text", text: "sent ****" }] },
	});
	expect(f.effects).toHaveLength(1);
	expect(f.effects[0]).toMatchObject({
		target: "B:2",
		items: ["a", "b"],
		calls: [approved.callId],
		turn: {
			speaker: requester,
			agent: seat,
			channel: seat.session,
			provenance: "handoff",
			approvedBy: {
				principalId: ANN.principalId,
				speakerId: ANN.id,
				name: ANN.name,
			},
			approvedPrompt: "native:3",
		},
	});
	expect(f.hooks.slice(-4)).toEqual([
		`start:${approved.callId}`,
		`call:${approved.callId}`,
		`result:${approved.callId}`,
		`end:${approved.callId}`,
	]);
	expect(f.audit).toEqual([
		`tool_execution_start:${approved.callId}`,
		`tool_execution_end:${approved.callId}`,
	]);
	expect(f.gate.approvedBy(approved.callId)).toBeUndefined();
	expect(f.gate.approvedPrompt(approved.callId)).toBeUndefined();
	expect(other.decline(ANN)).toBe(true);
	expect(other.decline(ANN)).toBe(false);
	expect(other.approve(ANN)).toBeUndefined();
	expect(f.state.declines).toBe(1);
	expect(f.models()).toBe(models);
	expect(f.session.messages).toEqual(messages);
	expect(f.gate.releasable(ANN)).toBeUndefined();
});

const owner: Speaker = { ...requester, tier: "owner" };

async function personal(options?: Parameters<typeof fixture>[0]) {
	const f = await fixture(options);
	Object.assign(f.state, {
		speakerOnly: true,
		speaker: ANN,
		proven: ANN.principalId,
	});
	return f;
}

function refused(hold: ExactHold, person: Speaker) {
	expect(hold.approve(person)).toBeUndefined();
	expect(hold.decline(person)).toBe(false);
}

test("an exact handle cannot use its approver's personal reservation for another requester", async () => {
	const f = await fixture();
	const held = await f.issue();
	f.state.speakerOnly = true;
	f.gate.beginTurn("mail", false, undefined, ANN);
	const toolTurn = () => ({ speaker: ANN }) as ToolTurn;
	await f.gate.decide(name, { items: ["a", "b"] }, undefined, { toolTurn });
	expect(f.gate.pending()?.calls[0]?.speakerOnly).toBe(true);
	refused(held, ANN);
});

test("only the proven requester can answer, and dispatch adds neither speech nor reusable approval", async () => {
	const f = await personal({ unnamed: true });
	const held = await f.issue();
	const messages = structuredClone(f.session.messages);
	const models = f.models();
	refused(held, owner);
	refused(held, { ...ANN, principalId: "other" });
	refused(held, { ...ANN, tier: "member" });
	f.state.admitted = false;
	refused(held, ANN);
	f.state.admitted = true;
	f.state.failProof = true;
	refused(held, ANN);
	f.state.failProof = false;
	const dispatch = approve(held);
	refused(held, ANN);
	expect((await dispatch.run(new AbortController().signal)).status).toBe(
		"succeeded",
	);
	expect((await dispatch.run(new AbortController().signal)).status).toBe(
		"spent",
	);
	expect(f.effects).toHaveLength(1);
	expect(f.effects[0]).toMatchObject({
		calls: [dispatch.callId],
		turn: { speaker: ANN, approvedBy: { principalId: ANN.principalId } },
	});
	expect(f.effects[0]?.turn.approvedPrompt).toBeUndefined();
	expect(f.gate.approvedBy(dispatch.callId)).toBeUndefined();
	expect(f.gate.releasable(owner)).toBeUndefined();
	expect(f.gate.releasable(ANN)).toBeUndefined();
	expect(f.models()).toBe(models);
	expect(f.session.messages).toEqual(messages);
	expect(f.state.declines).toBe(0);
});

test("requester proof, private scope and effective names intersect for both decisions", async () => {
	const f = await personal();
	f.state.proven = owner.principalId;
	expect(await f.attempt()).toBeUndefined();
	f.state.proven = ANN.principalId;
	for (const ids of [[], [owner.principalId]]) {
		f.state.named = async () => ids;
		const held = await f.issue();
		refused(held, ANN);
		refused(held, owner);
	}
	f.state.named = async () => [ANN.principalId];
	const held = await f.issue();
	f.state.proven = undefined;
	refused(held, ANN);
	f.state.proven = ANN.principalId;
	expect(held.decline(ANN)).toBe(true);
	refused(held, ANN);
	expect(f.state.declines).toBe(1);
	const other = await personal({ privateTo: owner.principalId });
	refused(await other.issue(), ANN);
	f.state.speaker = owner;
	f.state.proven = owner.principalId;
	f.state.named = async () => {
		throw new Error("lookup failed");
	};
	expect(await f.attempt()).toBeUndefined();
	f.state.named = async () => [];
	const own = (await f.issue()).approve(owner);
	expect((await own?.run(new AbortController().signal))?.status).toBe(
		"succeeded",
	);
});

test("queued requester decisions cannot survive proof, audience, expiry or policy changes", async () => {
	for (const change of [
		"proof",
		"names",
		"lookup",
		"mode",
		"expiry",
		"rights",
	]) {
		const f = await personal();
		const expiresAt = Date.now() + 60000;
		f.state.expiresAt = expiresAt;
		const dispatch = approve(await f.issue());
		const now = Date.now;
		f.state.before = async () => {
			if (change === "proof") f.state.proven = undefined;
			if (change === "names") f.state.named = async () => [];
			if (change === "lookup")
				f.state.named = async () => {
					throw new Error("lookup failed");
				};
			if (change === "mode") f.state.speakerOnly = false;
			if (change === "expiry") Date.now = () => expiresAt;
			if (change === "rights") f.state.admitted = false;
		};
		try {
			expect((await dispatch.run(new AbortController().signal)).status).toBe(
				"stale",
			);
		} finally {
			Date.now = now;
		}
		expect(f.effects).toHaveLength(0);
	}
});

function approve(hold: ExactHold) {
	const approval = hold.approve(ANN);
	if (!approval) throw new Error("approval refused");
	return approval;
}

test("replay compares effective arguments at the gate after earlier hooks normalize them", async () => {
	const f = await fixture();
	f.state.normalize = (items) => items.map((item) => item.toUpperCase());
	const approved = approve(await f.issue());
	expect((await approved.run(new AbortController().signal)).status).toBe(
		"succeeded",
	);
	expect(f.effects.map((effect) => effect.items)).toEqual([["A", "B"]]);
});

test("a later hook cannot repair a mismatch at the gate", async () => {
	const f = await fixture();
	const approved = approve(await f.issue());
	f.state.normalize = () => ["different"];
	f.state.before = async (input) => {
		if (input && typeof input === "object")
			Object.assign(input, { items: ["a", "b"] });
	};
	expect((await approved.run(new AbortController().signal)).status).toBe(
		"stale",
	);
	expect(f.effects).toHaveLength(0);
});

test("an observer failing during start still sees a matching end without an effect", async () => {
	const f = await fixture();
	const approved = approve(await f.issue());
	f.state.failStart = true;
	expect((await approved.run(new AbortController().signal)).status).toBe(
		"unknown",
	);
	expect(f.audit).toEqual([
		`tool_execution_start:${approved.callId}`,
		`tool_execution_end:${approved.callId}`,
	]);
	expect(f.hooks.slice(-2)).toEqual([
		`start:${approved.callId}`,
		`end:${approved.callId}`,
	]);
	expect(f.effects).toHaveLength(0);
	expect((await approved.run(new AbortController().signal)).status).toBe(
		"spent",
	);
});

test("changed target, provider, speaker, live authority or tool availability fences the queued decision", async () => {
	const f = await fixture();
	for (const invalidate of [
		() => {
			f.state.target = "B:2";
		},
		() => {
			f.state.provider = "mail:2";
		},
		() => {
			f.state.speaker = { ...requester, id: "other" };
		},
		() => {
			f.state.speech = true;
		},
		() => {
			f.state.admitted = false;
		},
		() => {
			f.session.setActiveToolsByName([]);
		},
	]) {
		const hold = await f.issue();
		const dispatch = approve(hold);
		invalidate();
		expect((await dispatch.run(new AbortController().signal)).status).toBe(
			"stale",
		);
		expect(hold.approve(ANN)).toBeUndefined();
		Object.assign(f.state, {
			provider: "mail:1",
			speaker: requester,
			admitted: true,
			speech: false,
		});
	}
	expect(f.effects).toHaveLength(0);
});

test("Stop before claim, in the queue, or in a hook prevents execution and never counts as decline", async () => {
	const f = await fixture();
	const open = await f.issue();
	open.stop();
	expect(open.approve(ANN)).toBeUndefined();
	const queued = await f.issue();
	const approval = approve(queued);
	queued.stop();
	expect((await approval.run(new AbortController().signal)).status).toBe(
		"stopped",
	);
	const checking = await f.issue();
	f.state.before = async () => checking.stop();
	expect(
		(await approve(checking).run(new AbortController().signal)).status,
	).toBe("stopped");
	const revoked = await f.issue();
	f.state.before = async () => {
		f.state.admitted = false;
	};
	expect(
		(await approve(revoked).run(new AbortController().signal)).status,
	).toBe("stale");
	expect(f.effects).toHaveLength(0);
	expect(f.state.declines).toBe(0);
});

test("Stop aborts only the running effect; an old handle cannot stop fresh issuance", async () => {
	const f = await fixture();
	const a = await f.issue();
	const b = await f.issue();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	f.state.effect = async () => {
		started.resolve();
		await release.promise;
	};
	const first = approve(a);
	const running = first.run(new AbortController().signal);
	await started.promise;
	expect(f.gate.approvedBy(first.callId)).toBeUndefined();
	expect(f.effects[0]?.turn.approvedPrompt).toBeUndefined();
	a.stop();
	expect(f.effects[0]?.turn.signal?.aborted).toBe(true);
	release.resolve();
	expect((await running).status).toBe("stopped");
	expect(f.gate.approvedBy(first.callId)).toBeUndefined();
	f.state.effect = async () => a.stop();
	expect((await approve(b).run(new AbortController().signal)).status).toBe(
		"succeeded",
	);
	expect(f.effects[1]?.turn.signal?.aborted).toBe(false);
	expect(f.effects).toHaveLength(2);
});

test("a missing proof is not an unrestricted audience, and expired or speaker-only sources get no handle", async () => {
	const f = await fixture();
	f.state.expiresAt = 0;
	expect(await f.attempt()).toBeUndefined();
	f.state.expiresAt = undefined;
	f.state.speakerOnly = true;
	expect(await f.attempt()).toBeUndefined();
	f.state.speakerOnly = false;
	const describe = f.state.describe;
	const reject = async () => {
		throw new Error("no lookup");
	};
	const timeout = () => new Promise<never>(() => {});
	for (const fail of [reject, timeout]) {
		f.state.describe = fail;
		expect(await f.attempt()).toBeUndefined();
		f.state.describe = describe;
		f.state.named = fail;
		expect(await f.attempt()).toBeUndefined();
		f.state.named = async () => [ANN.principalId];
	}
	expect(f.effects).toHaveLength(0);
});

test("the tool and rule tier, named approval, live withdrawal and last hook all bind the release", async () => {
	const f = await fixture();
	const held = await f.issue();
	expect(held.approve({ ...ANN, tier: "member" })).toBeUndefined();
	expect(held.approve({ ...ANN, principalId: "not-named" })).toBeUndefined();
	f.state.admitted = false;
	expect(held.decline(ANN)).toBe(false);
	f.state.admitted = true;
	const first = approve(held);
	f.state.withdraw.abort();
	expect((await first.run(new AbortController().signal)).status).toBe("stale");
	f.state.withdraw = new AbortController();
	const next = approve(await f.issue());
	f.state.before = async () => {
		f.state.named = async () => [];
	};
	expect((await next.run(new AbortController().signal)).status).toBe("stale");
	expect(f.effects).toHaveLength(0);
});

test("a veto, changed prepared input, or a cancelled runtime budget cannot reach the effect", async () => {
	const f = await fixture();
	const vetoed = approve(await f.issue());
	const changed = approve(await f.issue());
	const cancelled = approve(await f.issue());
	f.state.block = true;
	expect((await vetoed.run(new AbortController().signal)).status).toBe("stale");
	f.state.block = false;
	f.state.before = async (input) => {
		if (input && typeof input === "object")
			Object.assign(input, { items: ["different"] });
	};
	expect((await changed.run(new AbortController().signal)).status).toBe(
		"stale",
	);
	expect((await cancelled.run(AbortSignal.abort())).status).toBe("stopped");
	expect(f.effects).toHaveLength(0);
});

test("failure still runs result hooks and neither an error nor a lost receipt retries the effect", async () => {
	const f = await fixture();
	const approved = approve(await f.issue());
	f.state.effect = async () => {
		throw new Error("failed private-value");
	};
	expect(await approved.run(new AbortController().signal)).toMatchObject({
		status: "failed",
		result: { content: [{ type: "text", text: "failed ****" }] },
	});
	expect((await approved.run(new AbortController().signal)).status).toBe(
		"spent",
	);
	expect(f.effects).toHaveLength(1);
	expect(f.gate.approvedBy(approved.callId)).toBeUndefined();
});

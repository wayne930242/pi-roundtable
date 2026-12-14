import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Context,
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ChatSurface } from "./core/contract/surface.ts";
import type { PendingConfirmation } from "./core/domain/conversation.ts";
import type { Speaker } from "./core/identity/speakers.ts";
import type {
	ApprovalOptions,
	ApprovedBy,
	PromptScope,
	PromptWait,
} from "./core/interactions/prompts.ts";
import { definePlugin, defineTool } from "./core/plugin-api/define.ts";
import { PiAgentRuntime } from "./core/runtime/pi-agent-runtime.ts";
import { testPlugin } from "./testing.ts";

const MEMBER: Speaker = {
	id: "7",
	name: "Sam",
	tier: "member",
	principalId: "7",
};

/** The sites each `deploy` that ran deployed. */
const deployed: string[] = [];

/** Who approved each `ship` that ran. */
const shipped: (ApprovedBy | undefined)[] = [];

/** A turn that calls `ship`, held for approval by `p_ada`, then reports. */
const SHIP_TURN = () => [
	fauxAssistantMessage([fauxToolCall("ship", { to: "acme" })], {
		stopReason: "toolUse",
	}),
	fauxAssistantMessage([fauxText("Shipped.")]),
];

/** A turn that calls `deploy`, held for approval, then waits. */
const DEPLOY_TURN = () => [
	fauxAssistantMessage([fauxToolCall("deploy", { site: "docs" })], {
		stopReason: "toolUse",
	}),
	fauxAssistantMessage([fauxText("Waiting for your go-ahead.")]),
];

/** A host with a Pi runtime on a faux model, a held `deploy` tool, and a `fake` surface. */
async function heldHost(
	turns: number,
	prompts?: ChatSurface["prompts"],
	script: () => (
		| ReturnType<typeof DEPLOY_TURN>[number]
		| ((context: Context) => ReturnType<typeof DEPLOY_TURN>[number])
	)[] = DEPLOY_TURN,
): Promise<{
	harness: Awaited<ReturnType<typeof testPlugin>>;
	saved: (PendingConfirmation | undefined)[];
	done(): Promise<void>;
}> {
	const dir = mkdtempSync(join(tmpdir(), "roundtable-held-"));
	const core = createFauxCore({ provider: "faux", models: [{ id: "faux-1" }] });
	core.setResponses(Array.from({ length: turns }, script).flat());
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
	const saved: (PendingConfirmation | undefined)[] = [];
	const harness = await testPlugin(
		definePlugin({
			name: "held",
			providers: {
				runtime: (deps) =>
					new PiAgentRuntime({
						owner: {
							...deps.owner,
							pronouns: {
								subject: "they",
								object: "them",
								possessive: "their",
							},
						},
						agentDir: dir,
						dataDir: dir,
						modelRuntime,
						model: { provider: "faux", id: "faux-1" },
						thinking: "off",
						effort: { judge: async () => "off" },
						sessions: deps.sessions,
						toolTiers: deps.toolTiers,
						logger: deps.logger,
						confirmations: {
							load: (conversation) => deps.confirmations.load(conversation),
							save: async (conversation, held) => {
								saved.push(held);
								await deps.confirmations.save(conversation, held);
							},
						},
						prompts: deps.prompts,
						principalOf: async (id) =>
							id === "p_ada"
								? { id, displayName: "Ada", disabled: false }
								: undefined,
					}),
			},
			setup: () => ({
				personas: [{ kind: "helper", prompt: () => "Help the person." }],
				tools: [
					defineTool({
						name: "deploy",
						description: "Deploy a site.",
						parameters: Type.Object({ site: Type.String() }),
						minTier: "member",
						hold: ({ site }) => `deploy ${site}`,
						run: ({ site }) => {
							deployed.push(site);
							return "deployed";
						},
					}),
					defineTool({
						name: "ship",
						description: "Ship it, approved by one of the people it names.",
						parameters: Type.Object({ to: Type.String() }),
						minTier: "member",
						hold: ({ to }) => `ship to ${to}`,
						approvers: async () => ["p_ada"],
						run: (_args, turn) => {
							shipped.push(turn.approvedBy);
							return "shipped";
						},
					}),
				],
				sessionTools: [
					{
						name: "compactor",
						phase: "tools",
						snapshot: () => ({
							revision: 0,
							factory: () => (pi) => {
								pi.registerTool({
									name: "compact_session",
									label: "compact_session",
									description: "Test compactor registration.",
									parameters: Type.Object({}),
									execute: async () => {
										throw new Error("not scripted");
									},
								});
							},
						}),
					},
				],
			}),
		}),
		{
			surfaces: [
				{
					surface: "fake",
					start: async () => undefined,
					sendReply: async () => undefined,
					...(prompts ? { prompts } : {}),
				},
			],
		},
	);
	return {
		harness,
		saved,
		done: async () => {
			await harness.stop();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

test("a Pi turn's held calls carry the speaker whose turn held them, so only they and the owner approve them", async () => {
	const { harness, saved, done } = await heldHost(1);
	try {
		await harness.turns.run({
			channel: "fake:room",
			kind: "helper",
			text: "deploy the docs",
			speaker: MEMBER,
			selection: { id: "held", tools: ["deploy"], groups: [] },
		});
		expect(saved.at(-1)).toMatchObject({
			speakerId: MEMBER.id,
			principalId: MEMBER.principalId,
			calls: [{ tool: "deploy", action: "deploy docs" }],
		});
	} finally {
		await done();
	}
});

test("a turn's prompts are scoped to its speaker: escalating to the owners in a shared conversation, to no one in a private one", async () => {
	const scopes: (PromptScope | undefined)[] = [];
	const { harness, done } = await heldHost(2, (_channel, scope) => {
		scopes.push(scope);
		return {
			confirm: async () => "expired",
			ask: async () => undefined,
		};
	});
	const speaker = { ...MEMBER, principalId: "p_sam" };
	try {
		for (const visibility of ["shared", "private"] as const)
			await harness.turns.run({
				channel: `fake:${visibility}`,
				kind: "helper",
				text: "deploy the docs",
				speaker,
				interactive: true,
				conversation: { visibility },
				selection: { id: "held", tools: ["deploy"], groups: [] },
			});
		expect(scopes).toEqual([
			{
				principalId: "p_sam",
				speakerId: "7",
				tier: "member",
				escalate: "owners",
			},
			{
				principalId: "p_sam",
				speakerId: "7",
				tier: "member",
				escalate: "none",
			},
		]);
	} finally {
		await done();
	}
});

test("a call held for named approvers is asked with them, and its run sees who approved the card", async () => {
	shipped.length = 0;
	const asked: (ApprovalOptions | undefined)[] = [];
	const { harness, done } = await heldHost(
		1,
		() => ({
			confirm: async (_t, _m, _s, _tier, _wait, _details, options) => {
				asked.push(options);
				options?.approvedBy?.({
					principalId: "p_ada",
					speakerId: "9",
					name: "Ada",
				});
				return "approved";
			},
			ask: async () => undefined,
		}),
		SHIP_TURN,
	);
	try {
		await harness.turns.run({
			channel: "fake:room",
			kind: "helper",
			text: "ship to acme",
			speaker: { ...MEMBER, principalId: "p_sam" },
			interactive: true,
			conversation: { visibility: "shared" },
			selection: { id: "held", tools: ["ship"], groups: [] },
		});
		expect(asked.map((options) => options?.approvers)).toEqual([["p_ada"]]);
		expect(shipped).toEqual([
			{ principalId: "p_ada", speakerId: "9", name: "Ada" },
		]);
	} finally {
		await done();
	}
});

test("a shared conversation's approval that does not say who gave it leaves a call that names approvers held (RV-F003)", async () => {
	shipped.length = 0;
	const { harness, done } = await heldHost(
		1,
		() => ({ confirm: async () => "approved", ask: async () => undefined }),
		SHIP_TURN,
	);
	try {
		await harness.turns.run({
			channel: "fake:room",
			kind: "helper",
			text: "ship to acme",
			speaker: { ...MEMBER, principalId: "p_sam" },
			interactive: true,
			conversation: { visibility: "shared" },
			selection: { id: "held", tools: ["ship"], groups: [] },
		});
		expect(shipped).toHaveLength(0);
	} finally {
		await done();
	}
});

test("a private conversation's person who is not named is not asked, whatever the surface would answer (RV-F001)", async () => {
	shipped.length = 0;
	let asked = 0;
	const { harness, saved, done } = await heldHost(
		1,
		() => ({
			confirm: async () => {
				asked++;
				return "approved";
			},
			ask: async () => undefined,
		}),
		SHIP_TURN,
	);
	try {
		await harness.turns.run({
			channel: "fake:private",
			kind: "helper",
			text: "ship to acme",
			speaker: { ...MEMBER, principalId: "p_sam" },
			interactive: true,
			conversation: { visibility: "private" },
			selection: { id: "held", tools: ["ship"], groups: [] },
		});
		expect(asked).toBe(0);
		expect(shipped).toHaveLength(0);
		expect(saved.at(-1)?.calls[0]?.approverIds).toEqual(["p_ada"]);
	} finally {
		await done();
	}
});

test("a turn started as an approval releases a call that names approvers only for a named speaker or an owner (RV-F002)", async () => {
	shipped.length = 0;
	const { harness, saved, done } = await heldHost(3, undefined, SHIP_TURN);
	const turn = (speaker: Speaker) =>
		harness.turns.run({
			channel: "fake:room",
			kind: "helper",
			text: "yes, ship it",
			speaker,
			confirmed: true,
			conversation: { visibility: "shared" },
			selection: { id: "held", tools: ["ship"], groups: [] },
		});
	try {
		// Held, with Ada named.
		await harness.turns.run({
			channel: "fake:room",
			kind: "helper",
			text: "ship to acme",
			speaker: { ...MEMBER, principalId: "p_sam" },
			conversation: { visibility: "shared" },
			selection: { id: "held", tools: ["ship"], groups: [] },
		});
		// The requester, confirming it, does not release it.
		await turn({ ...MEMBER, principalId: "p_sam" });
		expect(shipped).toHaveLength(0);
		expect(saved.at(-1)?.calls).toHaveLength(1);
		// The named approver does, and run sees them.
		await turn({ ...MEMBER, id: "9", name: "Ada", principalId: "p_ada" });
		expect(shipped).toEqual([
			{ principalId: "p_ada", speakerId: "9", name: "Ada" },
		]);
	} finally {
		await done();
	}
});

test("a private conversation's confirming message cannot release a call that names others, as a remote MCP conversation sends it (RV-F001)", async () => {
	shipped.length = 0;
	const { harness, saved, done } = await heldHost(2, undefined, SHIP_TURN);
	const turn = (text: string, confirmed: boolean) =>
		harness.turns.run({
			channel: "fake:private",
			kind: "helper",
			text,
			speaker: { ...MEMBER, principalId: "p_sam" },
			...(confirmed ? { confirmed } : {}),
			conversation: { visibility: "private" },
			selection: { id: "held", tools: ["ship"], groups: [] },
		});
	try {
		await turn("ship to acme", false);
		await turn("yes, ship it", true);
		expect(shipped).toHaveLength(0);
		expect(saved.at(-1)?.calls[0]?.approverIds).toEqual(["p_ada"]);
	} finally {
		await done();
	}
});

test("a private conversation's person who cannot approve is told so, and a yes releases nothing (RV2-F001)", async () => {
	shipped.length = 0;
	const seen: Context[] = [];
	const { harness, saved, done } = await heldHost(2, undefined, () => [
		fauxAssistantMessage([fauxToolCall("ship", { to: "acme" })], {
			stopReason: "toolUse",
		}),
		(context) => {
			seen.push(context);
			return fauxAssistantMessage([fauxText("It needs Ada.")]);
		},
		(context) => {
			seen.push(context);
			return fauxAssistantMessage([fauxText("Understood.")]);
		},
	]);
	const turn = (text: string, confirmed: boolean) =>
		harness.turns.run({
			channel: "fake:private",
			kind: "helper",
			text,
			speaker: { ...MEMBER, principalId: "p_sam" },
			...(confirmed ? { confirmed } : {}),
			conversation: { visibility: "private" },
			selection: { id: "held", tools: ["ship"], groups: [] },
		});
	const text = (context: Context) =>
		JSON.stringify(context.messages.map((message) => message.content));
	try {
		await turn("ship to acme", false);
		const told = text(seen[0] as Context);
		expect(told).toContain("Ada");
		expect(told).toContain("an owner");
		expect(told).toContain("cannot approve it here");
		expect(told).not.toContain("p_ada");
		expect(told).not.toContain("make the same call");
		await turn("yes", true);
		expect(shipped).toHaveLength(0);
		expect(saved.at(-1)?.calls[0]?.approverIds).toEqual(["p_ada"]);
		// The yes was not an approval of anything, so the model is not told to make the call again.
		expect(text(seen[1] as Context)).not.toContain("Make each call now");
	} finally {
		await done();
	}
});

const BETH: Speaker = {
	id: "9",
	name: "Beth",
	tier: "member",
	principalId: "p_beth",
};

/**
 * A late approval by Beth waits for the identical `deploy`; `later` is a turn that makes the call
 * again. Returns whether it ran.
 */
async function lateReleaseSpentBy(
	later: Omit<
		Parameters<
			Awaited<ReturnType<typeof heldHost>>["harness"]["turns"]["run"]
		>[0],
		"channel" | "kind" | "text" | "selection"
	>,
): Promise<boolean> {
	deployed.length = 0;
	let wait: PromptWait | undefined;
	const { harness, done } = await heldHost(2, () => ({
		confirm: async (_t, _m, _s, _tier, given) => {
			wait = given;
			return "pending";
		},
		ask: async () => undefined,
	}));
	const base = {
		channel: "fake:room" as const,
		kind: "helper",
		text: "deploy the docs",
		selection: { id: "held", tools: ["deploy"], groups: [] },
	};
	try {
		await harness.turns.run({
			...base,
			speaker: BETH,
			interactive: true,
			byMessage: true,
		});
		expect(deployed).toEqual([]);
		wait?.late({
			kind: "approval",
			approved: true,
			by: "Beth",
			approvedBy: { principalId: "p_beth", speakerId: "9", name: "Beth" },
		});
		await harness.turns.run({ ...base, ...later });
		return deployed.length > 0;
	} finally {
		await done();
	}
}

test("a late release is spent in a turn its approver's message started", async () => {
	expect(
		await lateReleaseSpentBy({
			speaker: BETH,
			interactive: true,
			byMessage: true,
		}),
	).toBe(true);
});

test("handoff provenance overrides a copied message flag for late approvals", async () => {
	expect(
		await lateReleaseSpentBy({
			speaker: BETH,
			interactive: true,
			byMessage: true,
			provenance: "handoff",
		}),
	).toBe(false);
});

test("a late release is not spent in the approver's schedule turn", async () => {
	expect(await lateReleaseSpentBy({ speaker: BETH, unattended: true })).toBe(
		false,
	);
});

test("a late release is not spent in an agent-message or report turn the approver started", async () => {
	expect(await lateReleaseSpentBy({ speaker: BETH, interactive: true })).toBe(
		false,
	);
	expect(await lateReleaseSpentBy({ speaker: BETH, unattended: true })).toBe(
		false,
	);
});

test("a late release is not spent in an owner-tier error-report turn of the system principal", async () => {
	const system: Speaker = {
		id: "system",
		name: "System",
		tier: "owner",
		principalId: "system",
	};
	expect(await lateReleaseSpentBy({ speaker: system, interactive: true })).toBe(
		false,
	);
	expect(await lateReleaseSpentBy({ speaker: system, unattended: true })).toBe(
		false,
	);
});

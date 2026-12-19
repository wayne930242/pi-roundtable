import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { compileSessionPlan, type SessionTool } from "../domain/sessions.ts";
import type { Speaker, Tier } from "../identity/speakers.ts";
import { silentLogger } from "../kernel/log.ts";
import { DEFAULT_AUTONOMY } from "../modes/autonomy.ts";
import type { AutoApproval } from "../modes/conversation-modes.ts";
import { type HoldRule, holdChain } from "../plugin-api/holds.ts";
import type { ManagedCheck } from "../plugin-api/managed-approvals.ts";
import { ChannelQueue } from "../routing/channel-queue.ts";
import { PiAgentRuntime } from "../runtime/pi-agent-runtime.ts";
import { toolTiers } from "../runtime/tool-tiers.ts";
import type { ScratchDatabase } from "./fixture-database.ts";
import { ada, requester, required, sam } from "./managed-fixture.ts";
import { TEST_OWNER } from "./owner.ts";
import { memoryHeldActions } from "./plugin-stand-ins.ts";

export const owner: Speaker = {
	id: ada.identity,
	name: "Ada",
	tier: "owner",
	principalId: ada.principalId,
};
export interface Scenario {
	name: string;
	input: Parameters<typeof fauxToolCall>[1];
	tool: SessionTool;
	rules: HoldRule[];
	tier?: Tier;
	speaker?: Speaker;
}
export async function policySession(
	db: ScratchDatabase,
	cleanup: (() => void)[],
	{ name, input, tool, rules, tier = "member", speaker = owner }: Scenario,
) {
	const dir = mkdtempSync(join(tmpdir(), "policy-pi-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const core = createFauxCore({ provider: "faux", models: [{ id: "local" }] });
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const state = {
		models: 0,
		proofs: [] as string[],
		results: [] as { isError: boolean; content: unknown }[],
		judgments: 0,
		auto: [] as AutoApproval[],
		yolo: false,
		allow: [] as string[],
		card: [] as string[],
		before: () => {},
		check: (_e: ManagedCheck) => {},
		current: true,
		occasion: false,
		claim: true,
	};
	modelRuntime.registerProvider("faux", {
		api: core.api,
		apiKey: "test",
		baseUrl: "http://faux.invalid",
		streamSimple: (...args) => {
			state.models++;
			return core.streamSimple(...args);
		},
		models: [
			{
				id: "local",
				name: "local",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100000,
				maxTokens: 1000,
			},
		],
	});
	const channel = `desk:${crypto.randomUUID()}` as const;
	const queue = new ChannelQueue();
	const plan = compileSessionPlan([
		tool,
		{
			name: "last",
			phase: "mcp",
			snapshot: () => ({
				revision: 0,
				factory: () => (pi) => {
					pi.on("tool_call", () => state.before());
				},
			}),
		},
	]);
	const start = () => {
		const runtime = new PiAgentRuntime({
			owner: { ...TEST_OWNER, id: ada.principalId },
			dataDir: dir,
			agentDir: dir,
			modelRuntime,
			model: { provider: "faux", id: "local" },
			thinking: "off",
			effort: {
				judge: async () => {
					state.judgments++;
					return "off";
				},
			},
			logger: silentLogger(),
			confirmations: memoryHeldActions(),
			toolTiers: toolTiers({ [name]: tier }),
			managed: { database: () => db.sql, queue },
			modes: {
				peek: () => ({ yolo: state.yolo, longRunning: false }),
				autoApproved: (entry) => void state.auto.push(entry),
			},
			autonomy: {
				...DEFAULT_AUTONOMY,
				yolo: { allow: state.allow, card: state.card },
			},
			sessions: () => ({
				holds: holdChain(rules),
				piPackages: [],
				plan,
				seeds: [],
				prompt: [],
				persona: () => undefined,
				requiredTools: [],
				agentTools: [name],
				agentSelection: () => ({ tools: [name], groups: [] }),
			}),
		});
		const api = required(runtime.managedApprovals);
		api.adapter("desk", (a) => a === ada || a === sam);
		api.occasion("schedule", async (_tx, call, purpose) => {
			if (call.occasion?.proof !== "slot") return;
			state.proofs.push(`slot:${purpose}`);
			return { current: () => state.claim };
		});
		const producer = api.register({
			name: channel,
			version: 1,
			tools: [name],
			resolve: () => ({
				generation: "room:1",
				policy: "test:1",
				requesterPrincipalId: speaker.principalId,
				rebind: true,
			}),
			async check(_tx, call, event) {
				state.proofs.push(`source:${event.kind}`);
				state.check(event);
				if (call.channel !== channel) return;
				return {
					current: () => state.current,
					read: true,
					decide: true,
					stop: true,
					actor: event.admission === ada ? owner : requester,
				};
			},
		});
		return { runtime, api, producer };
	};
	let live = start();
	cleanup.push(() => live.runtime.dispose());
	return {
		state,
		channel,
		api: () => live.api,
		restart() {
			live.runtime.dispose();
			live = start();
		},
		async issue(handoff = false) {
			const origin = live.producer.begin({
				turnId: crypto.randomUUID(),
				proof: "request",
				...(state.occasion
					? { occasion: { kind: "schedule" as const, proof: "slot" } }
					: {}),
			});
			core.setResponses([
				fauxAssistantMessage([fauxToolCall(name, input)], {
					stopReason: "toolUse",
				}),
				(context) => {
					const last = context.messages.at(-1);
					if (last?.role === "toolResult")
						state.results.push({
							isError: last.isError,
							content: last.content,
						});
					return fauxAssistantMessage("Done.");
				},
			]);
			const result = await live.runtime.runTurn({
				channel,
				selection: { id: "test", tools: [name], groups: [] },
				speaker,
				byMessage: !handoff,
				...(handoff ? { provenance: "handoff" as const } : {}),
				text: "Do it.",
				approvalOrigin: origin,
			});
			expect(result.ok).toBe(true);
			expect(live.runtime.pendingConfirmation(channel)).toBeUndefined();
			await origin.commit();
			return live.api.list(speaker === requester ? sam : ada);
		},
		drain: () => queue.run(channel, async () => {}),
	};
}

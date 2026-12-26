import { isDeepStrictEqual } from "node:util";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ownerAttachmentDir } from "../attachments/attachment-dir.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { SessionContext } from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";
import { toolTurn } from "../plugin-api/tool-turn.ts";
import { runnerTiers } from "../runner/runner-tiers.ts";
import { withoutReplyFiles } from "../shared/reply-files.ts";
import type { ConversationSessions } from "./conversation-sessions.ts";
import {
	type ExactEvidence,
	type ExactHold,
	type ExactSource,
	exactHeld,
} from "./extensions/exact-held.ts";
import { type HoldBinding, original, policyOf } from "./managed-record.ts";
import {
	activeSelection,
	type ManagedTools,
	type RegisteredSource,
} from "./managed-tools.ts";
import { PromptSlot } from "./prompt-slot.ts";
import type { RunningTurn } from "./running-turn.ts";
import {
	type ChannelSession,
	type PiAgentRuntimeOptions,
	revisionsKey,
	skillsKey,
} from "./runtime-types.ts";
import type { SessionFactory } from "./session-factory.ts";
import { recordedScope, sameScope } from "./session-scope.ts";
import type { ToolTiers } from "./tool-tiers.ts";
import { turnLimits } from "./turn-limits.ts";
import { turnTools } from "./turn-tools.ts";

export interface SessionOwner {
	options: PiAgentRuntimeOptions;
	sessions: ConversationSessions;
	factory: SessionFactory;
	tiers: ToolTiers;
	turns: Map<ChannelKey, RunningTurn>;
}

export interface Invocation {
	binding: HoldBinding;
	source: RegisteredSource;
	actor: Speaker;
	invocationId: string;
	prompt?: string;
	signal: AbortSignal;
	current(): boolean;
	claim(): Promise<boolean>;
}

/** Admission never activates tools, borrows a live turn's speaker or starts a model.
 * Rebinding requires the original, still-current Pi history, not just a stored input. */
export class ManagedSessions {
	readonly #owner: SessionOwner;
	readonly #tools: ManagedTools;
	constructor(owner: SessionOwner, tools: ManagedTools) {
		this.#owner = owner;
		this.#tools = tools;
	}

	/** Capture the actual conversation gate, not the active turn's speaker or a
	 * visibility-filtered batch. A reset invalidates every borrower of that gate. */
	async legacyFence(binding: HoldBinding, actor?: Speaker) {
		const { sessions, factory } = this.#owner;
		const { call } = binding.payload;
		const { session, agent, tool, input, speaker } = call;
		const runner = factory.runnerFor(
			agent,
			call.kind,
			agent?.home ?? call.channel,
		);
		const gate = await sessions.gate(session, !!agent, runner);
		return () =>
			sessions.ownsGate(session, gate, runner) &&
			!gate.reservedForAnother(tool, input, speaker) &&
			(!actor || !gate.reservedForAnother(tool, input, actor));
	}

	#selected(cs: ChannelSession, binding: HoldBinding) {
		const { factory, tiers, options } = this.#owner;
		const {
			call,
			registration,
			registrationVersion,
			holdRules,
			campaign,
			source,
		} = binding.payload;
		if (campaign && !this.#tools.settled(source, cs, campaign)) return;
		const owner = this.#tools.registration(call.tool);
		if (
			!owner ||
			owner.version !== registrationVersion ||
			!isDeepStrictEqual(owner.rules, holdRules) ||
			cs.managed?.installations.path(cs.session, call.tool, owner) !==
				registration
		)
			return;
		const runner = factory.runnerFor(
			call.agent,
			call.kind,
			call.agent?.home ?? call.channel,
		);
		const withheld =
			!!call.agent &&
			options.agents?.memory === "owners" &&
			call.speaker.tier !== "owner";
		if (
			cs.runner?.conversation !== runner?.conversation ||
			cs.revisions !== revisionsKey(factory.plan) ||
			cs.skills !== skillsKey(factory.skillsOf(call.agent)) ||
			!sameScope(cs.conversation, call.conversation)
		)
			return;
		const selected = turnTools(
			{
				selected: factory.toolsFor(call.selection, !!runner, cs.hasWorkspace),
				held: [],
				tier: call.speaker.tier,
				withheld,
			},
			runner ? runnerTiers(tiers, runner.settings.minTier) : tiers,
		);
		const registered = new Set(
			cs.session.getAllTools().map((tool) => tool.name),
		);
		const offered = selected.filter((name) => registered.has(name));
		if (
			!offered.includes(call.tool) ||
			!isDeepStrictEqual(offered, binding.payload.selected)
		)
			return;
		return { withheld, selected: offered };
	}

	async #lookup(binding: HoldBinding, purpose: "inspect" | "invoke") {
		const { payload: p } = binding;
		const { call } = p;
		const { factory, sessions, options } = this.#owner;
		if (options.stopping?.() || options.draining?.()) return;
		if (!call.agent && options.conversationOf) {
			const now = await options.conversationOf(call.session);
			if (now && !sameScope(now, call.conversation)) return;
		}
		const history = SessionManager.continueRecent(
			factory.cwd(call.agent),
			factory.sessionDir(call.session),
		);
		const recorded = recordedScope(history);
		if (
			history.getSessionId() !== p.sessionId ||
			!recorded ||
			!sameScope(recorded, call.conversation)
		)
			return;
		const { agent } = call;
		const runner = factory.runnerFor(
			agent,
			call.kind,
			agent?.home ?? call.channel,
		);
		const gate = await sessions.gate(call.session, !!agent, runner);
		// Pi cleans up provider resources by session ID. Give a temporary task
		// inspector its own ID, but verify the call against the actual history.
		const inspecting = agent?.task && purpose === "inspect";
		const cs = agent?.task
			? await factory.create(
					agent.home,
					inspecting ? SessionManager.inMemory(factory.cwd(agent)) : history,
					gate,
					new PromptSlot(),
					ownerAttachmentDir(options.dataDir, call.channel),
					agent,
					call.kind,
					call.conversation,
				)
			: await sessions.session(call.session, call);
		const dispose = async () => {
			if (agent?.task) await cs.dispose();
		};
		let borrowed = false;
		try {
			const scope = this.#selected(cs, binding);
			if (!scope || !cs.managed) return;
			const assistant = original(cs, p, inspecting ? history : undefined);
			if (!assistant) return;
			borrowed = true;
			return {
				cs,
				gate,
				port: cs.managed,
				assistant,
				...scope,
				[Symbol.asyncDispose]: dispose,
			};
		} finally {
			if (!borrowed) await dispose();
		}
	}

	async inspect(
		binding: HoldBinding,
		signal?: AbortSignal,
		purpose: "live" | "receipt" = "live",
	): Promise<ExactEvidence["policy"] | undefined> {
		await using found = await this.#lookup(binding, "inspect");
		if (!found) return;
		const { gate, port } = found;
		const {
			payload: { call, policy },
		} = binding;
		const context: SessionContext = {
			...port.context,
			speaker: () => structuredClone(call.speaker),
			origin: () => call.origin,
			provenance: () => call.provenance,
			helperHandoff: () => call.helperHandoff,
			byMessage: () => false,
			messageSource: () => undefined,
			client: () => undefined,
		};
		const actual = await gate.inspectExact(
			call.tool,
			structuredClone(call.input),
			{
				signal,
				holdRules: binding.payload.holdRules,
				toolTurn: (lookup) => toolTurn(context, lookup),
			},
			purpose,
		);
		if (
			actual &&
			policyOf(actual) === policy &&
			this.#selected(found.cs, binding)
		)
			return actual;
	}

	/** Called only in the session queue, after the decision transaction has committed. */
	async invoke(invocation: Invocation) {
		const {
			source,
			binding,
			signal,
			actor,
			invocationId,
			current,
			claim,
			prompt,
		} = invocation;
		const p = binding.payload;
		const { call } = p;
		const { options, turns } = this.#owner;
		const stale = { status: "stale" } as const;
		await using found = await this.#lookup(binding, "invoke");
		if (!found || !current()) return stale;
		const { cs, port, assistant, gate, withheld, selected } = found;
		const key = call.session;
		if (turns.has(key) || port.find || cs.session.isStreaming) return stale;
		const abort = new AbortController();
		const limits = turnLimits(
			options,
			new PromptSlot(),
			call.channel,
			() => abort.abort(),
			p.timeLimitMs,
		);
		const cancellation = AbortSignal.any([signal, abort.signal]);
		const turn: RunningTurn = {
			channel: call.channel,
			speaker: structuredClone(call.speaker),
			tier: call.speaker.tier,
			withheld,
			messageSource: false,
			provenance: call.provenance,
			helperHandoff: call.helperHandoff,
			origin: call.origin,
		};
		const before = cs.tools;
		const active = cs.session.getActiveToolNames();
		let held: ExactHold | undefined;
		const valid = () =>
			turns.get(key) === turn &&
			!cancellation.aborted &&
			!options.stopping?.() &&
			!options.draining?.() &&
			current() &&
			activeSelection(cs.session, selected) &&
			!!this.#selected(cs, binding);
		const exact: ExactSource = {
			tool: call.tool,
			registration: p.registration,
			holdRules: p.holdRules,
			context: port.context,
			session: () => cs.session,
			invocationId,
			resolve: () => {
				const proof = source.resolve(structuredClone(call));
				return proof && isDeepStrictEqual(proof, p.proof)
					? {
							...proof,
							selection: call.selection.id,
							expiresAt: binding.expiresAt,
							prompt,
						}
					: undefined;
			},
			admits: (person) => isDeepStrictEqual(person, actor) && valid(),
			observe: (event) => {
				limits.observe(event);
				if (event.type !== "tool_execution_update")
					options.logger.info(
						{ channel: key, tool: call.tool, invocationId, event: event.type },
						"managed approval invocation",
					);
			},
			capture: (hold, _, evidence) => {
				if (policyOf(evidence.policy) === p.policy) held = hold;
			},
			beforeEffect: claim,
		};
		try {
			turns.set(key, turn);
			cs.tools = selected;
			cs.session.setActiveToolsByName([...selected]);
			port.find = (tool) => (tool === call.tool ? exact : undefined);
			await exactHeld(
				gate,
				exact,
				{
					type: "tool_call",
					toolName: call.tool,
					toolCallId: p.callId,
					input: structuredClone(call.input),
				},
				cancellation,
				assistant,
			);
			const dispatch = held?.approve(actor);
			if (!dispatch || !valid()) return stale;
			return await withoutReplyFiles(() => dispatch.run(cancellation));
		} finally {
			limits.budget.cancel();
			port.find = undefined;
			turns.delete(key);
			cs.tools = before;
			cs.session.setActiveToolsByName(active);
		}
	}
}

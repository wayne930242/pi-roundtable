import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import {
	type AssistantMessage,
	type ToolCall,
	validateToolArguments,
} from "@earendil-works/pi-ai";
import type {
	AgentSession,
	AgentSessionEvent,
	AgentToolResult,
	ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import type { SessionContext } from "../../domain/sessions.ts";
import { type Speaker, tierAtLeast } from "../../identity/speakers.ts";
import { toolTurn } from "../../plugin-api/tool-turn.ts";
import { toolError } from "../../shared/tool-result.ts";
import { InvalidOperation } from "../approval-record.ts";
import type { ConfirmationGate } from "./confirmation-gate.ts";
import { type OriginalCalls, prepareAuto } from "./exact-auto.ts";
import { exactExecution } from "./exact-conditions.ts";
import {
	type ExactHold,
	type ExactResult,
	exactDecision,
} from "./exact-decision.ts";
import { approverOf } from "./gate-refusals.ts";
import { CONFIRMATION_TTL_MS, mayApproveNamed } from "./held-calls.ts";

export type { ExactHold };

type ToolEvent = Extract<
	AgentSessionEvent,
	{ type: `tool_execution_${string}` }
>;

interface Binding {
	/** Versioned effective destination and provider, not their display names. */
	target: string;
	provider: string;
	/** Source session, definition, runner and policy generation. */
	generation: string;
	selection: string;
	/** Opt in only with independent, live source proof of the original requester's principal. */
	requesterPrincipalId?: string;
	/** Only for a native decision on this very prompt. */
	prompt?: string;
	expiresAt?: number;
}

/** Internal, opt-in only. The source owns the session queue, live access checks and Stop admission. */
export interface ExactSource {
	readonly tool: string;
	readonly registration: string;
	readonly holdRules?: readonly string[];
	readonly context: SessionContext;
	session(): AgentSession;
	/** Re-resolve from authoritative state. No binding means no actionable hold. */
	resolve(input: Readonly<Record<string, unknown>>): Binding | undefined;
	/** Must prove live identity, origin read/decision rights, requester and batch eligibility. */
	admits(actor: Speaker, binding: Readonly<Binding>): boolean;
	/** Feed the same progress, audit and limit observers as the owning runtime. */
	observe(event: ToolEvent): void;
	/** Stage until the originating turn commits. Do not persist or serialize the handle. */
	capture(
		hold: ExactHold,
		binding: Readonly<Binding>,
		evidence: ExactEvidence,
	): void | Promise<void>;
	/** Only the managed queue may attach the ticket's invocation and claim barrier. */
	invocationId?: string;
	beforeEffect?(): Promise<boolean>;
	/** A successfully inspected call with no hold may run normally on its originating turn. */
	original?: OriginalCalls;
	/** Final reservation fence after asynchronous original-turn policy checks. */
	available?(input: ExactEvidence["input"]): Promise<boolean>;
	/** Only a live originating turn may authorize an automatic effect. */
	auto?(input: ExactEvidence["input"]): Promise<(() => boolean) | undefined>;
}

export interface ExactEvidence {
	policy: Policy;
	assistant: AssistantMessage;
	call: ToolCall;
	input: Record<string, unknown>;
}

type Policy = NonNullable<
	Awaited<ReturnType<ConfirmationGate["inspectExact"]>>
>;
type Registered = AgentSession["agent"]["state"]["tools"][number];

function snapshot(context: SessionContext) {
	return structuredClone({
		kind: context.kind,
		home: context.homeChannel,
		channel: context.turnChannel,
		agent: context.agent,
		conversation: context.conversation,
		speaker: context.speaker(),
		provenance: context.provenance?.(),
		helperHandoff: context.helperHandoff?.(),
		origin: context.origin?.(),
		memory: context.memory,
		workspace: context.workspace?.workspace,
		scratch: context.workspace?.scratchDir,
		attachments: context.attachmentDir,
	});
}

function active(source: ExactSource, session: AgentSession) {
	const info = session
		.getAllTools()
		.find((entry) => entry.name === source.tool);
	if (!info || info.sourceInfo.path !== source.registration) return;
	return session.agent.state.tools.find((entry) => entry.name === source.tool);
}

function rules({ supersede, onDeclined, ...data }: Policy) {
	return structuredClone(data);
}

/** Only the replay's own gate event may complete this check. It confers no execution grant. */
interface Review {
	source: ExactSource;
	id: string;
	args: Record<string, unknown>;
	heldInput: Record<string, unknown>;
	signal: AbortSignal;
	inspect?: () => Promise<Policy | undefined>;
}
const reviewing = new AsyncLocalStorage<Review>();
const blocked = {
	block: true,
	reason: "The held operation is unavailable. It did not run.",
};

/** Called by the session gate in place of legacy text release for this source alone. */
export async function exactHeld(
	gate: ConfirmationGate,
	source: ExactSource,
	event: ToolCallEvent,
	signal?: AbortSignal,
	restoredAssistant?: AssistantMessage,
) {
	const review = reviewing.getStore();
	const stop = review?.signal ?? signal;
	const input = event.input as Record<string, unknown>;
	const { toolName } = event;
	const blockedHere = () =>
		stop?.aborted ||
		// The original turn cannot borrow a previous batch. An exact queue
		// invocation, unlike a handoff, already owns its independent ticket.
		(!source.invocationId && gate.blocksHandoff(toolName, input)) ||
		gate.reservedForAnother(toolName, input, source.context.speaker());
	if (event.parentToolCallId || toolName !== source.tool || blockedHere())
		return blocked;
	let unheld = false;
	const inspect = () =>
		gate.inspectExact(toolName, structuredClone(input), {
			holdRules: source.holdRules,
			unheld: () => {
				unheld = true;
			},
			signal: stop,
			toolTurn: (lookup) => toolTurn(source.context, lookup),
		});
	if (review) {
		if (
			review.source !== source ||
			review.inspect ||
			event.toolCallId !== review.id ||
			input !== review.args ||
			!isDeepStrictEqual(input, review.heldInput)
		)
			return blocked;
		// Defer the fresh policy lookup until every later tool_call hook has returned.
		review.inspect = inspect;
		return undefined;
	}
	const allowUnheld = () => {
		if (!source.original || restoredAssistant || !unheld || blockedHere())
			return blocked;
		source.original.prepare(toolName, event.toolCallId, input, async (run) => {
			unheld = false;
			await inspect();
			if (
				!unheld ||
				(source.available && !(await source.available(input))) ||
				blockedHere()
			)
				throw new InvalidOperation();
			return run();
		});
		return undefined;
	};
	const session = source.session();
	const registered = active(source, session);
	const assistant =
		restoredAssistant ??
		session.messages.findLast(
			(message): message is AssistantMessage => message.role === "assistant",
		);
	const calls = assistant?.content.filter(
		(part): part is ToolCall =>
			part.type === "toolCall" && part.id === event.toolCallId,
	);
	const call = calls?.[0];
	if (
		!registered ||
		!assistant ||
		!call ||
		calls?.length !== 1 ||
		call.name !== source.tool
	) {
		if (source.original && !restoredAssistant) await inspect();
		return allowUnheld();
	}
	const origin = structuredClone({ assistant, call, input });
	const sessionId = session.sessionId;
	const { execute, prepareArguments } = registered;
	const ctx = source.context;
	const scope = snapshot(ctx);
	const files = ctx.workspace?.files;
	const client = ctx.client?.();
	let binding: Binding | undefined;
	try {
		binding = source.resolve(structuredClone(input));
	} catch {
		// No binding can authorize a hold; an independently unheld call needs none.
	}
	const policy = await inspect();
	if (unheld) return allowUnheld();
	if (
		!scope.speaker ||
		!binding?.target ||
		!binding.provider ||
		!binding.generation ||
		!binding.selection
	)
		return blocked;
	const bound = Object.freeze({ ...binding });
	const expiresAt = Math.min(
		Date.now() + CONFIRMATION_TTL_MS,
		bound.expiresAt ?? Infinity,
	);
	const current = () =>
		Date.now() < expiresAt &&
		!gate.reservedForAnother(toolName, origin.input, scope.speaker) &&
		source.session() === session &&
		session.sessionId === sessionId &&
		active(source, session) === registered &&
		registered.execute === execute &&
		registered.prepareArguments === prepareArguments &&
		isDeepStrictEqual(bound, source.resolve(structuredClone(origin.input))) &&
		ctx.workspace?.files === files &&
		ctx.client?.() === client &&
		isDeepStrictEqual(scope, snapshot(ctx));
	if (
		!policy ||
		stop?.aborted ||
		!current() ||
		(policy.speakerOnly &&
			(!bound.requesterPrincipalId?.trim() ||
				bound.requesterPrincipalId !== scope.speaker.principalId)) ||
		!tierAtLeast(scope.speaker.tier, policy.toolTier)
	)
		return blocked;
	const expected = rules(policy);
	if (
		!restoredAssistant &&
		source.auto &&
		prepareAuto(
			gate,
			source,
			input,
			{ ...origin, policy },
			bound,
			() => !stop?.aborted && current(),
			(fresh) => isDeepStrictEqual(expected, rules(fresh)),
			inspect,
		)
	)
		return undefined;
	const admits = (actor: Speaker) =>
		!gate.reservedForAnother(toolName, origin.input, scope.speaker) &&
		!gate.reservedForAnother(toolName, origin.input, actor) &&
		(!expected.speakerOnly ||
			actor.principalId === bound.requesterPrincipalId) &&
		tierAtLeast(actor.tier, expected.minTier) &&
		mayApproveNamed(actor, {
			approverIds: expected.approvers ? [...expected.approvers] : undefined,
		}) &&
		(scope.conversation.visibility !== "private" ||
			actor.principalId === scope.conversation.principalId) &&
		source.admits(actor, bound) === true;
	const hold = exactDecision({
		invocationId: source.invocationId,
		expiresAt,
		supersede: policy.supersede,
		onDeclined: policy.onDeclined,
		admits: (actor) =>
			admits(actor) &&
			isDeepStrictEqual(bound, source.resolve(structuredClone(origin.input))),
		invoke: (actor, id, signal) =>
			invoke({
				gate,
				source,
				session,
				registered,
				actor,
				id,
				signal,
				origin,
				expected,
				bound,
				valid: () =>
					!session.isStreaming &&
					!policy.supersede?.aborted &&
					admits(actor) &&
					current() &&
					ctx.byMessage?.() === false &&
					!ctx.messageSource?.() &&
					!signal.aborted,
			}),
	});
	await source.capture(hold, bound, { ...origin, policy });
	return {
		block: true,
		reason:
			"Waiting for a decision on this operation. It did not run. Do not retry it.",
	};
}

interface Invocation {
	gate: ConfirmationGate;
	source: ExactSource;
	session: AgentSession;
	registered: Registered;
	actor: Speaker;
	id: string;
	signal: AbortSignal;
	origin: {
		assistant: AssistantMessage;
		call: ToolCall;
		input: Record<string, unknown>;
	};
	expected: ReturnType<typeof rules>;
	bound: Binding;
	valid(): boolean;
}

/** Use the active Pi executor and both installed session hooks, without prompting or adding messages. */
async function invoke(invocation: Invocation): Promise<ExactResult> {
	const { session, source, id, origin } = invocation;
	const emit = async (event: ToolEvent) => {
		await session.extensionRunner.emit(event);
		source.observe(event);
	};
	const call = { toolCallId: id, toolName: origin.call.name };
	const args = structuredClone(origin.call.arguments);
	if (!invocation.valid()) return { status: "stale" };
	let outcome: ExactResult = { status: "unknown" };
	try {
		await emit({ type: "tool_execution_start", ...call, args });
		outcome = await execute(invocation, (partialResult) =>
			emit({ type: "tool_execution_update", ...call, args, partialResult }),
		);
		return outcome;
	} finally {
		await emit({
			type: "tool_execution_end",
			...call,
			isError: outcome.status !== "succeeded",
			result:
				"result" in outcome
					? outcome.result
					: toolError(
							outcome.status === "unknown"
								? "The outcome of the operation is unknown."
								: blocked.reason,
						),
		});
	}
}

async function execute(
	invocation: Invocation,
	update: (result: AgentToolResult<unknown>) => Promise<void>,
): Promise<ExactResult> {
	const {
		gate,
		source,
		session,
		registered,
		actor,
		id,
		signal,
		origin,
		expected,
		bound,
		valid,
	} = invocation;
	const { agent } = session;
	const stale = { status: "stale" } as const;
	const before = agent.beforeToolCall;
	const after = agent.afterToolCall;
	if (!before || !after || !valid()) return stale;
	const toolCall = { ...structuredClone(origin.call), id };
	let args: Record<string, unknown>;
	try {
		args = validateToolArguments(registered, {
			...toolCall,
			arguments: registered.prepareArguments
				? registered.prepareArguments(toolCall.arguments)
				: toolCall.arguments,
		});
	} catch {
		return stale;
	}
	// The held input includes in-place normalization by handlers before the gate.
	const hook = {
		assistantMessage: origin.assistant,
		toolCall,
		args,
		context: { messages: agent.state.messages, tools: agent.state.tools },
	};
	const review: Review = { source, id, args, heldInput: origin.input, signal };
	const decision = await reviewing.run(review, () => before(hook, signal));
	if (
		decision?.block ||
		!review.inspect ||
		!valid() ||
		!isDeepStrictEqual(args, origin.input)
	)
		return stale;
	const matches = (policy: Policy | undefined) =>
		policy &&
		!policy.supersede?.aborted &&
		isDeepStrictEqual(expected, rules(policy)) &&
		isDeepStrictEqual(args, origin.input) &&
		valid();
	const inspect = review.inspect;
	const checked = await inspect();
	if (!checked || !matches(checked)) return stale;
	if (source.beforeEffect) {
		// The claim and source locks may have waited behind a change to a named
		// approver. Do not consume a grant on the strength of a pre-claim lookup.
		if (
			!(await source.beforeEffect()) ||
			!valid() ||
			checked.supersede?.aborted
		)
			return stale;
		if (!matches(await review.inspect()) || checked.supersede?.aborted)
			return stale;
	}
	let result: AgentToolResult<unknown>;
	const updates: Promise<void>[] = [];
	let accepting = true;
	try {
		const input = structuredClone(origin.input);
		const grant = { by: approverOf(actor), prompt: bound.prompt };
		const run = () =>
			registered.execute(id, input, signal, (partial) => {
				if (accepting) updates.push(update(partial));
			});
		result = await exactExecution(
			input,
			toolCall,
			bound,
			checked.conditions,
			() => !!matches(checked),
			async () => !!matches(await inspect()) && !checked.supersede?.aborted,
			() => gate.withinGrant(id, grant, run),
		);
	} catch (error) {
		result = toolError(error instanceof Error ? error.message : String(error));
	} finally {
		accepting = false;
		await Promise.allSettled(updates);
	}
	const changed = await after(
		{ ...hook, result, isError: result.isError === true },
		signal,
	);
	if (changed) {
		result = {
			content: changed.content ?? result.content,
			details: changed.details ?? result.details,
			structuredContent:
				changed.structuredContent ??
				(changed.content ? undefined : result.structuredContent),
			usage: changed.usage ?? result.usage,
			terminate: changed.terminate ?? result.terminate,
			isError: changed.isError ?? result.isError,
		};
	}
	return { status: result.isError ? "failed" : "succeeded", result };
}

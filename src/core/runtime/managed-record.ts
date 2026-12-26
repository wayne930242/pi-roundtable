import { isDeepStrictEqual } from "node:util";
import {
	type AssistantMessage,
	type ToolCall,
	validateToolArguments,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import Value from "typebox/value";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import {
	type Speaker,
	TIERS,
	type Tier,
	tierAtLeast,
} from "../identity/speakers.ts";
import type {
	ManagedAccess,
	ManagedBinding,
	ManagedCall,
	ManagedCard,
	ManagedGrace,
} from "../plugin-api/managed-approvals.ts";
import {
	type Binding,
	InvalidOperation,
	type Operation,
	type OperationSource,
} from "./approval-record.ts";
import {
	approvalCardSized,
	approvalDetailsSized,
} from "./extensions/approval-card.ts";
import type { ExactEvidence } from "./extensions/exact-held.ts";
import { canonicalJson, mayApproveNamed } from "./extensions/held-calls.ts";
import type { RegisteredSource } from "./managed-tools.ts";
import type { ChannelSession } from "./runtime-types.ts";

const closed = { additionalProperties: false };
const name = Type.String({ pattern: "\\S" });
const channel = Type.String({ pattern: "^.+:.+$" });
const tier = Type.Union(TIERS.map((t) => Type.Literal(t)));
const speaker = Type.Object(
	{ id: name, principalId: name, name: Type.String(), tier },
	closed,
);
const agent = Type.Object(
	{
		name,
		home: channel,
		session: channel,
		group: Type.Optional(name),
		task: Type.Optional(
			Type.Object({ taskId: name, conversationId: name }, closed),
		),
	},
	closed,
);
const schema = Type.Object(
	{
		source: name,
		version: Type.Integer({ minimum: 1 }),
		call: Type.Object(
			{
				turnId: name,
				proof: name,
				occurrence: name,
				occasion: Type.Optional(
					Type.Object(
						{
							kind: Type.Union([
								Type.Literal("schedule"),
								Type.Literal("standing"),
							]),
							proof: name,
						},
						closed,
					),
				),
				session: channel,
				channel,
				speaker,
				kind: name,
				agent: Type.Optional(agent),
				conversation: Type.Union([
					Type.Object({ visibility: Type.Literal("shared") }, closed),
					Type.Object(
						{ visibility: Type.Literal("private"), principalId: name },
						closed,
					),
				]),
				origin: Type.Optional(name),
				provenance: Type.Optional(Type.Literal("handoff")),
				helperHandoff: Type.Optional(Type.Literal(true)),
				selection: Type.Object(
					{ id: name, groups: Type.Array(name), tools: Type.Array(name) },
					closed,
				),
				tool: name,
				input: Type.Object({}),
			},
			closed,
		),
		proof: Type.Object(
			{
				generation: name,
				policy: name,
				requesterPrincipalId: name,
				provider: name,
				target: name,
				rebind: Type.Boolean(),
				expiresAt: Type.Optional(Type.Integer({ minimum: 1 })),
			},
			closed,
		),
		entry: name,
		timeLimitMs: Type.Optional(Type.Number({ minimum: 0 })),
		sessionId: name,
		callId: name,
		args: name,
		prepared: name,
		context: name,
		registration: name,
		registrationVersion: Type.Integer({ minimum: 1 }),
		holdRules: Type.Array(name, { minItems: 1, uniqueItems: true }),
		selected: Type.Array(name),
		campaign: Type.Optional(name),
		policy: name,
		minTier: tier,
		message: name,
		copy: Type.Optional(
			Type.Object({ label: Type.Optional(Type.String()), text: name }, closed),
		),
		prompt: Type.Optional(name),
	},
	closed,
);

export interface ManagedPayload {
	source: string;
	version: number;
	call: ManagedCall;
	proof: ManagedBinding;
	entry: string;
	timeLimitMs?: number;
	sessionId: string;
	callId: string;
	args: string;
	prepared: string;
	context: string;
	registration: string;
	registrationVersion: number;
	holdRules: readonly string[];
	selected: readonly string[];
	campaign?: string;
	policy: string;
	minTier: Tier;
	message: string;
	copy?: { label?: string; text: string };
	prompt?: string;
}
export type RecordOfCall = Operation<ManagedPayload>;
export type HoldBinding = Binding<ManagedPayload>;
export const managedSource: OperationSource<ManagedPayload> = {
	name: "pi.registered",
	version: 3,
	accepts: (value): value is ManagedPayload => Value.Check(schema, value),
};
export function policyOf(policy: ExactEvidence["policy"]) {
	const { supersede, onDeclined, ...data } = policy;
	return canonicalJson({
		...data,
		withdraw: !!supersede,
		decline: !!onDeclined,
	});
}

/** Match the installed registration and both sides of argument preparation. A message
 * entry is evidence of the original call, never a way to create one. */
function prepared(cs: ChannelSession, call: ToolCall) {
	const tool = cs.session.getToolDefinition(call.name);
	if (!tool) throw new InvalidOperation();
	const args = structuredClone(call.arguments);
	const input = tool.prepareArguments ? tool.prepareArguments(args) : args;
	if (
		!input ||
		typeof input !== "object" ||
		Array.isArray(input) ||
		!isDeepStrictEqual(input, JSON.parse(canonicalJson(input)))
	)
		throw new InvalidOperation();
	return canonicalJson(
		validateToolArguments(tool, {
			...call,
			arguments: input as ToolCall["arguments"],
		}),
	);
}
export function sessionStamp(
	cs: ChannelSession,
	revisions = cs.revisions,
	campaign?: string,
) {
	const ctx = cs.managed?.context;
	if (!ctx) throw new InvalidOperation();
	return canonicalJson({
		kind: ctx.kind,
		home: ctx.homeChannel,
		channel: ctx.turnChannel,
		agent: ctx.agent,
		workspace: ctx.workspace?.workspace,
		scratch: ctx.workspace?.scratchDir,
		attachments: ctx.attachmentDir,
		runner: cs.runner?.conversation,
		revisions,
		...(campaign && { campaign }),
		skills: cs.skills,
	});
}
export function original(
	cs: ChannelSession,
	p: ManagedPayload,
	history = cs.session.sessionManager,
): AssistantMessage | undefined {
	if (
		history.getSessionId() !== p.sessionId ||
		sessionStamp(cs, cs.revisions, p.campaign) !== p.context ||
		!cs.session
			.getAllTools()
			.some(
				(t) => t.name === p.call.tool && t.sourceInfo.path === p.registration,
			)
	)
		return;
	const entry = history.getBranch().find((e) => e.id === p.entry);
	if (entry?.type !== "message" || entry.message.role !== "assistant") return;
	const call = entry.message.content.find(
		(part): part is ToolCall =>
			part.type === "toolCall" && part.id === p.callId,
	);
	if (
		!call ||
		call.name !== p.call.tool ||
		canonicalJson(call.arguments) !== p.args ||
		prepared(cs, call) !== p.prepared
	)
		return;
	return entry.message;
}

export function managedPresentation(
	call: ManagedCall,
	cs: ChannelSession,
	policy: ExactEvidence["policy"],
) {
	const detail = {
		tool: call.tool,
		input: canonicalJson(call.input),
		action: policy.action,
	};
	const parameters = cs.session.getToolDefinition(call.tool)?.parameters;
	return {
		message: approvalCardSized(detail, () => undefined, {}, parameters),
		details: approvalDetailsSized(detail, () => undefined, policy.copy),
		speakerOnly: policy.speakerOnly === true,
		...(policy.approvers && { approvers: [...policy.approvers] }),
	};
}

export function captureBinding(
	source: RegisteredSource,
	call: ManagedCall,
	proof: ManagedBinding,
	cs: ChannelSession,
	evidence: ExactEvidence,
	heldAt: number,
	expiresAt: number,
	grace?: ManagedGrace,
	timeLimitMs?: number,
): HoldBinding {
	const entry = cs.session.sessionManager
		.getBranch()
		.findLast((e) => e.type === "message" && e.message.role === "assistant");
	const { policy } = evidence;
	if (
		entry?.type !== "message" ||
		!isDeepStrictEqual(entry.message, evidence.assistant) ||
		!isDeepStrictEqual(evidence.input, call.input) ||
		!isDeepStrictEqual(proof, source.resolve(structuredClone(call)))
	)
		throw new InvalidOperation();
	const expected = source.registration(call.tool);
	const registration =
		expected && cs.managed?.installations.path(cs.session, call.tool, expected);
	if (!expected || !registration || !cs.tools.includes(call.tool))
		throw new InvalidOperation();
	const { message } = managedPresentation(call, cs, policy);
	if (message.length > 32_000 || (policy.copy?.text.length ?? 0) > 20_000)
		throw new InvalidOperation();
	const payload: ManagedPayload = {
		source: source.name,
		version: source.version,
		call,
		proof,
		entry: entry.id,
		...(timeLimitMs === undefined ? {} : { timeLimitMs }),
		sessionId: cs.session.sessionId,
		callId: evidence.call.id,
		args: canonicalJson(evidence.call.arguments),
		prepared: prepared(cs, evidence.call),
		context: sessionStamp(cs),
		registration,
		registrationVersion: expected.version,
		holdRules: expected.rules,
		selected: [...cs.tools],
		policy: policyOf(policy),
		minTier: policy.minTier,
		message,
		...(policy.copy ? { copy: policy.copy } : {}),
		...(grace ? { prompt: grace.prompt } : {}),
	};
	if (!original(cs, payload)) throw new InvalidOperation();
	// Validate the actual call first. Only its continuation sees the settled plan.
	const campaign = source.campaign?.capture(cs, call);
	if (campaign) {
		payload.campaign = campaign.stamp;
		payload.context = sessionStamp(cs, campaign.revisions, campaign.stamp);
		payload.selected = campaign.selected;
	}
	return {
		origin: {
			channel: call.channel,
			turn: call.turnId,
			presenter: call.agent?.name ?? call.kind,
			requester: proof.requesterPrincipalId,
			speaker: call.speaker.id,
		},
		scope: { id: call.session, generation: proof.generation },
		target: { id: proof.target, generation: proof.provider },
		audience: {
			policy: proof.policy,
			speakerOnly: policy.speakerOnly === true,
			approverIds: policy.approvers ? [...policy.approvers] : null,
		},
		payload,
		heldAt,
		expiresAt: Math.min(expiresAt, grace?.expiresAt ?? Infinity),
	};
}

export function human(binding: HoldBinding, access: ManagedAccess) {
	const { actor } = access;
	const { conversation } = binding.payload.call;
	return actor?.principalId?.trim() &&
		actor.id?.trim() &&
		actor.principalId !== SYSTEM_PRINCIPAL &&
		TIERS.includes(actor.tier) &&
		access.read === true &&
		(conversation.visibility !== "private" ||
			actor.principalId === conversation.principalId)
		? actor
		: undefined;
}
export function mayDecide(
	binding: HoldBinding,
	actor: Speaker,
	access: ManagedAccess,
) {
	const { audience, origin, payload } = binding;
	return (
		access.decide === true &&
		tierAtLeast(actor.tier, payload.minTier) &&
		(!audience.speakerOnly || actor.principalId === origin.requester) &&
		(audience.approverIds === null
			? actor.principalId === origin.requester || actor.tier === "owner"
			: mayApproveNamed(actor, { approverIds: audience.approverIds }))
	);
}

export function present(op: RecordOfCall, offerStop: boolean): ManagedCard {
	const {
		key: { ref, generation, controlId },
		binding: { heldAt, expiresAt, origin, payload },
		phase,
		decision,
		stop,
	} = op;
	return {
		ref,
		generation,
		source: payload.source,
		presenter: origin.presenter,
		requester: payload.call.speaker.name,
		message: payload.message,
		heldAt,
		expiresAt,
		phase,
		...(payload.prompt ? { prompt: payload.prompt } : {}),
		...(payload.copy ? { copy: structuredClone(payload.copy) } : {}),
		...(decision
			? { decision: { at: decision.at, choice: decision.choice } }
			: {}),
		...(stop ? { stoppedAt: stop.at } : {}),
		...(offerStop ? { target: controlId } : {}),
	};
}

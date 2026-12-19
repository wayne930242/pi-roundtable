import { isDeepStrictEqual } from "node:util";
import type { TransactionSQL } from "bun";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type { Speaker } from "../identity/speakers.ts";
import type {
	ManagedAccess,
	ManagedCheck,
	ManagedSource,
} from "../plugin-api/managed-approvals.ts";
import { InvalidOperation } from "./approval-record.ts";
import { type Captured, retired } from "./managed-origin.ts";
import {
	type HoldBinding,
	human,
	mayDecide,
	type RecordOfCall,
} from "./managed-record.ts";
import { ManagedSessions, type SessionOwner } from "./managed-session.ts";

export interface Authorization {
	actor: Speaker;
	access: ManagedAccess;
	source: ManagedSource;
	current(): boolean;
}

/** A capability is source-owned. The caller supplies neither an actor nor a policy. */
export class ManagedAuthority {
	readonly #sources = new Map<string, ManagedSource>();
	readonly sessions: ManagedSessions;
	constructor(owner: SessionOwner) {
		this.sessions = new ManagedSessions(owner);
	}
	get enabled() {
		return this.#sources.size > 0;
	}
	register(source: ManagedSource) {
		if (
			!source.name?.trim() ||
			!Number.isSafeInteger(source.version) ||
			source.version < 1 ||
			!Array.isArray(source.tools) ||
			!source.tools.length ||
			source.tools.some((t) => !t?.trim()) ||
			typeof source.resolve !== "function" ||
			typeof source.check !== "function" ||
			this.#sources.has(source.name)
		)
			throw new InvalidOperation();
		const registered = Object.freeze({
			name: source.name,
			version: source.version,
			tools: Object.freeze([...source.tools]),
			resolve: source.resolve.bind(source),
			check: source.check.bind(source),
			grace: source.grace?.bind(source),
			enqueue: source.enqueue?.bind(source),
		});
		this.#sources.set(source.name, registered);
		return registered;
	}
	source({ payload }: HoldBinding) {
		const source = this.#sources.get(payload.source);
		if (
			source?.version === payload.version &&
			(!payload.call.agent?.task || source.enqueue) &&
			source.tools.includes(payload.call.tool)
		)
			return source;
	}
	current(binding: HoldBinding, source: ManagedSource) {
		return Date.now() < binding.expiresAt && this.#sameSource(binding, source);
	}
	#sameSource(binding: HoldBinding, source: ManagedSource) {
		const { call, proof } = binding.payload;
		return (
			proof.requesterPrincipalId === call.speaker.principalId &&
			(!binding.audience.speakerOnly ||
				proof.requesterPrincipalId !== SYSTEM_PRINCIPAL) &&
			isDeepStrictEqual(proof, source.resolve(structuredClone(call)))
		);
	}
	/** Expiry ends execution rights, not the right to read an authorized
	 * receipt. A changed audience or source still removes the projection. */
	async projection({ binding, phase }: RecordOfCall, auth: Authorization) {
		if (!auth.current() || !this.#sameSource(binding, auth.source))
			return false;
		const policy = await this.sessions.inspect(
			binding,
			undefined,
			phase === "open" ? "live" : "receipt",
		);
		return !!policy && auth.current() && this.#sameSource(binding, auth.source);
	}
	async renew(
		tx: TransactionSQL,
		op: RecordOfCall,
		event: ManagedCheck,
		first: Authorization,
	) {
		const actual = await this.admit(tx, op, event);
		if (
			actual &&
			isDeepStrictEqual(first.actor, actual.actor) &&
			first.current() &&
			actual.current()
		)
			return actual;
	}
	async publish(tx: TransactionSQL, captured: Captured, signal: AbortSignal) {
		const { binding, grace, policy } = captured;
		const source = this.source(binding);
		if (!source) throw new InvalidOperation();
		const proof = await source.check(
			tx,
			structuredClone(binding.payload.call),
			{ kind: "publish", prompt: grace?.prompt },
		);
		const current = () =>
			!!proof &&
			!signal.aborted &&
			!policy.supersede?.aborted &&
			!grace?.withdraw?.aborted &&
			proof.current() === true &&
			this.current(binding, source);
		if (retired(captured)) return;
		if (!current()) throw new InvalidOperation();
		const actual = await this.sessions.inspect(binding, signal);
		if (retired(captured)) return;
		if (!actual || !current()) throw new InvalidOperation();
		return current;
	}
	async admit(
		tx: TransactionSQL,
		op: RecordOfCall,
		event: ManagedCheck,
	): Promise<Authorization | undefined> {
		const {
			binding,
			key: { ref, generation },
		} = op;
		const source = this.source(binding);
		if (!source || !event.admission || typeof event.admission !== "object")
			return;
		const access = await source.check(
			tx,
			structuredClone(binding.payload.call),
			{
				...event,
				key: { ref, generation },
				prompt: binding.payload.prompt,
				decisionRequestId:
					op.decision?.choice === "approve" ? op.decision.requestId : undefined,
			},
		);
		if (!access) return;
		const person = human(binding, access);
		if (!person) return;
		const actor = Object.freeze({ ...person });
		const current = () =>
			access.current() === true &&
			isDeepStrictEqual(human(binding, access), actor) &&
			(event.kind === "stop" || event.kind === "control"
				? access.stop === true
				: mayDecide(binding, actor, access));
		if (current()) return { actor, access, source, current };
	}
}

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
import { ManagedProofs } from "./managed-proofs.ts";
import {
	type HoldBinding,
	human,
	mayDecide,
	type RecordOfCall,
} from "./managed-record.ts";
import { allowedActor } from "./managed-reservations.ts";
import { ManagedSessions, type SessionOwner } from "./managed-session.ts";
import { ManagedTools, type RegisteredSource } from "./managed-tools.ts";

export interface Authorization {
	actor: Speaker;
	access: ManagedAccess;
	source: RegisteredSource;
	current(): boolean;
}

/** A capability is source-owned. The caller supplies neither an actor nor a policy. */
export class ManagedAuthority {
	readonly #sources = new Map<string, RegisteredSource>();
	readonly sessions: ManagedSessions;
	readonly proofs = new ManagedProofs();
	readonly tools: ManagedTools;
	constructor(owner: SessionOwner) {
		this.tools = new ManagedTools(() => owner.factory.plan);
		this.sessions = new ManagedSessions(owner, this.tools);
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
		const registered = this.tools.register(source);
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
	current(binding: HoldBinding, source: RegisteredSource) {
		return Date.now() < binding.expiresAt && this.#sameSource(binding, source);
	}
	#sameSource(binding: HoldBinding, source: RegisteredSource) {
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
		const witness = await this.proofs.witness(
			tx,
			binding.payload.call,
			"publish",
		);
		if (!witness) throw new InvalidOperation();
		const proof = await source.check(
			tx,
			structuredClone(binding.payload.call),
			{ kind: "publish", prompt: grace?.prompt },
		);
		const current = () =>
			!!proof &&
			witness() &&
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
		const { admission } = event;
		if (!source || !admission || !this.proofs.current(admission)) return;
		const purpose =
			event.kind === "read" && op.phase !== "open" ? "receipt" : event.kind;
		const witness = await this.proofs.witness(
			tx,
			binding.payload.call,
			purpose,
		);
		if (!witness || !this.proofs.current(admission)) return;
		const access = await source.check(
			tx,
			structuredClone(binding.payload.call),
			{
				...event,
				...(purpose === "receipt" && { receipt: true }),
				key: { ref, generation },
				prompt: binding.payload.prompt,
				decisionRequestId:
					op.decision?.choice === "approve" ? op.decision.requestId : undefined,
			},
		);
		if (!access) return;
		const lifetime = this.proofs.lifetime(admission);
		if (
			lifetime &&
			((await lifetime.recheck(admission)) !== true ||
				!this.proofs.current(admission))
		)
			return;
		const person = human(binding, access);
		if (!person) return;
		const actor = Object.freeze({ ...person });
		// Keep Stop and terminal receipts independent. All actionable views and
		// decisions must still pass both reservations after source or queue waits.
		const actionable =
			event.kind === "dispatch" ||
			event.kind === "effect" ||
			event.kind === "reissue" ||
			(op.phase === "open" &&
				(event.kind === "read" || event.kind === "decide"));
		const legacy = actionable
			? await this.sessions.legacyFence(binding, actor)
			: undefined;
		const current = () =>
			(!legacy || legacy()) &&
			this.proofs.current(admission) &&
			admission.principalId === actor.principalId &&
			admission.identity === actor.id &&
			witness() &&
			access.current() === true &&
			isDeepStrictEqual(human(binding, access), actor) &&
			(event.kind === "stop" || event.kind === "control"
				? access.stop === true
				: mayDecide(binding, actor, access));
		if (!current()) return;
		// An earlier ordinary approval is not a second route around a newer
		// personal request. Independent Stop and receipt rights are unchanged.
		if (
			!binding.audience.speakerOnly &&
			actionable &&
			!(await allowedActor(tx, binding.payload.call, actor))
		)
			return;
		if (current()) return { actor, access, source, current };
	}
}

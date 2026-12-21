import { createHash } from "node:crypto";
import type { SQL, TransactionSQL } from "bun";
import type { ChannelKey, HeldCall } from "../domain/conversation.ts";
import { planOrder, type SessionPlan } from "../domain/sessions.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import { type Speaker, type Tier, tierAtLeast } from "../identity/speakers.ts";
import type {
	ManagedCall,
	ManagedGrace,
} from "../plugin-api/managed-approvals.ts";
import { ApprovalOperationStore } from "./approval-operation-store.ts";
import { InvalidOperation } from "./approval-record.ts";
import type { ConfirmationGate } from "./extensions/confirmation-gate.ts";
import type { ExactEvidence } from "./extensions/exact-held.ts";
import type { Grant } from "./extensions/grants.ts";
import {
	canonicalJson,
	mayApproveNamed,
	sameCall,
} from "./extensions/held-calls.ts";
import { managedTransaction, pinned, pinSession } from "./managed-leases.ts";
import { type HoldBinding, managedSource } from "./managed-record.ts";

// Without a single managed tool declaration the host cannot create or
// rebind a managed request. Such hosts need no database for ordinary calls.
export function reservationsFor(
	ports: { database(): SQL } | undefined,
	plan: SessionPlan,
	session: ChannelKey,
	speaker: () => Speaker | undefined,
	gate: ConfirmationGate,
) {
	if (!ports) return;
	const tools = new Set(
		planOrder(plan).flatMap((owner) =>
			Object.getOwnPropertyNames(owner.managed ?? {}),
		),
	);
	if (tools.size)
		return new PersonalReservations(ports, session, speaker, gate, tools);
}

const ledger = new ApprovalOperationStore(managedSource);
type Match = Pick<HeldCall, "tool" | "input">;
function match({ tool, input }: ManagedCall): Match {
	return { tool, input: canonicalJson(input) };
}

// Frame every component, including caller-controlled JSON. No uncommitted
// tool arguments, source proofs or native prompt ids go into the index.
function fingerprint(session: ChannelKey, call: Match) {
	return createHash("sha256")
		.update(JSON.stringify([session, call.tool, call.input]))
		.digest("hex");
}

async function lock(tx: TransactionSQL, session: ChannelKey) {
	// All entries in a publication batch share a session. One short lock also
	// orders different predecessors and avoids locking batches in input order.
	await tx`SELECT pg_advisory_xact_lock(hashtextextended(${session},437))`;
}

interface StageRow {
	id: string;
	requester: string;
	tier: Tier;
}

interface ReservationCheck {
	own?: string;
	handoff?: boolean;
	siblings?: ReadonlySet<string>;
}

/** Negative constraint only. Never enumerate another person's views, infer
 * termination from a failed rebind, or issue an approval from this check. */
async function allowed(
	tx: TransactionSQL,
	session: ChannelKey,
	call: Match,
	speaker: Speaker,
	{ own, handoff, siblings }: ReservationCheck = {},
) {
	const stages: StageRow[] =
		await tx`SELECT id,requester,tier FROM approval_personal_stages
		WHERE operation=${fingerprint(session, call)} AND expires_at > clock_timestamp() ORDER BY id FOR UPDATE`;
	let found = !own;
	let personal = false;
	for (const row of stages) {
		if (!(await pinned(tx, row.id))) continue;
		if (row.id === own) {
			found = true;
			continue;
		}
		personal = true;
		if (
			speaker.principalId !== row.requester ||
			speaker.principalId === SYSTEM_PRINCIPAL ||
			!tierAtLeast(speaker.tier, row.tier)
		)
			return false;
	}
	if (!found) return false;
	// Read the durable half last: publication atomically replaces the stage.
	// Never use the visibility-filtered list, which is empty for a competitor.
	for (const { binding, key } of await ledger.candidates(tx, session)) {
		const { audience, origin, payload } = binding;
		if (binding.expiresAt <= Date.now() || !sameCall(match(payload.call), call))
			continue;
		// A handoff is not a new request from the speaker, even for an
		// ordinary or temporarily invisible card. Calls first published in
		// this same transaction still need their own independent decisions.
		if (handoff && !siblings?.has(key.ref)) return false;
		if (!audience.speakerOnly) continue;
		personal = true;
		if (
			speaker.principalId !== origin.requester ||
			speaker.principalId === SYSTEM_PRINCIPAL ||
			!tierAtLeast(speaker.tier, payload.minTier) ||
			!mayApproveNamed(speaker, {
				approverIds: audience.approverIds ?? undefined,
			})
		)
			return false;
	}
	return personal ? ("requester" as const) : ("free" as const);
}

/** The source has already locked and proved its authority. Serialize the
 * final check and insert in the same transaction, including explicit reissue. */
export async function admitPublication(
	tx: TransactionSQL,
	binding: HoldBinding,
	publication?: { stage?: PersonalStage; siblings: ReadonlySet<string> },
) {
	const { call } = binding.payload;
	const stage = publication?.stage;
	await lock(tx, call.session);
	if (
		!(await allowed(tx, call.session, match(call), call.speaker, {
			own: stage?.id,
			// Reissue is an explicit action, not another originating handoff.
			handoff:
				!!publication && !!call.agent?.task && call.provenance === "handoff",
			siblings: publication?.siblings,
		}))
	)
		return false;
	if (stage) {
		const [removed] =
			await tx`DELETE FROM approval_personal_stages WHERE id=${stage.id}
			AND operation=${fingerprint(call.session, match(call))} AND expires_at>clock_timestamp() RETURNING id`;
		if (!removed || !(await pinned(tx, stage.id))) throw new InvalidOperation();
	}
	return true;
}

export async function allowedActor(
	tx: TransactionSQL,
	call: ManagedCall,
	actor: Speaker,
) {
	const op = match(call);
	const permitted = await allowed(tx, call.session, op, actor);
	if (permitted !== "requester") return permitted;
	// The approver cannot lend their identity to somebody else's earlier call.
	return allowed(tx, call.session, op, call.speaker);
}

export interface PersonalStage {
	id: string;
	watch(grace: ManagedGrace): void;
	release(): void;
}

/** Pin a provisional personal claim across native grace and the producer's
 * commit barrier. No connection or transaction is held exclusively while the
 * person answers. A dropped backend loses its pin, never a durable approval. */
export class PersonalReservations {
	constructor(
		private readonly ports: { database(): SQL },
		private readonly session: ChannelKey,
		private readonly speaker: () => Speaker | undefined,
		private readonly gate: ConfirmationGate,
		private readonly tools: ReadonlySet<string>,
	) {}
	handles(tool: string) {
		return this.tools.has(tool);
	}
	exact(id: string) {
		return this.gate.exactGrant(id);
	}
	async permitsExecution(tool: string, input: unknown, id: string) {
		const allowed = await this.permits(tool, input, this.gate.grantFor(id));
		// A veto before entry must not be reported as a failed tool execution.
		if (!allowed) this.gate.finish(id);
		return allowed;
	}
	/** A repeat has two authorities: the speaker and, for a released hold,
	 * whoever actually answered. An anonymous press proves no principal. */
	async permits(tool: string, input: unknown, grant?: Grant) {
		const access = await this.access(tool, input);
		return (
			!!access &&
			(!access.personal ||
				!grant ||
				grant.by?.principalId === access.actor.principalId)
		);
	}
	async access(tool: string, input: unknown, own?: string) {
		try {
			const speaker = this.speaker();
			if (!speaker) return;
			const actor = { ...speaker };
			const call = { tool, input: canonicalJson(input) };
			const result = await this.#check(call, actor, own);
			if (
				!result ||
				speaker !== this.speaker() ||
				actor.principalId !== speaker.principalId ||
				actor.tier !== speaker.tier ||
				call.input !== canonicalJson(input)
			)
				return;
			return { call, actor, personal: result === "requester" };
		} catch {
			return;
		}
	}
	/** Bind the operation and its speaker, never the state of the ledger. The
	 * card may outlive this turn, including one that opened without a claim. */
	async forCard(tool: string, input: unknown) {
		const access = await this.access(tool, input);
		if (!access) return;
		const { actor, call, personal } = access;
		return {
			personal,
			admits: async (principal: string | undefined) => {
				const same = principal === actor.principalId;
				if (personal && !same) return false;
				const now = await this.#check(call, actor);
				return now === "free" || (now === "requester" && same);
			},
			// A free snapshot can go stale even while its COMMIT reply is in flight.
			// Order the synchronous card claim with both staging and publication.
			// No writes here: losing the reply cannot undo a claim already made.
			claim: async (principal: string | undefined, commit: () => void) => {
				const same = principal === actor.principalId;
				if (personal && !same) return;
				let claimed = false;
				try {
					await managedTransaction(this.ports.database(), async (tx) => {
						await lock(tx, this.session);
						const now = await allowed(tx, this.session, call, actor, {
							handoff: this.gate.taskHandoff,
						});
						if (!now || (now === "requester" && !same)) return;
						if (
							this.gate.reservedForAnother(
								call.tool,
								JSON.parse(call.input),
								same ? actor : undefined,
							)
						)
							return;
						commit();
						claimed = true;
					});
				} catch (error) {
					if (!claimed) throw error;
				}
			},
		};
	}
	async permitsCall(call: Match, actor: Speaker) {
		return !this.handles(call.tool) || !!(await this.#check(call, actor));
	}
	async #check(call: Match, actor: Speaker, own?: string) {
		try {
			const input = JSON.parse(call.input);
			const legacyVeto = () =>
				this.gate.reservedForAnother(call.tool, input, actor);
			if (legacyVeto()) return false;
			const handoff = this.gate.taskHandoff;
			const access = await managedTransaction(this.ports.database(), (tx) =>
				allowed(tx, this.session, call, actor, { own, handoff }),
			);
			if (!access || legacyVeto()) return false;
			// An unidentified approver must not inherit the requesting turn's access.
			return this.gate.reservedForAnother(call.tool, input, undefined)
				? ("requester" as const)
				: access;
		} catch {
			return false;
		}
	}
	async stage(
		call: ManagedCall,
		policy: ExactEvidence["policy"],
		expiresAt: number,
		abort: AbortSignal,
	) {
		const { speaker, session } = call;
		const op = match(call);
		const sql = this.ports.database();
		const id = crypto.randomUUID();
		let unlock: (() => Promise<void>) | undefined;
		const admitted = await managedTransaction(sql, async (tx) => {
			await lock(tx, session);
			if (
				!(await allowed(tx, session, op, speaker, {
					handoff: this.gate.taskHandoff,
				})) ||
				this.gate.reservedForAnother(call.tool, call.input, speaker)
			)
				return false;
			if (!policy.speakerOnly) return true;
			const tier =
				policy.approvers && !policy.approvers.includes(speaker.principalId)
					? "owner"
					: policy.minTier;
			await tx`DELETE FROM approval_personal_stages WHERE expires_at <= clock_timestamp()`;
			unlock = await pinSession(tx, id);
			await tx`INSERT INTO approval_personal_stages (id,operation,requester,tier,expires_at)
				VALUES (${id},${fingerprint(session, op)},${speaker.principalId},${tier},${new Date(expiresAt)})`;
			return true;
		}).catch(async (error) => {
			await unlock?.();
			throw error;
		});
		if (!admitted) throw new InvalidOperation();
		if (!unlock) return;
		let withdrawal: AbortSignal | undefined;
		const release = () => {
			if (!unlock) return;
			clearTimeout(timer);
			abort.removeEventListener("abort", release);
			policy.supersede?.removeEventListener("abort", release);
			withdrawal?.removeEventListener("abort", release);
			// Either cleanup suffices. A lost reply cannot keep an orphan live.
			void Promise.allSettled([
				unlock(),
				sql`DELETE FROM approval_personal_stages WHERE id=${id}`,
			]);
			unlock = undefined;
		};
		const arm = (at: number) =>
			setTimeout(release, Math.max(1, at - Date.now())).unref();
		let timer = arm(expiresAt);
		abort.addEventListener("abort", release, { once: true });
		policy.supersede?.addEventListener("abort", release, { once: true });
		if (abort.aborted || policy.supersede?.aborted) release();
		return {
			id,
			release,
			watch(grace: ManagedGrace) {
				if (!unlock) throw new InvalidOperation();
				withdrawal = grace.withdraw;
				withdrawal?.addEventListener("abort", release, { once: true });
				clearTimeout(timer);
				timer = arm(Math.min(expiresAt, grace.expiresAt));
			},
		};
	}
}

import { isDeepStrictEqual } from "node:util";
import type { SQL, TransactionSQL } from "bun";
import { type ApprovalEvent, nextPhase } from "./approval-flow.ts";
import {
	type Binding,
	checkedBinding,
	type Decision,
	decisionOf,
	InvalidOperation,
	keyOf,
	type Operation,
	type OperationKey,
	type OperationRow,
	type OperationSource,
	operation,
	type StopRequest,
	stopOf,
} from "./approval-record.ts";
import { canonicalJson } from "./extensions/held-calls.ts";

/** The owner checks current authority and the exact effective binding under
 * its own locks. False is not a withdrawal: another actor may still qualify. */
type Recheck<P extends object> = (
	tx: TransactionSQL,
	current: Operation<P>,
) => Promise<boolean>;
type Transaction = (
	work: (tx: TransactionSQL) => Promise<symbol | undefined>,
) => Promise<symbol | undefined>;
type Outcome = "succeeded" | "failed" | "stopped" | "unknown";
type Answer = Decision &
	({ choice: "approve"; invocationId: string } | { choice: "decline" });

/** Identity, not its contents, connects the original decision to the queue.
 * A stored receipt, even an exact copy, can never substitute for it. */
export interface DispatchTicket {
	readonly invocationId: string;
}

interface Change<P extends object> {
	current: Operation<P>;
	changed: boolean;
	ticket?: DispatchTicket;
}

/** Runtime only. No host opts in by migrating. The owner locks its scope
 * before the operation, and publishes results, invokes hooks or cancels a
 * handle only AFTER its outer transaction commits. Never send rows to clients. */
export class ApprovalOperationStore<P extends object> {
	readonly #source: OperationSource<P>;
	readonly #queued = new WeakMap<DispatchTicket, Operation<P>>();

	constructor(source: OperationSource<P>) {
		if (
			!source.name.trim() ||
			!Number.isSafeInteger(source.version) ||
			source.version < 1
		)
			throw new InvalidOperation();
		this.#source = {
			name: source.name,
			version: source.version,
			accepts: source.accepts.bind(source),
		};
	}

	async publish(tx: TransactionSQL, binding: Binding<P>, recheck: Recheck<P>) {
		return this.#insert(
			tx,
			checkedBinding(this.#source, binding),
			recheck,
			null,
		);
	}

	/** Explicit fresh issuance, never a retry of a dispatched or uncertain effect. */
	async reissue(tx: TransactionSQL, key: OperationKey, recheck: Recheck<P>) {
		const old = await this.read(tx, key);
		if (
			!old ||
			old.dispatched ||
			(old.phase !== "cancelled" && old.phase !== "stopped")
		)
			return;
		return this.#insert(tx, old.binding, recheck, old.key.ref);
	}

	async #insert(
		tx: TransactionSQL,
		binding: Binding<P>,
		recheck: Recheck<P>,
		predecessor: string | null,
	) {
		const key = {
			ref: crypto.randomUUID(),
			generation: crypto.randomUUID(),
			controlId: crypto.randomUUID(),
		};
		const current: Operation<P> = {
			key,
			binding,
			phase: "open",
			decision: null,
			stop: null,
			dispatched: false,
		};
		if ((await recheck(tx, structuredClone(current))) !== true) return;
		const expires = new Date(binding.expiresAt);
		const [inserted] = await tx`
			INSERT INTO approval_operations
				(ref, generation, control_id, source, source_version, scope_id, binding, expires_at, predecessor)
			SELECT ${key.ref}, ${key.generation}, ${key.controlId}, ${this.#source.name}, ${this.#source.version},
				${binding.scope.id}, ${canonicalJson(binding)}, ${expires}, ${predecessor}
			WHERE ${new Date(binding.heldAt)} <= clock_timestamp() AND ${expires} > clock_timestamp()
			ON CONFLICT (predecessor) DO NOTHING RETURNING ref`;
		if (inserted) return current;
	}

	/** Candidates only. The owner must revalidate each source before disclosure. */
	async pending(
		tx: TransactionSQL,
		scope: Binding<P>["scope"],
	): Promise<Operation<P>[]> {
		const { id, generation } = scope;
		const rows: OperationRow[] = await tx`
			SELECT * FROM approval_operations WHERE source=${this.#source.name} AND source_version=${this.#source.version}
			AND scope_id=${id} AND phase='open' AND expires_at > clock_timestamp() ORDER BY ref`;
		return rows
			.map((row) => operation(this.#source, row))
			.filter((op) => op.binding.scope.generation === generation);
	}

	/** Non-authoritative locators. Acquire the source's lock before read/decide/stop. */
	async locate(sql: SQL | TransactionSQL, ref: string) {
		if (
			typeof ref !== "string" ||
			!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(ref)
		)
			return;
		const [row]: OperationRow[] =
			await sql`SELECT * FROM approval_operations WHERE source=${this.#source.name} AND source_version=${this.#source.version} AND ref=${ref}`;
		if (row) return operation(this.#source, row);
	}

	/** Last snapshot fence after all live audience lookups have returned. */
	async openRefs(sql: SQL) {
		const rows: { ref: string }[] =
			await sql`SELECT ref FROM approval_operations
			WHERE source=${this.#source.name} AND source_version=${this.#source.version}
			AND phase='open' AND expires_at > clock_timestamp()`;
		return new Set(rows.map((row) => row.ref));
	}

	async candidates(sql: SQL | TransactionSQL, scope?: string) {
		const rows: OperationRow[] =
			await sql`SELECT * FROM approval_operations WHERE source=${this.#source.name} AND source_version=${this.#source.version}
			AND (${scope ?? null}::text IS NULL OR scope_id=${scope ?? null}) AND phase IN ('open','queued','dispatched','stopping')
			AND (dispatched OR expires_at > clock_timestamp()) ORDER BY ref`;
		return rows.map((row) => operation(this.#source, row));
	}

	/** Read and lock one exact occurrence; never fall back to a newer one. */
	async read(
		tx: TransactionSQL,
		key: OperationKey,
	): Promise<Operation<P> | undefined> {
		const { ref, generation, controlId } = keyOf(key);
		const [row]: OperationRow[] = await tx`
			SELECT * FROM approval_operations WHERE source=${this.#source.name} AND source_version=${this.#source.version}
			AND ref=${ref} AND generation=${generation} AND control_id=${controlId} FOR UPDATE`;
		if (!row) return;
		const current = operation(this.#source, row);
		return (await this.#apply(tx, current, "expire")) ?? current;
	}

	async decide(
		tx: TransactionSQL,
		key: OperationKey,
		input: Decision,
		recheck: Recheck<P>,
	): Promise<Change<P> | undefined> {
		const request = decisionOf(input);
		const current = await this.read(tx, key);
		if (!current || (await recheck(tx, structuredClone(current))) !== true)
			return;
		const decision: Answer =
			request.choice === "approve"
				? {
						...request,
						choice: request.choice,
						invocationId: crypto.randomUUID(),
					}
				: { ...request, choice: request.choice };
		const result = await this.#change(tx, current, request.choice, decision);
		if (result.changed && decision.choice === "approve") {
			const ticket = Object.freeze({ invocationId: decision.invocationId });
			this.#queued.set(ticket, structuredClone(result.current));
			result.ticket = ticket;
		}
		return result;
	}

	async stop(
		tx: TransactionSQL,
		key: OperationKey,
		input: StopRequest,
		recheck: Recheck<P>,
	) {
		const request = stopOf(input);
		const current = await this.read(tx, key);
		if (!current || (await recheck(tx, structuredClone(current))) !== true)
			return;
		return this.#change(tx, current, "stop", null, request);
	}

	/** A stale operation can predate the edit. Only its winning writer knows why. */
	async retiredByTaskEdit(
		tx: TransactionSQL,
		{ ref, generation }: Pick<OperationKey, "ref" | "generation">,
	) {
		const [row] = await tx`SELECT retired_by_task_edit FROM approval_operations
			WHERE source=${this.#source.name} AND source_version=${this.#source.version}
			AND ref=${ref} AND generation=${generation}`;
		return row?.retired_by_task_edit === true;
	}

	/** The caller holds the task lock. Unlike close(), this cannot retire a
	 * queued decision: #apply compares the exact open row again at the write. */
	async retirePendingByTaskEdit(
		tx: TransactionSQL,
		scopes: string[],
		invalid: (binding: Binding<P>) => Promise<boolean>,
	) {
		if (!scopes.length) return;
		const rows: OperationRow[] = await tx`
			SELECT * FROM approval_operations WHERE source=${this.#source.name} AND source_version=${this.#source.version}
			AND scope_id IN ${tx(scopes)} AND phase='open' AND expires_at > clock_timestamp() ORDER BY ref`;
		for (const row of rows) {
			let current: Operation<P>;
			try {
				current = operation(this.#source, row);
			} catch (error) {
				// An unreadable reservation proves nothing. Leave it in place.
				if (error instanceof InvalidOperation) continue;
				throw error;
			}
			if ((await invalid(current.binding)) === true)
				await this.#apply(tx, current, "invalidate", "task-edit");
		}
	}

	/** Source withdrawal or proven binding invalidation, not an actor denial. */
	async close(
		tx: TransactionSQL,
		key: OperationKey,
		reason: "withdraw" | "invalidate",
	) {
		if (reason !== "withdraw" && reason !== "invalidate")
			throw new InvalidOperation();
		const current = await this.read(tx, key);
		if (current) return this.#change(tx, current, reason);
	}

	/** Supply a fresh owner transaction which resolves only after COMMIT. Burn
	 * the process-local ticket before the first await, even on an uncertain
	 * commit. The owner still checks the exact cancellation handle before effect. */
	async claim(
		ticket: DispatchTicket,
		transaction: Transaction,
		recheck: Recheck<P>,
	): Promise<boolean> {
		const issued = this.#queued.get(ticket);
		if (!issued) return false;
		this.#queued.delete(ticket);
		const committed = Symbol();
		const result = await transaction(async (tx) => {
			const current = await this.read(tx, issued.key);
			if (
				!current ||
				!isDeepStrictEqual(current, issued) ||
				(await recheck(tx, structuredClone(current))) !== true
			)
				return;
			if ((await this.#change(tx, current, "dispatch")).changed)
				return committed;
		});
		return result === committed;
	}

	async finish(
		tx: TransactionSQL,
		key: OperationKey,
		invocationId: string,
		outcome: Outcome,
	) {
		const current = await this.read(tx, key);
		if (
			!current?.dispatched ||
			!(
				outcome === "failed" ||
				outcome === "succeeded" ||
				outcome === "stopped" ||
				outcome === "unknown"
			) ||
			current.decision?.choice !== "approve" ||
			current.decision.invocationId !== invocationId
		)
			return false;
		return !!(await this.#apply(tx, current, outcome));
	}

	async #change(
		tx: TransactionSQL,
		current: Operation<P>,
		event: ApprovalEvent,
		decision: Answer | null = null,
		stop: StopRequest | null = null,
	): Promise<Change<P>> {
		const next = await this.#apply(tx, current, event, { decision, stop });
		if (next) return { changed: true, current: next };
		// A composable source recheck may itself have fenced the row in this transaction.
		const winner = await this.read(tx, current.key);
		if (!winner) throw new InvalidOperation();
		return { changed: false, current: winner };
	}

	/** A phase is its own revision: no edge returns to a previous phase. Check
	 * wall time at the write, after waiting for both locks and source checks.
	 * The top-level xid also fences dispatch inside the decision's savepoints. */
	async #apply(
		tx: TransactionSQL,
		current: Operation<P>,
		event: ApprovalEvent,
		change:
			| { decision: Answer | null; stop: StopRequest | null }
			| "task-edit" = { decision: null, stop: null },
	): Promise<Operation<P> | undefined> {
		const edit = change === "task-edit";
		if (edit && (current.phase !== "open" || event !== "invalidate"))
			throw new InvalidOperation();
		const decision = edit ? null : change.decision;
		const stop = edit ? null : change.stop;
		const next = nextPhase(current.phase, event);
		if (!next) return;
		const { ref, generation, controlId } = current.key;
		const [row]: OperationRow[] = await tx`
			UPDATE approval_operations SET phase=${next},
				decision=COALESCE(decision, ${decision}::jsonb || jsonb_build_object('at', floor(extract(epoch FROM clock_timestamp())*1000))),
				decision_xid=CASE WHEN ${decision !== null} THEN pg_current_xact_id() ELSE decision_xid END,
				stop=COALESCE(stop, ${stop}::jsonb || jsonb_build_object('at', floor(extract(epoch FROM clock_timestamp())*1000))),
				dispatched=dispatched OR ${event === "dispatch"}
				${edit ? tx`, retired_by_task_edit=true` : tx``}
			WHERE ref=${ref} AND generation=${generation} AND control_id=${controlId} AND phase=${current.phase}
			AND source=${this.#source.name} AND source_version=${this.#source.version} AND binding=${canonicalJson(current.binding)}
			AND (${event !== "dispatch"} OR decision_xid <> pg_current_xact_id())
			AND (dispatched OR (expires_at <= clock_timestamp()) = ${event === "expire"})
			RETURNING *`;
		if (row) return operation(this.#source, row);
	}
}

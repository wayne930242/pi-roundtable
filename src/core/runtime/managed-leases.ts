import type { ReservedSQL, SQL, TransactionSQL } from "bun";
import type { ApprovalOperationStore } from "./approval-operation-store.ts";
import { InvalidOperation } from "./approval-record.ts";
import type { ManagedPayload, RecordOfCall } from "./managed-record.ts";

// Every runtime sharing the pool also shares its reservation limit. Even a
// late approval must leave room for a previous reader's cold gate or policy.
const pools = new WeakMap<SQL, Lane[]>();
const transactions = new WeakMap<TransactionSQL, Session>();

interface Session {
	lane: Lane;
	client: ReservedSQL;
	pins: Set<string>;
}

/** A session with live pins can serve other transactions. Serialize BEGIN
 * through COMMIT (and unlocks), never the queue wait or the tool itself. */
class Lane {
	readonly #sql: SQL;
	#session?: Session;
	#tail = Promise.resolve();
	pending = 0;
	constructor(sql: SQL) {
		this.#sql = sql;
	}
	#drop() {
		const previous = this.#session;
		this.#session = undefined;
		previous?.client.release();
	}
	#run<T>(work: () => Promise<T>) {
		this.pending++;
		const result = this.#tail.then(work).finally(() => {
			if (--this.pending === 0 && !this.#session?.pins.size) this.#drop();
		});
		this.#tail = result.then(
			() => {},
			() => {},
		);
		return result;
	}
	transaction<T>(work: (tx: TransactionSQL) => Promise<T>) {
		return this.#run(async () => {
			let entered = false;
			const begin = (session: Session) =>
				session.client.begin(async (tx) => {
					entered = true;
					transactions.set(tx, session);
					try {
						return await work(tx);
					} finally {
						transactions.delete(tx);
					}
				});
			if (this.#session) {
				try {
					return await begin(this.#session);
				} catch (error) {
					// PostgreSQL has dropped this session's locks. Replace a dead
					// reservation only if BEGIN failed before the caller ran.
					if (
						entered ||
						!(error instanceof Error) ||
						!("code" in error) ||
						error.code !== "ERR_POSTGRES_CONNECTION_CLOSED"
					)
						throw error;
					this.#drop();
				}
			}
			const client = await this.#sql.reserve();
			this.#session = { lane: this, client, pins: new Set() };
			return begin(this.#session);
		});
	}
	unlock(session: Session, ref: string) {
		return this.#run(async () => {
			if (session !== this.#session || !session.pins.delete(ref)) return;
			await session.client`SELECT pg_advisory_unlock(hashtextextended(${ref}, 359))`;
		});
	}
}

export function managedTransaction<T>(
	sql: SQL,
	work: (tx: TransactionSQL) => Promise<T>,
) {
	const limit = (sql.options.max ?? 2) - 1;
	if (limit < 1) throw new InvalidOperation();
	const lanes = pools.get(sql) ?? [];
	if (!lanes.length) pools.set(sql, lanes);
	let next: Lane | undefined;
	for (const lane of lanes) {
		if (!next || lane.pending < next.pending) next = lane;
	}
	if (!next || (next.pending && lanes.length < limit)) {
		next = new Lane(sql);
		lanes.push(next);
	}
	return next.transaction(work);
}

/** The decision transaction pins its own session. A rejected or uncertain
 * commit drops the lock without transferring the ticket to the executor. */
export class ManagedLease {
	#release?: () => Promise<void>;
	async pin(tx: TransactionSQL, ref: string) {
		const session = transactions.get(tx);
		if (!session || session.pins.has(ref)) throw new InvalidOperation();
		const [row] =
			await tx`SELECT pg_try_advisory_lock(hashtextextended(${ref}, 359)) AS held`;
		if (!row?.held) throw new InvalidOperation();
		session.pins.add(ref);
		this.#release = () => session.lane.unlock(session, ref);
	}
	transfer() {
		const release = this.#release;
		if (!release) throw new InvalidOperation();
		this.#release = undefined;
		return release;
	}
	async [Symbol.asyncDispose]() {
		await this.#release?.();
	}
}

/** Caller has locked the exact row. Never reconstruct a ticket, nor mark a
 * different host's live job as orphaned. Both terminal paths keep its receipt. */
export async function reconcile(
	tx: TransactionSQL,
	store: ApprovalOperationStore<ManagedPayload>,
	op: RecordOfCall,
) {
	if (
		op.phase !== "queued" &&
		op.phase !== "dispatched" &&
		op.phase !== "stopping"
	)
		return op;
	const { key, decision } = op;
	// PostgreSQL grants a backend its own lock again, even to a different transaction.
	if (transactions.get(tx)?.pins.has(key.ref)) return op;
	const [row] =
		await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${key.ref}, 359)) AS orphan`;
	if (!row?.orphan) return op;
	if (op.phase === "queued") await store.close(tx, key, "invalidate");
	else if (decision?.choice === "approve")
		await store.finish(tx, key, decision.invocationId, "unknown");
	return store.read(tx, key);
}

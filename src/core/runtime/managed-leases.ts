import type { ReservedSQL, SQL, TransactionSQL } from "bun";
import type { ApprovalOperationStore } from "./approval-operation-store.ts";
import { InvalidOperation } from "./approval-record.ts";
import type { ManagedPayload, RecordOfCall } from "./managed-record.ts";

/** One reserved backend per busy runtime, not per queued call. A session advisory
 * lock spans COMMIT, the queue wait, effect and finish, but no SQL transaction
 * waits for a tool. PostgreSQL drops these locks if the host disappears. */
export class ManagedLeases {
	#backend?: Promise<ReservedSQL>;
	#users = 0;
	async borrow(sql: SQL) {
		// The operation transactions must still have a connection of their own.
		if (sql.options.max === 1) throw new InvalidOperation();
		this.#backend ??= sql.reserve();
		const backend = this.#backend;
		this.#users++;
		const drop = () => {
			if (--this.#users === 0) {
				this.#backend = undefined;
				void backend.then(
					(client) => client.release(),
					() => {},
				);
			}
		};
		const client = await backend.catch((error: unknown) => {
			drop();
			throw error;
		});
		let ref: string | undefined;
		let transferred = false;
		let released = false;
		const release = async () => {
			if (released) return;
			released = true;
			try {
				if (ref)
					await client`SELECT pg_advisory_unlock(hashtextextended(${ref}, 359))`;
			} finally {
				drop();
			}
		};
		return {
			async pin(key: string) {
				const [row] =
					await client`SELECT pg_try_advisory_lock(hashtextextended(${key}, 359)) AS held`;
				if (!row?.held) throw new InvalidOperation();
				ref = key;
			},
			transfer() {
				transferred = true;
				return release;
			},
			async [Symbol.asyncDispose]() {
				if (!transferred) await release();
			},
		};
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
	const [row] =
		await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${key.ref}, 359)) AS orphan`;
	if (!row?.orphan) return op;
	if (op.phase === "queued") await store.close(tx, key, "invalidate");
	else if (decision?.choice === "approve")
		await store.finish(tx, key, decision.invocationId, "unknown");
	return store.read(tx, key);
}

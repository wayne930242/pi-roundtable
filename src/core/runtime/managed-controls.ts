import type { SQL, TransactionSQL } from "bun";
import type { ChannelKey } from "../domain/conversation.ts";
import { ApprovalOperationStore } from "./approval-operation-store.ts";
import { managedTransaction, reconcile } from "./managed-leases.ts";
import { type Captured, closeGrace } from "./managed-origin.ts";
import { managedSource, type RecordOfCall } from "./managed-record.ts";

type Observed = Pick<Captured, "policy"> &
	Partial<Pick<Captured, "grace" | "hold">>;

interface Watch {
	captured: Observed;
	remove(): void;
}

/** The durable key never becomes a process-local handle. Only a successful decision
 * transaction attaches an invocation, and Stop looks up that ref, never a channel. */
export class ManagedControls {
	readonly store = new ApprovalOperationStore(managedSource);
	transaction<T>(work: (tx: TransactionSQL) => Promise<T>) {
		return managedTransaction(this.sql, work);
	}
	async read(tx: TransactionSQL, candidate: RecordOfCall) {
		const op = await this.store.read(tx, candidate.key);
		if (op) return reconcile(tx, this.store, op);
	}
	readonly #database: () => SQL;
	readonly #watching = new Map<string, Watch>();
	readonly #running = new Map<string, AbortController>();
	readonly #listeners = new Set<() => void>();
	closed = false;
	constructor(database: () => SQL) {
		this.#database = database;
	}
	get sql() {
		return this.#database();
	}
	watch(listener: () => void) {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}
	invalidate() {
		for (const listener of this.#listeners)
			try {
				listener();
			} catch {
				/* Publication already committed. */
			}
	}
	captured(op: RecordOfCall) {
		return this.#watching.get(op.key.ref)?.captured;
	}
	valid(op: RecordOfCall) {
		if (this.closed || Date.now() >= op.binding.expiresAt) return false;
		const captured = this.captured(op);
		if (captured)
			return (
				!captured.policy.supersede?.aborted &&
				!captured.grace?.withdraw?.aborted
			);
		return !op.binding.payload.prompt && op.binding.payload.proof.rebind;
	}
	bind(op: RecordOfCall, captured: Observed) {
		const {
			key: { ref, generation },
		} = op;
		if (this.#watching.has(ref)) return;
		const withdraw = () => {
			this.#running.get(ref)?.abort();
			void this.close(op, "withdraw").catch(() => this.invalidate());
		};
		const timer = setTimeout(
			() => {
				this.#running.get(ref)?.abort();
				this.release(ref);
				this.invalidate();
			},
			Math.max(0, op.binding.expiresAt - Date.now()),
		);
		timer.unref?.();
		const signals = [captured.policy.supersede, captured.grace?.withdraw];
		const remove = () => {
			clearTimeout(timer);
			for (const signal of signals)
				signal?.removeEventListener("abort", withdraw);
			captured.hold?.stop();
			closeGrace(captured.grace);
		};
		this.#watching.set(ref, { captured, remove });
		for (const signal of signals)
			signal?.addEventListener("abort", withdraw, { once: true });
		if (this.closed || signals.some((s) => s?.aborted)) {
			withdraw();
			return;
		}
		try {
			captured.grace?.published({ ref, generation });
		} catch {
			withdraw();
		}
	}
	release(ref: string) {
		const watch = this.#watching.get(ref);
		this.#watching.delete(ref);
		watch?.remove();
	}
	attach(ref: string) {
		const controller = new AbortController();
		this.#running.set(ref, controller);
		return controller.signal;
	}
	end(ref: string) {
		this.#running.delete(ref);
		this.release(ref);
		this.invalidate();
	}
	stop(ref: string) {
		this.#running.get(ref)?.abort();
		this.release(ref);
		this.invalidate();
	}
	async close(op: RecordOfCall, reason: "invalidate" | "withdraw") {
		const closed = await this.transaction((tx) =>
			this.store.close(tx, op.key, reason),
		);
		if (closed?.changed) this.stop(op.key.ref);
	}
	async forget(key: ChannelKey) {
		const calls = await this.store.candidates(this.sql, key);
		for (const op of calls) {
			await this.close(op, "invalidate");
			this.stop(op.key.ref);
		}
	}
	dispose() {
		this.closed = true;
		for (const running of this.#running.values()) running.abort();
		this.#running.clear();
		for (const ref of this.#watching.keys()) this.release(ref);
		this.#listeners.clear();
	}
}

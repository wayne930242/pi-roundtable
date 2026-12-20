import type { SQL, TransactionSQL } from "bun";
import type { ChannelKey } from "../domain/conversation.ts";
import { ApprovalOperationStore } from "./approval-operation-store.ts";
import { InvalidOperation } from "./approval-record.ts";
import { managedTransaction, pinSession, reconcile } from "./managed-leases.ts";
import { type Captured, closeGrace } from "./managed-origin.ts";
import { managedSource, type RecordOfCall } from "./managed-record.ts";

type Observed = Pick<Captured, "policy"> &
	Partial<Pick<Captured, "grace" | "hold">>;

interface Watch {
	session: ChannelKey;
	captured: Observed;
	remove(): void;
}

// A disposed executor can no longer dispatch its ticket even while the
// COMMIT reply or the cleanup transaction owning its pin is outstanding.
// Only peers sharing that pool have this additional proof of retirement.
const retiring = new WeakMap<SQL, Map<string, string>>();

interface Invocation {
	id: string;
	controller: AbortController;
	pool: SQL;
	terminal?: true;
	retireWaiting?(): void;
}

/** A durable decision is not a route to the executor's local abort signal. */
export class ManagedControls {
	readonly store = new ApprovalOperationStore(managedSource);
	transaction<T>(work: (tx: TransactionSQL) => Promise<T>) {
		return managedTransaction(this.sql, work);
	}
	async read(tx: TransactionSQL, candidate: RecordOfCall) {
		const op = await this.store.read(tx, candidate.key);
		if (!op) return;
		// Seal only the exact queued invocation under its row lock. The owner
		// still releases the pin; Stop and dispatched work keep their fences.
		if (
			op.phase === "queued" &&
			op.decision?.choice === "approve" &&
			retiring.get(this.sql)?.get(op.decision.invocationId) === op.key.ref
		)
			return (await this.store.close(tx, op.key, "invalidate"))?.current;
		return reconcile(tx, this.store, op);
	}
	readonly #database: () => SQL;
	readonly #watching = new Map<string, Watch>();
	readonly #closedByWatch = new WeakMap<Observed, AbortSignal>();
	readonly #notified = new WeakSet<Observed>();
	readonly #running = new Map<string, Invocation>();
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
	/** A receipt read can precede its writer's COMMIT reply. Deliver the choice
	 * once, before closing the prompt. This never invokes the policy hook. */
	decided(op: RecordOfCall, by?: () => string | undefined) {
		const captured = this.captured(op);
		if (
			!op.decision ||
			!captured?.grace?.decided ||
			this.#notified.has(captured)
		)
			return;
		this.#notified.add(captured);
		try {
			captured.grace.decided(op.decision.choice, by?.());
		} catch {
			/* A lost notification cannot undo a committed decision. */
		}
	}
	/** Only use committed observations: a peer can cancel an open prompt,
	 * and the initiating runtime can lose the reply to its own COMMIT. */
	observe(op: RecordOfCall) {
		if (
			op.phase === "open" ||
			op.phase === "queued" ||
			op.phase === "dispatched" ||
			op.phase === "stopping"
		)
			return;
		// A Stop writer may still be awaiting COMMIT. A reader cannot
		// acknowledge or deliver that Stop merely by observing its row.
		const running = this.#running.get(op.key.ref);
		if (running && !op.dispatched && this.invocation(op)) {
			if (op.phase !== "stopped") running.controller.abort();
			if (running.controller.signal.aborted) {
				running.terminal = true;
				running.retireWaiting?.();
			}
		}
		this.decided(op);
		if (this.#watching.has(op.key.ref)) this.end(op.key.ref);
	}
	async candidates(key?: ChannelKey) {
		const before = [...this.#watching].filter(
			([, watch]) => !key || watch.session === key,
		);
		const rows = await this.store.candidates(this.sql, key);
		const live = new Set(rows.map((op) => op.key.ref));
		for (const [ref, watch] of before) {
			if (live.has(ref) || this.#watching.get(ref) !== watch) continue;
			// A candidate can disappear at its deadline before the database
			// has recorded expiry. Do not remove the queue's timer on absence.
			if (this.#running.has(ref)) await this.latest(ref);
			else {
				if (watch.captured.grace?.decided) await this.latest(ref);
				if (this.#watching.get(ref) === watch) this.end(ref);
			}
		}
		return rows;
	}
	async latest(ref: string) {
		const op = await this.store.locate(this.sql, ref);
		if (op) this.observe(op);
		return op;
	}
	async unchanged(ref: string, phase: RecordOfCall["phase"]) {
		return (await this.latest(ref))?.phase === phase;
	}
	captured(op: RecordOfCall) {
		return this.#watching.get(op.key.ref)?.captured;
	}
	valid(op: RecordOfCall, captured = this.captured(op)) {
		if (this.closed || Date.now() >= op.binding.expiresAt) return false;
		if (captured) {
			const signal = captured.grace?.withdraw;
			return (
				!captured.policy.supersede?.aborted &&
				(!signal?.aborted ||
					(op.phase === "declined" &&
						this.#closedByWatch.get(captured) === signal))
			);
		}
		return !op.binding.payload.prompt && op.binding.payload.proof.rebind;
	}
	bind(op: RecordOfCall, captured: Observed) {
		const {
			key: { ref, generation },
		} = op;
		if (this.#watching.has(ref)) return;
		const withdraw = () => {
			this.#running.get(ref)?.controller.abort();
			void this.close(op, "withdraw").catch(() => this.invalidate());
		};
		const expire = async () => {
			if (Date.now() < op.binding.expiresAt) return arm();
			const running = this.#running.get(ref);
			if (!running) return this.end(ref);
			running.controller.abort();
			// Expiry is written by a locked read. Signalling alone cannot
			// release a queued claim; another reader could see it as orphaned.
			const row = await this.transaction((tx) => this.store.read(tx, op.key));
			if (row) this.observe(row);
			if (this.captured(op) !== captured) return;
			if (row?.phase === "queued" || row?.phase === "open") arm();
			else this.end(ref);
		};
		let timer: ReturnType<typeof setTimeout>;
		const arm = () => {
			timer = setTimeout(
				() => {
					void expire().catch(() => this.invalidate());
				},
				Math.max(1, op.binding.expiresAt - Date.now()),
			);
			timer.unref?.();
		};
		arm();
		const signals = [captured.policy.supersede, captured.grace?.withdraw];
		const remove = () => {
			clearTimeout(timer);
			for (const signal of signals)
				signal?.removeEventListener("abort", withdraw);
			captured.hold?.stop();
			// If ManagedGrace.close() aborts withdraw, it must do so before it
			// returns. Waiting even one microtask could hide a real veto.
			const signal = captured.grace?.withdraw;
			const live = signal && !signal.aborted;
			closeGrace(captured.grace);
			if (live && signal.aborted) this.#closedByWatch.set(captured, signal);
		};
		this.#watching.set(ref, {
			session: op.binding.payload.call.session,
			captured,
			remove,
		});
		for (const signal of signals)
			signal?.addEventListener("abort", withdraw, { once: true });
		if (this.closed || signals.some((s) => s?.aborted)) {
			withdraw();
			return;
		}
		try {
			captured.grace?.published({ ref, generation });
		} catch {
			// A failed handoff is not a usable native prompt, even if the
			// database later refuses to record its withdrawal.
			this.release(ref);
			withdraw();
		}
	}
	release(ref: string) {
		const watch = this.#watching.get(ref);
		this.#watching.delete(ref);
		watch?.remove();
	}
	invocation(op: RecordOfCall) {
		const running = this.#running.get(op.key.ref);
		if (
			op.decision?.choice === "approve" &&
			running?.id === op.decision.invocationId
		)
			return running.controller;
	}
	offersStop(op: RecordOfCall) {
		if (op.phase === "open") return this.valid(op);
		return (
			(op.phase === "queued" || op.phase === "dispatched") &&
			this.invocation(op)?.signal.aborted === false
		);
	}
	/** Bind before COMMIT exposes the queued row. Only a confirmed commit
	 * transfers the handle. A losing attempt can remove only its own binding. */
	prepare(ref: string) {
		let bound: Invocation | undefined;
		let unlock: (() => Promise<void>) | undefined;
		const detach = () => {
			if (!bound) return;
			retiring.get(bound.pool)?.delete(bound.id);
			if (this.#running.get(ref) === bound) this.#running.delete(ref);
		};
		return {
			pin: async (tx: TransactionSQL, id: string) => {
				unlock = await pinSession(tx, ref);
				if (this.closed) throw new InvalidOperation();
				bound = { id, pool: this.sql, controller: new AbortController() };
				this.#running.set(ref, bound);
			},
			transfer() {
				if (!bound || !unlock) throw new InvalidOperation();
				const release = unlock,
					invocation = bound;
				unlock = undefined;
				return {
					signal: invocation.controller.signal,
					onTerminal(retire: () => void) {
						invocation.retireWaiting = retire;
						if (invocation.terminal) retire();
					},
					release: () => release().finally(detach),
				};
			},
			async [Symbol.asyncDispose]() {
				if (unlock) {
					detach();
					await unlock();
				}
			},
		};
	}
	end(ref: string) {
		this.release(ref);
		this.invalidate();
	}
	stop(ref: string) {
		this.#running.get(ref)?.controller.abort();
		this.release(ref);
		this.invalidate();
	}
	async close(op: RecordOfCall, reason: "invalidate" | "withdraw") {
		const closed = await this.transaction((tx) =>
			this.store.close(tx, op.key, reason),
		);
		if (!closed) return;
		// The queue itself can return before the Stop writer. Its owner
		// must deliver the committed Stop before dropping the last pin.
		if (closed.current.stop) this.invocation(closed.current)?.abort();
		if (closed.changed && !this.#watching.has(op.key.ref)) this.invalidate();
		this.observe(closed.current);
	}
	async forget(key: ChannelKey) {
		const calls = await this.candidates(key);
		for (const op of calls) {
			await this.close(op, "invalidate");
			this.stop(op.key.ref);
		}
	}
	dispose() {
		this.closed = true;
		for (const [ref, { pool, id, controller }] of this.#running) {
			const retired = retiring.get(pool) ?? new Map<string, string>();
			retired.set(id, ref);
			retiring.set(pool, retired);
			controller.abort();
		}
		this.#running.clear();
		for (const ref of this.#watching.keys()) this.release(ref);
		this.#listeners.clear();
	}
}

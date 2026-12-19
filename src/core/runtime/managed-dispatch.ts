import { isDeepStrictEqual } from "node:util";
import type { TransactionSQL } from "bun";
import type { QueuePort } from "../contract/channels.ts";
import type { ManagedCheck } from "../plugin-api/managed-approvals.ts";
import type { DispatchTicket } from "./approval-operation-store.ts";
import type { Authorization, ManagedAuthority } from "./managed-authority.ts";
import type { ManagedControls } from "./managed-controls.ts";
import { reconcile } from "./managed-leases.ts";
import type { RecordOfCall } from "./managed-record.ts";

interface Queued {
	op: RecordOfCall;
	ticket: DispatchTicket;
	check: ManagedCheck;
	authorization: Authorization;
	signal: AbortSignal;
	onTerminal(retire: () => void): void;
	release(): Promise<void>;
}

/** A committed receipt never calls this path. Admission, the one ticket claim and
 * the final pre-effect fence each take the source lock before the operation lock. */
export class ManagedDispatch {
	readonly #controls: ManagedControls;
	readonly #authority: ManagedAuthority;
	readonly #queue: Pick<QueuePort, "run">;
	readonly #waiting = new Set<() => Promise<void>>();
	constructor(
		controls: ManagedControls,
		authority: ManagedAuthority,
		queue: Pick<QueuePort, "run">,
	) {
		this.#controls = controls;
		this.#authority = authority;
		this.#queue = queue;
	}
	dispose() {
		// An earlier turn may never release the queue. Close waiting jobs now;
		// started invocations own their pins until settlement.
		for (const retire of this.#waiting)
			void retire().catch(() => this.#controls.invalidate());
	}
	enqueue(job: Queued) {
		const {
			op,
			authorization: { source },
		} = job;
		const {
			payload: { call },
		} = op.binding;
		if (op.decision?.choice !== "approve") {
			void job.release();
			return;
		}
		const { requestId } = op.decision;
		const { signal } = job;
		let running: Promise<void> | undefined;
		let releaseAdmission: (() => void) | undefined;
		const release = async () => {
			try {
				releaseAdmission?.();
			} finally {
				await job.release();
			}
		};
		const finish = async () => {
			try {
				// Only a still-queued row can go stale. Never reissue a dispatched row.
				await this.#controls.close(op, "invalidate");
			} finally {
				try {
					await release();
				} finally {
					this.#controls.end(op.key.ref);
				}
			}
		};
		const retire = () => {
			this.#waiting.delete(retire);
			running ??= finish();
			return running;
		};
		this.#waiting.add(retire);
		// A terminal row and its delivered abort can precede attachment.
		// Claim the same slot as run() before starting any asynchronous work.
		// Never wait here for the pin's lane: an earlier COMMIT reply on that
		// lane may itself be waiting for a concurrent Stop retry to return.
		job.onTerminal(() => {
			if (!this.#waiting.delete(retire)) return;
			running = release().finally(() => this.#controls.invalidate());
			void running.catch(() => undefined);
		});
		const run = () => {
			if (signal.aborted || !this.#waiting.delete(retire))
				return Promise.resolve();
			running = this.#run(job, signal).finally(finish);
			// An adapter may return or throw without awaiting the work it started.
			void running.catch(() => undefined);
			return running;
		};
		const enqueue = () => {
			if (!source.enqueue) return this.#queue.run(call.session, run);
			// The queue may need to commit its own admission before calling run.
			// Re-prove the decision there without granting access to the ticket.
			let live = job.authorization;
			const current = () =>
				!signal.aborted &&
				this.#controls.valid(op) &&
				job.authorization.current() &&
				live.current() &&
				this.#authority.current(op.binding, source);
			return source.enqueue(structuredClone(call), requestId, signal, run, {
				current,
				recheck: async (tx) => {
					if (!current()) return false;
					const checked = await this.#authority.renew(
						tx,
						op,
						job.check,
						job.authorization,
					);
					if (!checked) return false;
					live = checked;
					return current();
				},
			});
		};
		void (async () => {
			try {
				if (this.#controls.closed) return;
				const { admission } = job.check;
				if (!admission) return;
				const lifetime = this.#authority.proofs.lifetime(admission);
				// A pre-attachment Stop has already retired the ticket. Still
				// deliver its aborted signal to the queue, without a new hold.
				if (lifetime && this.#waiting.has(retire)) {
					releaseAdmission = lifetime.retain(admission);
					if (typeof releaseAdmission !== "function") return;
				}
				await enqueue();
			} finally {
				await retire();
			}
		})().catch(() => this.#controls.invalidate());
	}

	async #run(
		{ op, ticket, check, authorization }: Queued,
		signal: AbortSignal,
	) {
		const { source, actor } = authorization;
		const { store } = this.#controls;
		const { binding, key } = op;
		const authority = this.#authority;
		let live = authorization;
		const prompt = authorization.access.approvedPrompt;
		const current = () =>
			!signal.aborted &&
			this.#controls.valid(op) &&
			authorization.current() &&
			live.current() &&
			authority.current(binding, source) &&
			live.access.approvedPrompt === prompt;
		const allowed = async (tx: TransactionSQL, kind: "dispatch" | "effect") => {
			const auth = await authority.admit(tx, op, { ...check, kind });
			if (!auth || !isDeepStrictEqual(actor, auth.actor)) return false;
			live = auth;
			return current();
		};
		if (
			!current() ||
			!(await this.#controls.transaction(async (tx) => {
				if (!(await allowed(tx, "dispatch"))) return false;
				// The queue can be the first reader after its session lock was lost.
				return (
					isDeepStrictEqual(await this.#controls.read(tx, op), op) && current()
				);
			})) ||
			!current()
		)
			return;
		let claimed = false;
		const claim = async () => {
			if (!current()) return false;
			claimed = await store.claim(
				ticket,
				(work) =>
					this.#controls.transaction(async (tx) => {
						if (await allowed(tx, "dispatch")) return work(tx);
					}),
				async (tx, row) =>
					(await reconcile(tx, store, row))?.phase === "queued" && current(),
			);
			if (!claimed || !current()) return false;
			const stillLive = await this.#controls.transaction(async (tx) => {
				if (!(await allowed(tx, "effect"))) return false;
				const row = await this.#controls.read(tx, op);
				return (
					row?.phase === "dispatched" &&
					isDeepStrictEqual(row.decision, op.decision) &&
					current()
				);
			});
			return stillLive && current();
		};
		let result: "succeeded" | "failed" | "unknown" | "stopped" = "unknown";
		try {
			const { status } = await authority.sessions.invoke({
				binding,
				source,
				actor,
				invocationId: ticket.invocationId,
				prompt,
				signal,
				current,
				claim,
			});
			result =
				status === "stale" ? "failed" : status === "spent" ? "unknown" : status;
		} finally {
			if (claimed)
				await this.#controls.transaction((tx) =>
					store.finish(tx, key, ticket.invocationId, result),
				);
		}
	}
}

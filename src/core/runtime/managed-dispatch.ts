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
	release(): Promise<void>;
}

/** A committed receipt never calls this path. Admission, the one ticket claim and
 * the final pre-effect fence each take the source lock before the operation lock. */
export class ManagedDispatch {
	readonly #controls: ManagedControls;
	readonly #authority: ManagedAuthority;
	readonly #queue: Pick<QueuePort, "run">;
	constructor(
		controls: ManagedControls,
		authority: ManagedAuthority,
		queue: Pick<QueuePort, "run">,
	) {
		this.#controls = controls;
		this.#authority = authority;
		this.#queue = queue;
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
		const signal = this.#controls.attach(op.key.ref);
		let accepting = true;
		let running: Promise<void> | undefined;
		const finish = async () => {
			try {
				// Only a still-queued row can go stale. Never reissue a dispatched row.
				await this.#controls.close(op, "invalidate");
			} finally {
				try {
					await job.release();
				} finally {
					this.#controls.end(op.key.ref);
				}
			}
		};
		const run = () => {
			if (!accepting || signal.aborted) return Promise.resolve();
			accepting = false;
			running = this.#run(job, signal).finally(finish);
			// An adapter may return or throw without awaiting the work it started.
			void running.catch(() => undefined);
			return running;
		};
		const enqueue = () =>
			source.enqueue
				? source.enqueue(structuredClone(call), requestId, signal, run)
				: this.#queue.run(call.session, run);
		void (async () => {
			try {
				await enqueue();
			} finally {
				accepting = false;
				await (running ?? finish());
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

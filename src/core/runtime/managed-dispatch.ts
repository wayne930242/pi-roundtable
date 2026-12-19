import { isDeepStrictEqual } from "node:util";
import type { TransactionSQL } from "bun";
import type { QueuePort } from "../contract/channels.ts";
import type { ManagedCheck } from "../plugin-api/managed-approvals.ts";
import type { DispatchTicket } from "./approval-operation-store.ts";
import type { Authorization, ManagedAuthority } from "./managed-authority.ts";
import type { ManagedControls } from "./managed-controls.ts";
import type { RecordOfCall } from "./managed-record.ts";

interface Queued {
	op: RecordOfCall;
	ticket: DispatchTicket;
	check: ManagedCheck;
	authorization: Authorization;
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
		if (op.decision?.choice !== "approve") return;
		const { requestId } = op.decision;
		const signal = this.#controls.attach(op.key.ref);
		let started = false;
		const run = async () => {
			if (started || signal.aborted) return;
			started = true;
			await this.#run(job, signal);
		};
		const enqueue = () =>
			source.enqueue
				? source.enqueue(structuredClone(call), requestId, signal, run)
				: this.#queue.run(call.session, run);
		void (async () => {
			try {
				await enqueue();
			} finally {
				started = true;
				// Burn a queue rejection, revoked admission or uncertain claim. Only a
				// still-queued row can go stale; a dispatched row cannot be reissued.
				try {
					await this.#controls.close(op, "invalidate");
				} finally {
					this.#controls.end(op.key.ref);
				}
			}
		})().catch(() => this.#controls.invalidate());
	}

	async #run(
		{ op, ticket, check, authorization }: Queued,
		signal: AbortSignal,
	) {
		const { source, actor } = authorization;
		const { store, sql } = this.#controls;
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
			!(await sql.begin(async (tx) => {
				if (!(await allowed(tx, "dispatch"))) return false;
				return isDeepStrictEqual(await store.read(tx, key), op) && current();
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
					sql.begin(async (tx) => {
						if (await allowed(tx, "dispatch")) return work(tx);
					}),
				async () => current(),
			);
			if (!claimed || !current()) return false;
			const stillLive = await sql.begin(async (tx) => {
				if (!(await allowed(tx, "effect"))) return false;
				const row = await store.read(tx, key);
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
				await sql.begin((tx) =>
					store.finish(tx, key, ticket.invocationId, result),
				);
		}
	}
}

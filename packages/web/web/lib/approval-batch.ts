import type { ApprovalDetail } from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import type { ApprovalIndex } from "./approval-index.ts";

export function temporary(error: unknown) {
	return (
		!(error instanceof ApiFailure) ||
		!error.status ||
		error.status >= 500 ||
		error.status === 408 ||
		error.status === 429
	);
}

/** A watch added during the batch needs its own read. Neither an unrelated
 * retry nor the lifetime of a submission lock says how this lookup ended. */
export class ReceiptChecks {
	readonly #watched = new Set<string>();
	readonly #denied = new Set<string>();

	constructor(
		watch: Iterable<string>,
		list: ApprovalIndex,
		verify: ReadonlySet<string>,
	) {
		for (const ref of watch)
			if (!list.byRef.has(ref) || verify.has(ref)) this.#watched.add(ref);
	}

	/** Do not wait for unrelated reads to finish before withdrawing this dialog. */
	deny(ref: string, held: ApprovalIndex | undefined) {
		if (!held || !this.#watched.has(ref)) return;
		this.#denied.add(ref);
		const misses = new Map(held.misses);
		misses.set(ref, "missing");
		return { ...held, misses };
	}

	settle(
		requested: ReadonlySet<string>,
		confirmed: ReadonlyMap<string, ApprovalDetail>,
		next: ApprovalIndex,
	) {
		const misses = new Map<string, "missing" | "retrying">();
		for (const ref of this.#watched) {
			if (next.byRef.has(ref)) continue;
			const retry =
				requested.has(ref) && !confirmed.has(ref) && !this.#denied.has(ref);
			misses.set(ref, retry ? "retrying" : "missing");
		}
		return misses;
	}
}

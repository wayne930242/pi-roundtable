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
		if (!held) return;
		const watched = this.#watched.has(ref);
		if (!watched && !held.inline.has(ref)) return;
		this.#denied.add(ref);
		const misses = new Map(held.misses);
		if (watched) misses.set(ref, "missing");
		const inline = new Map(held.inline);
		inline.delete(ref);
		return {
			...held,
			misses,
			inline,
			checkingPrompts: new Map(
				[...(held.checkingPrompts ?? [])].filter(([, id]) => id !== ref),
			),
			open: held.open.filter((card) => card.ref !== ref),
			byRef: new Map([...held.byRef].filter(([id]) => id !== ref)),
			byPrompt: new Map(
				[...held.byPrompt].filter(([, card]) => card.ref !== ref),
			),
		};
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

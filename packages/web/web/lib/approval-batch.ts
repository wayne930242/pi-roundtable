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
		held: ApprovalIndex | undefined,
		locallyExpired: (card: ApprovalDetail) => boolean,
	) {
		const misses = new Map<string, "missing" | "retrying" | "clock">();
		const clock = new Set<string>();
		for (const [ref, detail] of confirmed) {
			if (!next.byRef.has(ref) && locallyExpired(detail)) clock.add(ref);
		}
		// One follow-up per continuous clock discrepancy, even for inline-only cards.
		// Keep the position during that read, but don't leave an indefinite spinner.
		const retry = new Set([...clock].filter((ref) => !held?.clock?.has(ref)));
		if (retry.size && held) {
			const inline = new Map(next.inline);
			for (const ref of retry) {
				const at = held.inline.get(ref);
				if (at !== undefined) inline.set(ref, at);
			}
			next.inline = inline;
			const prompts = new Map(
				[...(held.checkingPrompts ?? [])].filter(([, ref]) => retry.has(ref)),
			);
			for (const [prompt, card] of held.byPrompt) {
				if (retry.has(card.ref)) prompts.set(prompt, card.ref);
			}
			next.checkingPrompts = prompts;
		}
		next.clock = clock;
		for (const ref of this.#watched) {
			if (next.byRef.has(ref) || retry.has(ref)) continue;
			const temporary =
				requested.has(ref) && !confirmed.has(ref) && !this.#denied.has(ref);
			misses.set(
				ref,
				clock.has(ref) ? "clock" : temporary ? "retrying" : "missing",
			);
		}
		next.misses = misses;
		return retry.size > 0;
	}
}

import type { ApprovalDetail, ApprovalSnapshot } from "../../src/api-types.ts";

const DEADLINE_MS = 10_000;
const MAX_DETAILS = 8;

/** One deadline for a snapshot and its follow-ups, including body consumption.
 * Abort releases the transport; the race also settles a non-cooperating reader. */
export class ApprovalRead {
	readonly #controller = new AbortController();
	readonly #cancel = new Promise<never>((_, reject) => {
		const { signal } = this.#controller;
		signal.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
	});
	readonly #timer = setTimeout(() => this.abort(), DEADLINE_MS);

	constructor(
		private readonly request: <T>(
			path: string,
			signal: AbortSignal,
		) => Promise<T>,
	) {}

	abort() {
		this.#controller.abort();
		this.finish();
	}
	finish() {
		clearTimeout(this.#timer);
	}
	#get<T>(path: string) {
		return Promise.race([
			this.request<T>(path, this.#controller.signal),
			this.#cancel,
		]);
	}
	list() {
		return this.#get<ApprovalSnapshot>("");
	}

	/** Keep successful replies if a sibling stalls. Report denials at once so
	 * the old view cannot keep displaying a withdrawn receipt until timeout. */
	async details(
		refs: Set<string>,
		temporary: (error: unknown) => boolean,
		denied: (ref: string) => void,
	) {
		const confirmed = new Map<string, ApprovalDetail>();
		let retry = false;
		const queue = refs.values();
		const worker = async () => {
			while (!this.#controller.signal.aborted) {
				const { value: ref, done } = queue.next();
				if (done) return;
				try {
					const detail = await this.#get<ApprovalDetail>(`/${ref}`);
					// A truncated success body is neither a receipt nor a refusal.
					if (detail?.ref === ref) confirmed.set(ref, detail);
					else retry = true;
				} catch (error) {
					if (temporary(error)) retry = true;
					else denied(ref);
				}
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(MAX_DETAILS, refs.size) }, worker),
		);
		return { confirmed, retry, deferred: [...queue] };
	}
}

/** Discord checks nonces per author, not per channel. Model its “past few minutes” as five. */
export class RecentBotPosts<T> {
	readonly #posted = new Map<string, { at: number; value: T }>();

	post(nonce: string | undefined, clock: () => number, create: () => T): T {
		if (nonce === undefined) return create();
		const now = clock();
		for (const [key, post] of this.#posted)
			if (now - post.at >= 5 * 60_000) this.#posted.delete(key);
		const posted = this.#posted.get(nonce);
		if (posted) return posted.value;
		const value = create();
		this.#posted.set(nonce, { at: now, value });
		return value;
	}
}

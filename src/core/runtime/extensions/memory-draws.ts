/**
 * The tool calls a session runs at once, and those of them that drew on the reader's memory while
 * they ran, such as one whose task's worker read it: their results hold that memory too.
 */
export class MemoryDraws {
	readonly #running = new Set<string>();
	/** The call each running call was made by, when another tool made it. */
	readonly #parents = new Map<string, string>();
	readonly #drawn = new Set<string>();

	/**
	 * Something run within these calls, outermost first, read the reader's memory: the calls of
	 * this session among them draw on it, and so do the calls that made them. Called from outside
	 * every call of this session, it cannot say whose, so every call running now draws on it.
	 */
	drawn(within: readonly string[]): void {
		const own = within.filter((id) => this.#running.has(id));
		if (own.length === 0) {
			for (const id of this.#running) this.#drawn.add(id);
			return;
		}
		for (const id of own)
			for (
				let at: string | undefined = id;
				at !== undefined && this.#running.has(at);
				at = this.#parents.get(at)
			)
				this.#drawn.add(at);
	}

	start(toolCallId: string, parentToolCallId?: string): void {
		this.#running.add(toolCallId);
		if (parentToolCallId !== undefined)
			this.#parents.set(toolCallId, parentToolCallId);
	}

	/** Whether the call drew on the reader's memory; it is forgotten, as it ended. */
	end(toolCallId: string): boolean {
		this.#running.delete(toolCallId);
		this.#parents.delete(toolCallId);
		return this.#drawn.delete(toolCallId);
	}
}

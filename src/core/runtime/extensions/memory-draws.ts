import { joinedSeal, type PrivateSeal } from "../../domain/private-tools.ts";
import { runningCalls } from "../tool-call-scope.ts";

/**
 * The tool calls a session runs at once, and those of them that drew on the reader's memory while
 * they ran, such as one whose task's worker read it, or on a private tool's call made within them:
 * their results hold that memory or data too.
 */
export class MemoryDraws {
	readonly #running = new Set<string>();
	/** The call each running call was made by, when another tool made it. */
	readonly #parents = new Map<string, string>();
	readonly #drawn = new Set<string>();
	/** What the private calls made within each call sealed. */
	readonly #seals = new Map<string, PrivateSeal>();
	/** A worker's: hands what its calls sealed to the calls that started it. */
	readonly #report: ((seal: PrivateSeal) => void) | undefined;

	/** `startedBy` is a worker's: the draws of the session whose running call starts it now. */
	constructor(startedBy?: MemoryDraws) {
		if (!startedBy) return;
		const within = runningCalls();
		this.#report = (seal) => {
			startedBy.#hold(within, seal);
			startedBy.#report?.(seal);
		};
	}

	/**
	 * The calls of this session among `within`, and those that made them. Asked from outside every
	 * call of this session, it cannot say which, so it answers every call running now.
	 */
	#around(within: readonly string[]): ReadonlySet<string> {
		const own = within.filter((id) => this.#running.has(id));
		if (own.length === 0) return new Set(this.#running);
		const around = new Set<string>();
		for (const id of own)
			for (
				let at: string | undefined = id;
				at !== undefined && this.#running.has(at);
				at = this.#parents.get(at)
			)
				around.add(at);
		return around;
	}

	#hold(within: readonly string[], seal: PrivateSeal): void {
		for (const id of this.#around(within)) {
			const held = this.#seals.get(id);
			this.#seals.set(id, held ? joinedSeal(held, seal) : seal);
		}
	}

	/**
	 * Something run within these calls, outermost first, read the reader's memory: the calls of
	 * this session among them draw on it, and so do the calls that made them. Called from outside
	 * every call of this session, it cannot say whose, so every call running now draws on it.
	 */
	drawn(within: readonly string[]): void {
		for (const id of this.#around(within)) this.#drawn.add(id);
	}

	/** A private call ended: the call that made it holds what it sealed, and so do those that started this worker. */
	sealed(seal: PrivateSeal, parentToolCallId: string | undefined): void {
		if (parentToolCallId !== undefined) this.#hold([parentToolCallId], seal);
		this.#report?.(seal);
	}

	start(toolCallId: string, parentToolCallId?: string): void {
		this.#running.add(toolCallId);
		if (parentToolCallId !== undefined)
			this.#parents.set(toolCallId, parentToolCallId);
	}

	/** What the private calls made within the call sealed, if any; asked once, before it ends. */
	takeSeal(toolCallId: string): PrivateSeal | undefined {
		const seal = this.#seals.get(toolCallId);
		this.#seals.delete(toolCallId);
		return seal;
	}

	/** Whether the call drew on the reader's memory; it is forgotten, as it ended. */
	end(toolCallId: string): boolean {
		this.#running.delete(toolCallId);
		this.#parents.delete(toolCallId);
		return this.#drawn.delete(toolCallId);
	}
}

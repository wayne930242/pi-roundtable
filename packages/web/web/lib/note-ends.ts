import type { PocketAct } from "../../src/api-types.ts";
import { type TaskTalk, waitsForAnswer } from "./pocket-acts.ts";

/** A task's conversation as the page has it. */
export interface TaskRead extends Omit<TaskTalk, "ended"> {
	/** A turn runs in it now. */
	typing: boolean;
	/** When the last reading of the messages began, also one that failed, by `performance.now()`. */
	read: number;
}

/**
 * Which turns of a task's conversation are over with their answers read. An act itself says only that
 * its turn posted nothing. The rule for every other: once the messages were asked for after the page
 * knew the act and saw nothing run, an answer that is not among them does not come. A reading that
 * failed counts too, so nothing waits for good.
 */
export class TurnEnds {
	readonly ended = new Set<string>();
	/** When the page first knew each act. */
	readonly #known = new Map<string, number>();
	/** Since when nothing runs. */
	#rest: number | undefined;
	/** A reading has to begin after this for all that waits. */
	#wanted = Number.NEGATIVE_INFINITY;
	#asked = Number.NEGATIVE_INFINITY;

	look(acts: Iterable<PocketAct>, talk: TaskRead): void {
		const now = performance.now();
		this.#rest = talk.typing ? undefined : (this.#rest ?? now);
		for (const act of acts) {
			const known = this.#known.get(act.id) ?? now;
			this.#known.set(act.id, known);
			if (this.#rest === undefined) continue;
			const since = Math.max(this.#rest, known);
			if (talk.read >= since) this.ended.add(act.id);
			else if (waitsForAnswer(act, { ...talk, ended: this.ended }))
				this.#wanted = Math.max(this.#wanted, since);
		}
	}

	/** Whether the messages are to be read again for what waits; true once for each wait. */
	due(): boolean {
		if (this.#asked >= this.#wanted) return false;
		this.#asked = performance.now();
		return true;
	}
}

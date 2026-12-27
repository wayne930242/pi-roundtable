/** What started a turn that no person's message started, by the name its owner knows it under. */
export interface TurnCause {
	/** A due schedule, a post from outside such as a webhook's, or a report of work done elsewhere. */
	kind: "schedule" | "hook" | "report";
	/** The schedule's title, the webhook's name, or the report's. */
	name: string;
}

/** How a turn ended, as its conversation shows it. */
export interface TurnEnding {
	/**
	 * The last message its answer was posted as, by the surface's own id (`InboundMessage.messageId`);
	 * null when the turn posted none. Absent when that is not known: the surface does not say, or the
	 * answer is one of a task's conversation, which is no surface's message.
	 */
	reply?: string | null;
}

/** A turn as a whole: the same object for every call it makes, and another one for any other turn. */
export interface TurnHandle {
	/**
	 * What started the turn, from the host's own record of it. Absent for a turn a person's message
	 * started, and for what such a turn started in turn. It is a label and grants nothing: whom the
	 * turn acts for is its `speaker`.
	 */
	readonly cause?: TurnCause;
	/** The surface supplied text on the person's behalf, for example from a button. */
	readonly generated?: true;
	/**
	 * In a task's conversation, the id its history keeps the turn's messages under
	 * (`TaskHistoryPage`), known before the turn runs. Absent for any other turn.
	 */
	readonly turnId?: string;
	/**
	 * Calls `listener` once, when the turn has ended and its answer is posted, however it ended: with
	 * an answer, with nothing to say, with an error, or stopped. The conversation's next turn waits for
	 * it, for a few seconds at most, so it must not wait for one. A listener added after the end is
	 * called at once. A host that is gone before the turn ends calls none.
	 */
	onEnd(listener: (ending: TurnEnding) => void | Promise<void>): void;
}

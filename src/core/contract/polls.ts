import type { ChannelKey } from "../domain/sessions.ts";

/** What a surface's native polls hold: the most answers, characters, and time it takes. */
export interface PollLimits {
	/** The most answers one poll offers; at least 2. */
	answers: number;
	/** The most characters of the question. */
	questionChars: number;
	/** The most characters of one answer. */
	answerChars: number;
	/** The longest a poll may stay open, in ms. */
	maxDurationMs: number;
}

/** A poll to post: its question, its answers in order, and when it closes. */
export interface SurfacePoll {
	question: string;
	answers: readonly string[];
	/** Whether a voter may pick more than one answer. */
	multi: boolean;
	/**
	 * When the poll should close. A surface that counts its time more coarsely, such as Discord in
	 * whole hours, keeps it open at least this long; the host ends it at this time with `end`.
	 */
	closesAt: Date;
}

/** One person who voted, as the surface shows them: their id on the network and their display name. */
export interface PollVoter {
	id: string;
	name: string;
}

/** A poll's count once it ended, one entry per answer in the order the answers were posted. */
export interface PollResults {
	answers: {
		text: string;
		votes: number;
		/** Who chose it, as many as the surface lists (Discord lists at most 100). */
		voters: PollVoter[];
		/** True when `voters` lists fewer people than `votes` counts. */
		votersCut: boolean;
	}[];
	/**
	 * How many people voted: the sum of the votes of a single-choice poll, and the distinct voters
	 * listed of a multiple-choice one, which undercounts when a list was cut.
	 */
	totalVoters: number;
}

/**
 * A surface's native polls, which an agent posts with `poll_create`: anyone who can see the channel
 * votes, and the host reads the results once it ends. A surface without them makes the poll tools
 * refuse.
 */
export interface SurfacePolls {
	readonly limits: PollLimits;
	/**
	 * Posts the poll in the channel; resolves to the surface's own id of it, which `end` and
	 * `results` take. Rejects with a plain message when the surface refuses, such as for a missing
	 * permission.
	 */
	post(channel: ChannelKey, poll: SurfacePoll): Promise<{ pollId: string }>;
	/** Closes the poll to new votes; a poll already ended, or deleted, resolves as well. */
	end(channel: ChannelKey, pollId: string): Promise<void>;
	/**
	 * The poll's count, read after `end`; `"gone"` when its message was deleted or its channel is no
	 * longer there. Rejects when it cannot be read now, so the host tries again later.
	 */
	results(channel: ChannelKey, pollId: string): Promise<PollResults | "gone">;
}

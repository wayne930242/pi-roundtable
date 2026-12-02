import type {
	PollLimits,
	PollResults,
	PollVoter,
	SurfacePoll,
	SurfacePolls,
} from "../contract/polls.ts";
import type { ChannelKey } from "../domain/sessions.ts";

/** One poll a fake surface holds: what was posted, and what happened to it since. */
export interface FakePoll extends SurfacePoll {
	id: string;
	channel: ChannelKey;
	/** Each answer's voters, by the answer's index. */
	votes: PollVoter[][];
	ended: boolean;
	/** How often `end` was called for it. */
	endCalls: number;
	deleted: boolean;
}

/** In-memory native polls, with the hands of the people who vote and delete. */
export interface FakeSurfacePolls extends SurfacePolls {
	/** Every poll posted, oldest first. */
	readonly posted: FakePoll[];
	/** Someone votes for the answer at `index`; ignored once the poll ended. */
	vote(pollId: string, index: number, voter: PollVoter): void;
	/** Someone deletes the poll's message. */
	remove(pollId: string): void;
	/** The next `count` calls of `end` or `results` reject, as an outage would. */
	failNext(count?: number): void;
	/** Every post from now rejects with the message, as a missing permission would. */
	refusePosts(message: string): void;
}

/** Discord's limits, which the fake keeps unless told otherwise. */
export const FAKE_POLL_LIMITS: PollLimits = {
	answers: 10,
	questionChars: 300,
	answerChars: 55,
	maxDurationMs: 768 * 3_600_000,
};

/**
 * Native polls held in memory, which keep the poll part of the surface contract: `end` twice is
 * harmless, results read after the end list each answer's votes and voters (at most
 * `votersListed` each, as Discord lists 100), and a deleted poll reads `"gone"`.
 */
export function fakeSurfacePolls(
	options: { limits?: Partial<PollLimits>; votersListed?: number } = {},
): FakeSurfacePolls {
	const posted: FakePoll[] = [];
	const listed = options.votersListed ?? 100;
	let failures = 0;
	let refusal: string | undefined;
	const find = (channel: ChannelKey | undefined, id: string) =>
		posted.find(
			(poll) =>
				poll.id === id && (channel === undefined || poll.channel === channel),
		);
	const fail = () => {
		if (failures === 0) return;
		failures -= 1;
		throw new Error("the fake surface is unreachable");
	};
	return {
		limits: { ...FAKE_POLL_LIMITS, ...options.limits },
		posted,
		post: async (channel, poll) => {
			if (refusal !== undefined) throw new Error(refusal);
			const made: FakePoll = {
				...poll,
				answers: [...poll.answers],
				id: `fake-poll-${posted.length + 1}`,
				channel,
				votes: poll.answers.map(() => []),
				ended: false,
				endCalls: 0,
				deleted: false,
			};
			posted.push(made);
			return { pollId: made.id };
		},
		end: async (channel, pollId) => {
			fail();
			const poll = find(channel, pollId);
			if (!poll) return;
			poll.endCalls += 1;
			poll.ended = true;
		},
		results: async (channel, pollId): Promise<PollResults | "gone"> => {
			fail();
			const poll = find(channel, pollId);
			if (!poll || poll.deleted) return "gone";
			const answers = poll.answers.map((text, index) => {
				const voters = poll.votes[index] ?? [];
				return {
					text,
					votes: voters.length,
					voters: voters.slice(0, listed),
					votersCut: voters.length > listed,
				};
			});
			const totalVoters = poll.multi
				? new Set(answers.flatMap((answer) => answer.voters.map((v) => v.id)))
						.size
				: answers.reduce((sum, answer) => sum + answer.votes, 0);
			return { answers, totalVoters };
		},
		vote: (pollId, index, voter) => {
			const poll = find(undefined, pollId);
			if (!poll || poll.ended || poll.deleted) return;
			if (!poll.multi)
				for (const voters of poll.votes) {
					const at = voters.findIndex((v) => v.id === voter.id);
					if (at >= 0) voters.splice(at, 1);
				}
			poll.votes[index]?.push(voter);
		},
		remove: (pollId) => {
			const poll = find(undefined, pollId);
			if (poll) poll.deleted = true;
		},
		failNext: (count = 1) => {
			failures += count;
		},
		refusePosts: (message) => {
			refusal = message;
		},
	};
}

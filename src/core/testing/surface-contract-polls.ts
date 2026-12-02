import { describe, test } from "bun:test";
import type { PollVoter, SurfacePolls } from "../contract/polls.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { expectThat } from "./surface-contract-support.ts";

/**
 * A surface's native polls under the contract, in one of its channels, and the hands of the people
 * there: they vote, when the subject can make them, and delete a poll's message.
 */
export interface PollsContractSubject {
	polls: SurfacePolls;
	channel: ChannelKey;
	/** Someone votes for the answer at `index` of an open poll; without it the counts are not checked. */
	vote?(pollId: string, index: number, voter: PollVoter): Promise<void>;
	/** Someone deletes the poll's message. */
	remove(pollId: string): Promise<void>;
	close?(): Promise<void>;
}

const HOUR_MS = 3_600_000;

const ask = (answers: readonly string[], hours = 1) => ({
	question: "Which day?",
	answers,
	multi: false,
	closesAt: new Date(Date.now() + hours * HOUR_MS),
});

/** The poll checks; each runs on a fresh subject. */
export const POLL_CHECKS: readonly {
	name: string;
	run(subject: PollsContractSubject): Promise<void>;
}[] = [
	{
		name: "posts a poll, and ends it twice without failing",
		run: async ({ polls, channel }) => {
			const { pollId } = await polls.post(channel, ask(["Mon", "Tue"]));
			expectThat(pollId !== "", "a posted poll has an id");
			await polls.end(channel, pollId);
			await polls.end(channel, pollId);
		},
	},
	{
		name: "reads the results after the end: every answer in order, with its votes and voters",
		run: async ({ polls, channel, vote }) => {
			const { pollId } = await polls.post(channel, ask(["Mon", "Tue", "Wed"]));
			if (vote) {
				await vote(pollId, 1, { id: "100000000000000001", name: "Ann" });
				await vote(pollId, 1, { id: "100000000000000002", name: "Bob" });
				await vote(pollId, 0, { id: "100000000000000003", name: "Cy" });
			}
			await polls.end(channel, pollId);
			const results = await polls.results(channel, pollId);
			expectThat(results !== "gone", "an ended poll still has its results");
			if (results === "gone") return;
			expectThat(
				results.answers.map((answer) => answer.text).join() === "Mon,Tue,Wed",
				`the answers read ${JSON.stringify(results.answers.map((a) => a.text))}`,
			);
			if (!vote) return;
			expectThat(
				results.answers.map((answer) => answer.votes).join() === "1,2,0",
				`the votes read ${JSON.stringify(results.answers.map((a) => a.votes))}`,
			);
			expectThat(
				results.answers[1]?.voters
					.map((voter) => voter.name)
					.sort()
					.join() === "Ann,Bob",
				"an answer lists who voted for it",
			);
			expectThat(
				results.answers.every((answer) => !answer.votersCut),
				"a short list of voters is not cut",
			);
			expectThat(
				results.totalVoters === 3,
				`${results.totalVoters} voters counted`,
			);
		},
	},
	{
		name: "a deleted poll reads gone, and ending it does not fail",
		run: async ({ polls, channel, remove }) => {
			const { pollId } = await polls.post(channel, ask(["Mon", "Tue"]));
			await remove(pollId);
			await polls.end(channel, pollId);
			expectThat(
				(await polls.results(channel, pollId)) === "gone",
				"a deleted poll reads gone",
			);
		},
	},
	{
		name: "takes a poll at its limits: the most answers, the longest texts, the longest time",
		run: async ({ polls, channel }) => {
			const { limits } = polls;
			expectThat(limits.answers >= 2, "a poll offers at least two answers");
			const answers = Array.from({ length: limits.answers }, (_, i) =>
				`${i}`.padEnd(limits.answerChars, "x"),
			);
			const { pollId } = await polls.post(channel, {
				question: "q".repeat(limits.questionChars),
				answers,
				multi: true,
				closesAt: new Date(Date.now() + limits.maxDurationMs),
			});
			await polls.end(channel, pollId);
		},
	},
];

/** Runs one poll check on a fresh subject, and closes it. */
export async function runPollCheck(
	check: (typeof POLL_CHECKS)[number],
	make: () => Promise<PollsContractSubject>,
): Promise<void> {
	const subject = await make();
	try {
		await check.run(subject);
	} finally {
		await subject.close?.();
	}
}

/**
 * Registers only the poll part of the surface contract, for a surface's `polls` tested apart from
 * the surface, such as Discord's against an emulated Discord: a poll is posted, ended twice without
 * failing, read after the end with every answer in order (and, where the subject can vote, the
 * votes and voters), read `"gone"` once deleted, and taken at the surface's own limits.
 */
export function describePollsContract(
	name: string,
	make: () => Promise<PollsContractSubject>,
): void {
	describe(`${name} keeps the poll contract`, () => {
		for (const check of POLL_CHECKS)
			test(check.name, async () => {
				await runPollCheck(check, make);
			});
	});
}

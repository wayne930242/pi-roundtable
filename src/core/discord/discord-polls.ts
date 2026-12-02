import {
	type Client,
	DiscordAPIError,
	type Message,
	RESTJSONErrorCodes,
} from "discord.js";
import type {
	PollLimits,
	PollResults,
	SurfacePolls,
} from "../contract/polls.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import { sendableChannel } from "./discord-replies.ts";

const HOUR_MS = 3_600_000;

/** Discord counts a poll's duration in whole hours, from 1 to 32 days. */
const MAX_HOURS = 768;

/** The most voters Discord lists of one answer in one request. */
export const DISCORD_VOTERS_LISTED = 100;

/** Discord's own limits on a poll. */
export const DISCORD_POLL_LIMITS: PollLimits = {
	answers: 10,
	questionChars: 300,
	answerChars: 55,
	maxDurationMs: MAX_HOURS * HOUR_MS,
};

export interface DiscordPollsOptions {
	/** How often the results are read again while Discord has not finalized them; default 3. */
	finalizeTries?: number;
	/** The wait between those reads; default 1 s. */
	finalizeWaitMs?: number;
	/** Replaceable in tests. */
	now?: () => Date;
}

const codeOf = (error: unknown) =>
	error instanceof DiscordAPIError ? error.code : undefined;

/** The poll's channel or message is no longer there. */
const isGone = (error: unknown) =>
	codeOf(error) === RESTJSONErrorCodes.UnknownMessage ||
	codeOf(error) === RESTJSONErrorCodes.UnknownChannel;

/** The whole hours Discord keeps a poll open so that it is still open at `closesAt`, within 1 to 768. */
export function discordPollHours(closesAt: Date, now: Date): number {
	const hours = Math.ceil((closesAt.getTime() - now.getTime()) / HOUR_MS);
	return Math.min(MAX_HOURS, Math.max(1, hours));
}

/** A message's poll as results: each answer in order, with its count and at most 100 voters. */
async function resultsOf(message: Message): Promise<PollResults> {
	const poll = message.poll;
	if (!poll) throw new Error(`message ${message.id} holds no poll`);
	const answers = await Promise.all(
		[...poll.answers.values()]
			.sort((a, b) => a.id - b.id)
			.map(async (answer) => {
				const users = await answer.voters.fetch({
					limit: DISCORD_VOTERS_LISTED,
				});
				const voters = [...users.values()].map((user) => ({
					id: user.id,
					name: user.globalName ?? user.username,
				}));
				const votes = Math.max(answer.voteCount, voters.length);
				return {
					text: answer.text ?? "",
					votes,
					voters,
					votersCut: votes > voters.length,
				};
			}),
	);
	const totalVoters = poll.allowMultiselect
		? new Set(answers.flatMap((answer) => answer.voters.map((v) => v.id))).size
		: answers.reduce((sum, answer) => sum + answer.votes, 0);
	return { answers, totalVoters };
}

/**
 * Discord's native polls, through the client as it is when each call is made: a poll is a message
 * in the channel, and its id is the message's. The bot needs Send Polls to post and Read Message
 * History to read the count.
 */
export function discordPolls(
	client: () => Client,
	options: DiscordPollsOptions = {},
): SurfacePolls {
	const now = options.now ?? (() => new Date());
	const tries = options.finalizeTries ?? 3;
	const wait = options.finalizeWaitMs ?? 1_000;
	return {
		limits: DISCORD_POLL_LIMITS,
		post: async (channel: ChannelKey, poll) => {
			const target = await sendableChannel(client(), channel);
			try {
				const message = await target.send({
					poll: {
						question: { text: poll.question },
						answers: poll.answers.map((text) => ({ text })),
						duration: discordPollHours(poll.closesAt, now()),
						allowMultiselect: poll.multi,
					},
				});
				return { pollId: message.id };
			} catch (error) {
				if (codeOf(error) === RESTJSONErrorCodes.MissingPermissions)
					throw new Error(
						"the bot may not post polls in this channel: it needs the Send Polls permission there",
					);
				if (
					codeOf(error) === RESTJSONErrorCodes.InvalidChannelTypeForPollCreation
				)
					throw new Error("Discord takes no polls in this kind of channel");
				throw error;
			}
		},
		end: async (channel, pollId) => {
			try {
				const target = await sendableChannel(client(), channel);
				await target.messages.endPoll(pollId);
			} catch (error) {
				// Ended already, at its own time or by someone, or gone: there is nothing left to end.
				if (codeOf(error) === RESTJSONErrorCodes.PollExpired || isGone(error))
					return;
				throw error;
			}
		},
		results: async (channel, pollId) => {
			try {
				const target = await sendableChannel(client(), channel);
				let message = await target.messages.fetch({
					message: pollId,
					force: true,
				});
				// Discord counts the votes once more after the end; read again until it says it has.
				for (let tried = 1; tried < tries; tried += 1) {
					if (message.poll?.resultsFinalized !== false) break;
					await Bun.sleep(wait);
					message = await target.messages.fetch({
						message: pollId,
						force: true,
					});
				}
				return await resultsOf(message);
			} catch (error) {
				if (isGone(error)) return "gone";
				throw error;
			}
		},
	};
}

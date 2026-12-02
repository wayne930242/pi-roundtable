import { channelOf, type Route } from "./discord-api-emulator-guild.ts";
import { add } from "./discord-api-emulator-messages.ts";
import {
	BOT_ID,
	type EmuChannel,
	type EmuMessage,
	type EmuState,
	formError,
	HttpError,
	messageJson,
	object,
	str,
	unknownMessage,
} from "./discord-api-emulator-state.ts";

const HOUR_MS = 3_600_000;

/** The most voters one request lists; Discord's default is 25. */
const VOTERS_PER_PAGE = 100;

function pollMessage(
	state: EmuState,
	channelId: string | undefined,
	messageId: string | undefined,
): EmuMessage {
	const message = channelOf(state, channelId).messages.find(
		(entry) => entry.id === messageId,
	);
	if (!message) throw unknownMessage();
	return message;
}

/** A poll past its expiry is counted, as Discord counts it on its own. */
function settle(message: EmuMessage): void {
	if (message.poll && message.poll.expiry <= Date.now())
		message.poll.finalized = true;
}

/**
 * A message that holds a poll, as `POST /channels/{id}/messages` with `poll` makes it, in
 * Discord's limits: a question of 1 to 300 characters, 1 to 10 answers of at most 55, and a
 * duration of 1 to 768 whole hours (24 when left out).
 */
export function postPoll(
	state: EmuState,
	channel: EmuChannel,
	body: Record<string, unknown>,
): EmuMessage {
	if (state.pollsRefused?.has(channel.id))
		throw new HttpError(403, 50013, "Missing Permissions");
	const poll = object(body.poll);
	const question = str(object(poll.question).text) ?? "";
	if (question.length < 1 || question.length > 300)
		throw formError(
			"poll.question.text",
			"BASE_TYPE_BAD_LENGTH",
			"Must be between 1 and 300 in length.",
		);
	const answers = Array.isArray(poll.answers) ? poll.answers : [];
	if (answers.length < 1 || answers.length > 10)
		throw formError(
			"poll.answers",
			"BASE_TYPE_BAD_LENGTH",
			"Must be between 1 and 10 in length.",
		);
	const texts = answers.map(
		(answer) => str(object(object(answer).poll_media).text) ?? "",
	);
	if (texts.some((text) => text.length < 1 || text.length > 55))
		throw formError(
			"poll.answers.poll_media.text",
			"BASE_TYPE_BAD_LENGTH",
			"Must be between 1 and 55 in length.",
		);
	const duration = poll.duration === undefined ? 24 : poll.duration;
	if (
		typeof duration !== "number" ||
		!Number.isInteger(duration) ||
		duration < 1 ||
		duration > 768
	)
		throw formError(
			"poll.duration",
			"NUMBER_TYPE_MAX",
			"int value should be between 1 and 768.",
		);
	const { poll: _poll, ...rest } = body;
	return add(
		state,
		channel,
		{
			authorId: BOT_ID,
			poll: {
				question,
				answers: texts.map((text, index) => ({
					id: index + 1,
					text,
					voters: [],
				})),
				multi: poll.allow_multiselect === true,
				expiry: Date.now() + duration * HOUR_MS,
				finalized: false,
			},
		},
		rest,
	);
}

/** Someone votes for an answer of a poll still open; a single-choice poll moves their vote. */
export function votePoll(
	state: EmuState,
	channelId: string,
	messageId: string,
	answerId: number,
	user: { id: string; username: string; global_name?: string },
): void {
	const message = pollMessage(state, channelId, messageId);
	settle(message);
	const poll = message.poll;
	if (!poll) throw new Error("that message holds no poll");
	if (poll.finalized) throw new Error("the poll has ended");
	if (!poll.multi)
		for (const answer of poll.answers)
			answer.voters = answer.voters.filter((voter) => voter.id !== user.id);
	const answer = poll.answers.find((entry) => entry.id === answerId);
	if (!answer) throw new Error(`no answer ${answerId}`);
	answer.voters.push(user);
}

/** Ending a poll early, and listing an answer's voters. */
export function pollRoutes(state: EmuState): Route[] {
	return [
		[
			"POST",
			/^\/channels\/(\d+)\/polls\/(\d+)\/expire$/,
			({ params }) => {
				const message = pollMessage(state, params[0], params[1]);
				if (!message.poll)
					throw new HttpError(400, 520006, "Cannot expire a non-poll message");
				settle(message);
				if (message.poll.finalized)
					throw new HttpError(400, 520001, "Poll expired");
				message.poll.finalized = true;
				message.poll.expiry = Date.now();
				return messageJson(message);
			},
		],
		[
			"GET",
			/^\/channels\/(\d+)\/polls\/(\d+)\/answers\/(\d+)$/,
			({ params, query }) => {
				const message = pollMessage(state, params[0], params[1]);
				const answer = message.poll?.answers.find(
					(entry) => entry.id === Number(params[2]),
				);
				if (!answer) throw unknownMessage();
				const limit = Math.min(
					VOTERS_PER_PAGE,
					Number(query.get("limit") ?? 25),
				);
				const after = query.get("after");
				const voters = [...answer.voters]
					.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
					.filter(
						(voter) => after === null || BigInt(voter.id) > BigInt(after),
					);
				return { users: voters.slice(0, limit) };
			},
		],
	];
}

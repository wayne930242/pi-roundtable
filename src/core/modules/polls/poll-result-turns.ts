import type {
	BackgroundTurn,
	ScheduledOutcome,
} from "../../contract/channels.ts";
import type { ConversationRegistry } from "../../conversations/conversation-registry.ts";
import type { ChannelKey, TurnSelection } from "../../domain/sessions.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ConversationTurns } from "../../routing/conversation-turns.ts";
import { POLL_TARGET } from "../../shared/poll-target.ts";

/** How a claim answers a poll's results in one of its conversations. */
export interface PollResultAnswer {
	/** The conversation's kind, whose persona answers. */
	kind: string;
	/** The tools of the result turn, such as the ones the conversation's own turns carry. */
	selection: TurnSelection;
	/** Where the turn comes from, as the claim's own turns there say it; left out, none. */
	origin?: string;
}

export interface PollResultTurnsOptions {
	/** Runs the turn: the plugin's `context.turns`. */
	turns: Pick<ConversationTurns, "run">;
	/**
	 * The host's conversation registry (`CONVERSATIONS`), read at each turn; undefined on a host
	 * that records none, where every result turn is skipped, since whose conversation it is
	 * cannot be checked.
	 */
	conversations: () => Pick<ConversationRegistry, "get"> | undefined;
	/** How the claim answers a poll's results in a channel; undefined skips the turn. */
	answer(channel: ChannelKey): PollResultAnswer | undefined;
}

/** What a claim spreads into itself to answer poll results: `background` and its `backgroundRefusal`. */
export interface PollResultTurns {
	background(turn: BackgroundTurn): Promise<ScheduledOutcome>;
	backgroundRefusal(
		turn: BackgroundTurn & { speaker: Speaker },
	): string | undefined;
}

/**
 * A claim's `background` for `POLL_TARGET` alone, so a plugin's claim hears the results of the
 * polls its turns started: `...pollResultTurns({ turns, conversations, answer })`. Each result
 * turn runs as the poll's starter, as the router checked them, with the selection `answer` gives
 * for the channel; it is never a message (no `byMessage`, no `confirmed`), so it approves no held
 * action, and nobody waits on it. It skips every other target, a turn the router did not run as
 * the starter, a channel `answer` leaves out, and a conversation that is gone or now private to
 * someone else.
 */
export function pollResultTurns(
	options: PollResultTurnsOptions,
): PollResultTurns {
	/** Why the turn is skipped, or how it is answered. */
	const check = (
		turn: BackgroundTurn & { speaker: Speaker },
	): { reason: string } | { answer: PollResultAnswer } => {
		if (turn.target !== POLL_TARGET.name)
			return {
				reason: `this claim answers only "${POLL_TARGET.name}" background turns`,
			};
		if (turn.speaker.principalId !== turn.author.principalId)
			return {
				reason: "a poll's results run only as the person who started it",
			};
		const answer = options.answer(turn.channel);
		return answer
			? { answer }
			: { reason: "this conversation takes no poll results" };
	};
	return {
		backgroundRefusal: (turn) => {
			const checked = check(turn);
			return "reason" in checked ? checked.reason : undefined;
		},
		background: async (turn) => {
			const { speaker } = turn;
			if (!speaker)
				return {
					status: "skipped",
					reason:
						"a poll's results reach a claim through the router, which says whom they run as",
				};
			const checked = check({ ...turn, speaker });
			if ("reason" in checked)
				return { status: "skipped", reason: checked.reason };
			const { answer } = checked;
			const registry = options.conversations();
			if (!registry)
				return {
					status: "skipped",
					reason:
						"the host records no conversations, so whose this one is cannot be checked",
				};
			const kept = await registry.get(turn.channel);
			if (!kept)
				return { status: "skipped", reason: "the conversation is gone" };
			if (
				kept.visibility === "private" &&
				kept.principalId !== speaker.principalId
			)
				return {
					status: "skipped",
					reason:
						"the conversation now belongs to someone other than the poll's starter",
				};
			const result = await options.turns.run({
				channel: turn.channel,
				kind: answer.kind,
				text: turn.text,
				speaker,
				selection: answer.selection,
				...(answer.origin === undefined ? {} : { origin: answer.origin }),
				unattended: true,
				...(turn.cause ? { cause: turn.cause } : {}),
				...(turn.timeLimitMs === undefined
					? {}
					: { timeLimitMs: turn.timeLimitMs }),
			});
			return result.ok
				? { status: "ran" }
				: { status: "failed", error: "a poll's result turn failed" };
		},
	};
}

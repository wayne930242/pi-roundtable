import type { PollLimits, SurfacePolls } from "../../contract/polls.ts";
import type { ChatSurface } from "../../contract/surface.ts";
import type { ChannelKey } from "../../domain/conversation.ts";
import { PollError } from "../../domain/errors.ts";

/** The host's rules for polls, within what each surface allows. */
export interface PollRules {
	/** The most polls open at once in one conversation. */
	maxOpen: number;
	minDurationMs: number;
	maxDurationMs: number;
	/** How long the results of an ended poll are tried, from the first try or a restart. */
	readForMs: number;
	/** The first wait between tries, doubled each time up to `retryMaxMs`. */
	retryFirstMs: number;
	retryMaxMs: number;
	/** How long a reported poll's row is kept. */
	keepDays: number;
	/**
	 * How long a poll stored but not yet posted is left to the process posting it; after that
	 * another process takes it for one whose process stopped, and discards it.
	 */
	postGraceMs: number;
	/**
	 * How long a result turn one process claimed is left to it; after that another process takes
	 * it for one whose process stopped, and runs it. Longer than any result turn runs.
	 */
	reportLeaseMs: number;
}

export const POLL_RULES: PollRules = {
	maxOpen: 3,
	minDurationMs: 60_000,
	maxDurationMs: 7 * 24 * 3_600_000,
	readForMs: 3_600_000,
	retryFirstMs: 60_000,
	retryMaxMs: 15 * 60_000,
	keepDays: 30,
	postGraceMs: 2 * 60_000,
	reportLeaseMs: 3 * 3_600_000,
};

/** At least two answers, as every poll needs. */
const MIN_ANSWERS = 2;

/** What `poll_create` asks for. */
export interface PollRequest {
	question: string;
	answers: readonly string[];
	multi: boolean;
	closesInMinutes: number;
}

/** A surface's polls in a channel, or why there are none. */
export function pollsOf(
	surfaces: { of(channel: ChannelKey): ChatSurface | undefined },
	channel: ChannelKey,
): SurfacePolls {
	const surface = surfaces.of(channel);
	if (!surface)
		throw new PollError(
			"This conversation is on no chat surface, so there is nowhere to post a poll.",
		);
	if (!surface.polls)
		throw new PollError(
			`${surface.label ?? surface.surface} has no native polls, so a poll cannot be posted in this conversation.`,
		);
	return surface.polls;
}

/** The request, trimmed, within the surface's limits and the host's rules. */
export function checked(
	request: PollRequest,
	limits: PollLimits,
	rules: PollRules,
): PollRequest & { durationMs: number } {
	const question = request.question.trim();
	const answers = request.answers.map((answer) => answer.trim());
	if (!question) throw new PollError("question is required.");
	if (question.length > limits.questionChars)
		throw new PollError(
			`The question is ${question.length} characters; a poll here takes at most ${limits.questionChars}.`,
		);
	if (answers.length < MIN_ANSWERS || answers.length > limits.answers)
		throw new PollError(
			`A poll here has ${MIN_ANSWERS} to ${limits.answers} answers; ${answers.length} were given.`,
		);
	const long = answers.find((answer) => answer.length > limits.answerChars);
	if (long !== undefined)
		throw new PollError(
			`The answer ${JSON.stringify(long)} is ${long.length} characters; an answer here takes at most ${limits.answerChars}.`,
		);
	if (answers.some((answer) => !answer))
		throw new PollError("Every answer needs text.");
	if (new Set(answers).size !== answers.length)
		throw new PollError("Each answer must differ from the others.");
	const durationMs = request.closesInMinutes * 60_000;
	const longest = Math.min(rules.maxDurationMs, limits.maxDurationMs);
	if (
		!Number.isFinite(durationMs) ||
		durationMs < rules.minDurationMs ||
		durationMs > longest
	)
		throw new PollError(
			`closes_in_minutes must be from ${Math.ceil(rules.minDurationMs / 60_000)} to ${Math.floor(longest / 60_000)}.`,
		);
	return { ...request, question, answers, durationMs };
}

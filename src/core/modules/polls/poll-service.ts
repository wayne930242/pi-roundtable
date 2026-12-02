import type {
	BackgroundTurn,
	ConversationPort,
	ScheduledOutcome,
} from "../../contract/channels.ts";
import type { ChatSurface } from "../../contract/surface.ts";
import type { ChannelKey } from "../../domain/conversation.ts";
import { PollError } from "../../domain/errors.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { Logger } from "../../kernel/log.ts";
import { POLL_TARGET } from "../../shared/poll-target.ts";
import {
	checked,
	POLL_RULES,
	type PollRequest,
	type PollRules,
	pollsOf,
} from "./poll-rules.ts";
import type {
	Poll,
	PollEndReason,
	PollFinding,
	PollStore,
} from "./poll-store.ts";
import { pollTurnText } from "./poll-turn-text.ts";

/** A timer the service arms; returns a function that cancels it. Replaceable in tests. */
export type PollTimer = (ms: number, run: () => void) => () => void;

/** The longest one timer waits; a later deadline is armed again when it fires. */
const MAX_TIMER_MS = 2_147_000_000;

const realTimer: PollTimer = (ms, run) => {
	const timer = setTimeout(run, Math.min(ms, MAX_TIMER_MS));
	timer.unref?.();
	return () => clearTimeout(timer);
};

/** How long `stop` waits for a surface call in flight; what it leaves is picked up at the next start. */
const STOP_WAIT_MS = 10_000;

export interface PollServiceOptions {
	store: PollStore;
	surfaces: { of(channel: ChannelKey): ChatSurface | undefined };
	conversations: Pick<
		ConversationPort,
		"background" | "runsAs" | "takesBackground"
	>;
	logger: Logger;
	rules?: Partial<PollRules>;
	now?: () => Date;
	timer?: PollTimer;
}

function outcomeText(outcome: ScheduledOutcome): string {
	switch (outcome.status) {
		case "ran":
			return "ran";
		case "failed":
			return `failed: ${outcome.error}`;
		case "skipped":
			return `skipped: ${outcome.reason}`;
		default:
			return outcome satisfies never;
	}
}

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/**
 * Posts polls on the surfaces that have them, ends each at its deadline or when its starter or an
 * owner asks, reads its results, and brings them back to its conversation as a turn run as the
 * starter: a background turn, never a message, so it can neither confirm nor spend a held
 * action's approval. Every step is stored, so a restart picks up where it was; a claim on the row
 * keeps two processes from reporting one poll twice.
 */
export class PollService {
	readonly #options: PollServiceOptions;
	readonly #rules: PollRules;
	readonly #now: () => Date;
	readonly #timer: PollTimer;
	/** The armed deadline and retry timers, by poll id. */
	readonly #armed = new Map<number, () => void>();
	readonly #running = new Set<Promise<void>>();
	#prune: (() => void) | undefined;
	#stopped = false;

	constructor(options: PollServiceOptions) {
		this.#options = options;
		this.#rules = { ...POLL_RULES, ...options.rules };
		this.#now = options.now ?? (() => new Date());
		this.#timer = options.timer ?? realTimer;
	}

	get rules(): PollRules {
		return this.#rules;
	}

	/** Picks up every poll not yet reported, and prunes old ones daily. */
	async start(): Promise<void> {
		this.#stopped = false;
		await this.#pruneOld();
		const day = 24 * 3_600_000;
		const daily = () => {
			this.#prune = this.#timer(day, () => {
				void this.#pruneOld();
				daily();
			});
		};
		daily();
		for (const poll of await this.#options.store.unfinished()) {
			if (poll.status === "open") {
				if (poll.surfacePollId) this.#arm(poll);
				else {
					// Never posted: the process stopped between storing and posting it.
					await this.#options.store.discard(poll.id);
					this.#options.logger.warn(
						{ poll: poll.id },
						"poll never posted; discarded",
					);
				}
				continue;
			}
			const resumed = await this.#options.store.resume(poll);
			if (!resumed) continue;
			this.#track(
				resumed.status === "ending"
					? this.#finish(resumed, 0)
					: this.#report(resumed),
			);
		}
	}

	/** Starts no new work; what is stored is picked up at the next start. */
	beginDrain(): void {
		this.#stopped = true;
	}

	/** Cancels every timer and waits a little for work in flight. */
	async stop(): Promise<void> {
		this.#stopped = true;
		this.#prune?.();
		for (const cancel of this.#armed.values()) cancel();
		this.#armed.clear();
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			Promise.allSettled([...this.#running]),
			new Promise((resolve) => {
				timer = setTimeout(resolve, STOP_WAIT_MS);
			}),
		]);
		clearTimeout(timer);
	}

	/** Resolves once the work started so far has settled; for tests. */
	async idle(): Promise<void> {
		while (this.#running.size > 0) await Promise.allSettled([...this.#running]);
	}

	/** Posts a poll in the channel for the speaker; refuses with a PollError the model reads. */
	async create(
		channel: ChannelKey,
		speaker: Speaker,
		request: PollRequest,
	): Promise<Poll> {
		const { store } = this.#options;
		const polls = pollsOf(this.#options.surfaces, channel);
		const asked = checked(request, polls.limits, this.#rules);
		const starter = {
			principalId: speaker.principalId,
			id: speaker.id,
			name: speaker.name,
			tier: speaker.tier,
		};
		await this.#comesBack(channel, starter);
		const closesAt = new Date(this.#now().getTime() + asked.durationMs);
		const made = await store.create(
			{
				channel,
				starter,
				question: asked.question,
				answers: asked.answers,
				multi: asked.multi,
				closesAt,
			},
			this.#rules.maxOpen,
		);
		if ("reached" in made)
			throw new PollError(
				`This conversation has ${made.reached} open polls, the most it may have; end one with poll_end first.`,
			);
		const poll = made.created;
		let pollId: string;
		try {
			({ pollId } = await polls.post(channel, {
				question: poll.question,
				answers: poll.answers,
				multi: poll.multi,
				closesAt,
			}));
		} catch (error) {
			await store.discard(poll.id);
			throw new PollError(`The poll could not be posted: ${messageOf(error)}`);
		}
		try {
			await store.posted(poll.id, pollId);
		} catch (error) {
			// A poll the host cannot keep is closed again rather than left open with no one to read it.
			await polls.end(channel, pollId).catch(() => undefined);
			await store.discard(poll.id).catch(() => undefined);
			throw error;
		}
		const posted = { ...poll, surfacePollId: pollId };
		this.#arm(posted);
		return posted;
	}

	/**
	 * Ends the channel's open polls the speaker may end, one or all: a poll's starter, or an owner.
	 * Returns the polls it ended, whose results come back in a turn after the running one, and those
	 * open polls it left because they are someone else's.
	 */
	async end(
		channel: ChannelKey,
		speaker: Speaker,
		pollId?: number,
	): Promise<{ ended: Poll[]; others: Poll[] }> {
		const open = await this.#options.store.openIn(channel);
		const chosen =
			pollId === undefined ? open : open.filter((poll) => poll.id === pollId);
		if (chosen.length === 0)
			throw new PollError(
				pollId === undefined
					? "No poll is open in this conversation."
					: `No poll #${pollId} is open in this conversation.`,
			);
		const own = (poll: Poll) =>
			poll.starter.principalId === speaker.principalId;
		const may = (poll: Poll) => own(poll) || speaker.tier === "owner";
		const mayEnd = chosen.filter(may);
		if (mayEnd.length === 0)
			throw new PollError(
				`Only the person who started a poll, or an owner, may end it: ${chosen
					.map((poll) => `#${poll.id} is ${poll.starter.name}'s`)
					.join(", ")}.`,
			);
		const ended: Poll[] = [];
		for (const poll of mayEnd) {
			const claimed = await this.#claim(
				poll.id,
				own(poll) ? "starter" : "owner",
			);
			if (claimed) ended.push(claimed);
		}
		return { ended, others: chosen.filter((poll) => !may(poll)) };
	}

	/** Refuses a poll whose results could not come back to the channel as the starter's turn. */
	async #comesBack(
		channel: ChannelKey,
		starter: Poll["starter"],
	): Promise<void> {
		const { conversations } = this.#options;
		const refused = (why: string) =>
			new PollError(
				`A poll's results could not come back to this conversation: ${why}`,
			);
		if (!conversations.takesBackground(channel))
			throw refused("it takes no turns that nobody wrote.");
		let runs: Awaited<ReturnType<typeof conversations.runsAs>>;
		try {
			runs = await conversations.runsAs({
				channel,
				target: POLL_TARGET.name,
				author: {
					principalId: starter.principalId,
					id: starter.id,
					name: starter.name,
				},
				tier: starter.tier,
				turnId: "poll-check",
				text: "",
			});
		} catch (error) {
			throw refused(
				`whom it would run as could not be checked (${messageOf(error)}).`,
			);
		}
		if ("skipped" in runs) throw refused(`${runs.skipped}.`);
	}

	/** The turn that brings a poll's results back: the starter's, at their tier when they started it. */
	#turn(poll: Poll): BackgroundTurn {
		return {
			channel: poll.channel,
			target: POLL_TARGET.name,
			author: {
				principalId: poll.starter.principalId,
				id: poll.starter.id,
				name: poll.starter.name,
			},
			tier: poll.starter.tier,
			turnId: `poll-${poll.id}`,
			text: pollTurnText(poll),
		};
	}

	/** Arms the poll's deadline; one already due ends now. */
	#arm(poll: Poll): void {
		this.#armed.get(poll.id)?.();
		const wait = poll.closesAt.getTime() - this.#now().getTime();
		this.#armed.set(
			poll.id,
			this.#timer(Math.max(0, wait), () => {
				this.#armed.delete(poll.id);
				if (this.#stopped) return;
				// A deadline past the longest timer is armed again.
				if (poll.closesAt.getTime() > this.#now().getTime()) this.#arm(poll);
				else
					this.#track(this.#claim(poll.id, "deadline").then(() => undefined));
			}),
		);
	}

	/** Takes the poll from open to ending and reads it in the background; undefined when it was taken. */
	async #claim(id: number, reason: PollEndReason): Promise<Poll | undefined> {
		const claimed = await this.#options.store.claimEnd(id, reason, this.#now());
		if (!claimed) return undefined;
		this.#armed.get(id)?.();
		this.#armed.delete(id);
		this.#track(this.#finish(claimed, 0));
		return claimed;
	}

	#track(work: Promise<void>): void {
		const tracked = work
			.catch((error: unknown) =>
				this.#options.logger.error({ err: error }, "poll work failed"),
			)
			.finally(() => this.#running.delete(tracked));
		this.#running.add(tracked);
	}

	/** Ends the poll on its surface and reads it, trying again for a while; then stores it and reports. */
	async #finish(poll: Poll, tries: number): Promise<void> {
		if (this.#stopped) return;
		const { logger, store } = this.#options;
		let finding: PollFinding;
		try {
			const polls = pollsOf(this.#options.surfaces, poll.channel);
			const id = poll.surfacePollId;
			if (!id) throw new Error("the poll was never posted");
			await polls.end(poll.channel, id);
			const results = await polls.results(poll.channel, id);
			finding =
				results === "gone" ? { kind: "gone" } : { kind: "results", results };
		} catch (error) {
			const since = (poll.endingSince ?? this.#now()).getTime();
			const left = since + this.#rules.readForMs - this.#now().getTime();
			if (left > 0) {
				const wait = Math.min(
					this.#rules.retryFirstMs * 2 ** tries,
					this.#rules.retryMaxMs,
					left,
				);
				logger.warn(
					{ poll: poll.id, err: error, retryMs: wait },
					"poll results not read; trying again",
				);
				this.#armed.set(
					poll.id,
					this.#timer(wait, () => {
						this.#armed.delete(poll.id);
						this.#track(this.#finish(poll, tries + 1));
					}),
				);
				return;
			}
			logger.error({ poll: poll.id, err: error }, "poll results unreadable");
			finding = { kind: "unreadable", error: messageOf(error) };
		}
		const ended = await store.finish(poll, finding);
		if (!ended) return;
		await this.#report(ended);
	}

	/** Runs the result turn as the starter and records how it went; left for the next start while stopping. */
	async #report(poll: Poll): Promise<void> {
		if (this.#stopped) return;
		const { conversations, store, logger } = this.#options;
		const outcome = await conversations.background(this.#turn(poll));
		// A turn the stopping host refused is reported by the next process instead.
		if (outcome.status !== "ran" && this.#stopped) return;
		if (outcome.status !== "ran")
			logger.warn(
				{ poll: poll.id, channel: poll.channel, outcome },
				"poll results not answered",
			);
		await store.report(poll, outcomeText(outcome));
	}

	async #pruneOld(): Promise<void> {
		const before = new Date(
			this.#now().getTime() - this.#rules.keepDays * 24 * 3_600_000,
		);
		try {
			await this.#options.store.prune(before);
		} catch (error) {
			this.#options.logger.warn({ err: error }, "old polls not pruned");
		}
	}
}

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
		for (const poll of await this.#options.store.unfinished())
			await this.#pickUp(poll);
	}

	/**
	 * Takes up a poll another process may have left: arms one open and posted; leaves one being
	 * posted, or whose result turn runs, to its process for a while and looks again then; discards
	 * one never posted; and finishes or reports the rest, as a new claim.
	 */
	async #pickUp(poll: Poll): Promise<void> {
		const { store, logger } = this.#options;
		const now = this.#now().getTime();
		if (poll.status === "open") {
			if (poll.surfacePollId) {
				this.#arm(poll);
				return;
			}
			const posting = poll.createdAt.getTime() + this.#rules.postGraceMs;
			if (posting > now) {
				this.#later(poll.id, posting - now);
				return;
			}
			// Never posted: the process stopped between storing and posting it.
			await store.discard(poll.id);
			logger.warn({ poll: poll.id }, "poll never posted; discarded");
			return;
		}
		const lease = this.#rules.reportLeaseMs;
		if (poll.status === "ended" && poll.reportingAt) {
			const held = poll.reportingAt.getTime() + lease;
			if (held > now) {
				this.#later(poll.id, held - now);
				return;
			}
		}
		const resumed = await store.resume(poll, new Date(now - lease));
		if (!resumed) return;
		this.#track(
			resumed.status === "ending"
				? this.#finish(resumed, 0, new Date(now))
				: this.#report(resumed),
		);
	}

	/** Reads the poll again after `ms` and takes it up then, unless it was reported meanwhile. */
	#later(id: number, ms: number): void {
		this.#armed.get(id)?.();
		this.#armed.set(
			id,
			this.#timer(ms, () => {
				this.#armed.delete(id);
				if (this.#stopped) return;
				this.#track(
					(async () => {
						const poll = await this.#options.store.get(id);
						if (poll && poll.status !== "reported") await this.#pickUp(poll);
					})(),
				);
			}),
		);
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
		helperHandoff?: true,
	): Promise<Poll> {
		const { store } = this.#options;
		if (this.#stopped)
			throw new PollError(
				"The host is shutting down, so no poll can be started now; start it again once the host is back.",
			);
		const polls = pollsOf(this.#options.surfaces, channel);
		const asked = checked(request, polls.limits, this.#rules);
		const starter = {
			principalId: speaker.principalId,
			id: speaker.id,
			name: speaker.name,
			tier: speaker.tier,
		};
		await this.#comesBack(channel, starter);
		const now = this.#now();
		const closesAt = new Date(now.getTime() + asked.durationMs);
		const made = await store.create(
			{
				channel,
				starter,
				...(helperHandoff && { helperHandoff }),
				question: asked.question,
				answers: asked.answers,
				multi: asked.multi,
				closesAt,
				createdAt: now,
			},
			this.#rules.maxOpen,
			new Date(now.getTime() - this.#rules.postGraceMs),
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
		let kept: boolean;
		try {
			kept = await store.posted(poll.id, pollId);
		} catch (error) {
			// A poll the host cannot keep is closed again rather than left open with no one to read it.
			await polls.end(channel, pollId).catch(() => undefined);
			await store.discard(poll.id).catch(() => undefined);
			throw error;
		}
		if (!kept) {
			await polls.end(channel, pollId).catch(() => undefined);
			throw new PollError(
				"The poll was posted, but another process cleared it meanwhile, so it was closed again; start it again.",
			);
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
			...(poll.helperHandoff && { helperHandoff: true }),
			text: pollTurnText(poll),
			cause: { kind: "report", name: "Poll" },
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
		this.#track(this.#finish(claimed, 0, claimed.endingSince ?? this.#now()));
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

	/**
	 * Ends the poll on its surface and reads it, trying again for `readForMs` from `since` (when
	 * this process took the poll, as it ended or at a restart); then stores it and reports.
	 */
	async #finish(poll: Poll, tries: number, since: Date): Promise<void> {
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
			const left =
				since.getTime() + this.#rules.readForMs - this.#now().getTime();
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
						this.#track(this.#finish(poll, tries + 1, since));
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

	/**
	 * Claims the result turn, runs it as the starter, and records how it went; while stopping, it is
	 * left for the next start. The claim keeps a process that starts meanwhile from running it too.
	 */
	async #report(ended: Poll): Promise<void> {
		if (this.#stopped) return;
		const { conversations, store, logger } = this.#options;
		const poll = await store.claimReport(ended, this.#now());
		if (!poll) return;
		const outcome = await conversations.background(this.#turn(poll));
		// A turn the stopping host refused is reported by the next process instead, at once.
		if (outcome.status !== "ran" && this.#stopped) {
			await store.releaseReport(poll);
			return;
		}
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

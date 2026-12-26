import type { ChannelKey, IntercomCard } from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { AgentTurnScope } from "../domain/ports.ts";
import { addressee } from "../identity/speakers.ts";
import { HostStoppingError } from "../kernel/errors.ts";
import type {
	HelperJob,
	HelperKind,
	HelperRun,
} from "../plugin-api/helper-kind.ts";
import {
	currentHop,
	currentRecord,
	underHop,
} from "../routing/turn-records.ts";
import { type AgentMessages, savedChain } from "./agent-messages.ts";
import type { JobEntry } from "./agent-outbox.ts";
import { helperChainLimitReason, helperReportText } from "./agent-prompt.ts";
import { type Agent, isHelper } from "./agent-rules.ts";
import { makeRoom } from "./helper-create.ts";
import { helperKinds, kindNamed } from "./helper-kinds.ts";
import {
	failedReport,
	RefusedStart,
	startKind,
	stopRun,
} from "./helper-run.ts";
import type { TeamContext } from "./team-options.ts";
import {
	type Chain,
	MAX_HELPER_MESSAGES,
	type TurnHost,
} from "./team-turn-types.ts";

// One retry at the next boot; after two timeouts even a broken plugin has a terminal answer.
const MAX_TIMEOUTS = 2;
const fallback = { sent: "At work.", answered: "Done.", failed: "Not done." };

interface Slot {
	cancel: AbortController;
	entry: JobEntry;
	/** A reservation is local to the creation attempt; reattachment never evicts. */
	replaces?: { name: string; finishedAt: number };
	row?: number;
	ready: PromiseWithResolvers<HelperRun | undefined>;
	finished: boolean;
	ending?: Promise<void>;
	posting?: Promise<void>;
}

const handle = (slot: Slot) => `${slot.entry.target}#${slot.row}`;

/** A room holds only the dispatch and the eventual follow-up, never the plugin's work. */
export class HelperJobs {
	readonly #slots = new Map<string, Slot>();
	readonly #holder = crypto.randomUUID();
	#touched = false;
	#closing?: Promise<void>;
	#closed = false;
	#timer?: ReturnType<typeof setInterval>;

	constructor(
		private readonly host: TurnHost,
		private readonly messages: AgentMessages,
		private readonly context?: () => TeamContext,
	) {}

	startSweeper() {
		if (
			this.#closed ||
			this.#timer ||
			!this.context ||
			!helperKinds(this.context().options).length
		)
			return;
		this.#timer = setInterval(() => void this.sweep(), 60_000);
		this.#timer.unref();
	}

	async sweep() {
		if (this.#closed || !this.#timer) return;
		const { store, logger } = this.host.options;
		try {
			await store.outbox.renewJobs(this.#holder, [...this.#slots.keys()]);
			if (!this.#closed) await this.messages.replay(this, true);
		} catch (err) {
			logger.error({ err }, "helper job sweep failed");
		}
	}

	replacing(name: string) {
		return [...this.#slots.values()].some(
			(slot) => slot.replaces?.name === name && !slot.finished,
		);
	}

	count(parent?: string): number {
		return [...this.#slots.values()].filter(
			(slot) => !slot.finished && (!parent || slot.entry.sender === parent),
		).length;
	}

	working(parent: string): string[] {
		return [...this.#slots.values()]
			.filter(
				(slot) =>
					!slot.finished &&
					slot.row !== undefined &&
					slot.entry.sender === parent,
			)
			.map(handle);
	}

	async end(parent: string, names?: readonly string[]): Promise<void> {
		const mine = [...this.#slots.values()].filter(
			(slot) =>
				slot.entry.sender === parent &&
				(!names || names.includes(handle(slot))),
		);
		await Promise.all(mine.map((slot) => this.#stop(slot)));
	}

	/** Detach without stopping a plugin or deleting the next host's work. */
	close() {
		this.#closed = true;
		clearInterval(this.#timer);
		this.#slots.clear();
		const { store, logger } = this.host.options;
		if (this.#touched)
			this.#closing ??= store.outbox
				.releaseJobs(this.#holder)
				.catch((err) => logger.error({ err }, "helper leases left to expire"));
		return this.#closing;
	}

	#stop(slot: Slot): Promise<void> {
		slot.ending ??= this.#cancel(slot);
		return slot.ending;
	}

	async #cancel(slot: Slot) {
		// A host resuming after a pause must not stop a job already taken by a peer.
		if (
			slot.row !== undefined &&
			!(await this.host.options.store.outbox.renewJobs(this.#holder, [
				slot.entry.jobId,
			]))
		) {
			this.#slots.delete(slot.entry.jobId);
			return;
		}
		slot.cancel.abort();
		const run = await slot.ready.promise;
		try {
			if (run && !slot.finished)
				await stopRun(run, slot.entry.jobId, this.host.options.logger);
		} finally {
			await this.#drop(slot);
		}
	}

	async #drop(slot: Slot) {
		this.#slots.delete(slot.entry.jobId);
		await this.#finish(slot, false);
	}

	/** Cancellation and a queued answer can race. Only the caller that claims the job posts. */
	async #finish(slot: Slot, report: boolean) {
		if (slot.row === undefined) return;
		if (slot.posting) await slot.posting;
		const { store } = this.host.options;
		const { sender, channel } = slot.entry;
		const card = await store.outbox.finishJob(slot.row, this.#holder);
		if (!card) return;
		if (report && !slot.ending) return this.#sender(channel, sender);
		if (!card.name) return;
		await store.refreshSender(sender);
		const agent = this.#sender(channel, sender);
		if (agent)
			await this.#card(
				slot,
				agent,
				{ displayName: card.name, private: card.private === true },
				"failed",
				"The job was ended.",
			);
	}

	#open(entry: JobEntry, row?: number): Slot {
		const slot = {
			cancel: new AbortController(),
			entry,
			row,
			ready: Promise.withResolvers<HelperRun | undefined>(),
			finished: false,
		};
		this.#slots.set(entry.jobId, slot);
		return slot;
	}

	#sender(channel: ChannelKey, name: string) {
		const { places } = this.host.options;
		const sender = places.serves(channel) && places.agentOf(channel);
		return sender &&
			sender.name === name &&
			sender.status === "active" &&
			!isHelper(sender)
			? sender
			: undefined;
	}

	async start(
		caller: AgentTurnScope,
		parent: Agent,
		kind: HelperKind,
		job: HelperJob,
		oldest?: Agent,
	): Promise<string> {
		const chain = this.host.chains.get(caller.session);
		if (!chain || this.#closed)
			throw new AgentError("That helper is unavailable in this turn.");
		if ((chain.helperMessages ?? 0) >= MAX_HELPER_MESSAGES)
			throw new AgentError(
				helperChainLimitReason(
					addressee(chain.speaker, this.host.options.owner),
				),
			);
		const record = currentRecord();
		const origin = record ? { record, since: record.answers } : currentHop();
		const channel = this.host.turnChannel(caller);
		let said = "";
		if (
			origin?.record.droppedSince(origin.since) ||
			this.#closed ||
			!this.#sender(channel, parent.name)
		)
			throw new AgentError("That helper is unavailable in this turn.");
		chain.chainId ??= crypto.randomUUID();
		chain.helperMessages = (chain.helperMessages ?? 0) + 1;
		const slot = this.#open({
			kind: "job",
			jobId: job.id,
			via: "room",
			knightDisplayName: job.knight.displayName,
			sender: parent.name,
			target: kind.name,
			channel,
			text: job.task,
			on: job.on,
			...savedChain(chain),
		});
		if (oldest?.finishedAt)
			slot.replaces = {
				name: oldest.name,
				finishedAt: oldest.finishedAt.getTime(),
			};
		origin?.record.onLeave(() => this.#stop(slot), origin.since);
		try {
			// Write ahead: even a crash inside start leaves the plugin's original id to attach to.
			this.#touched = true;
			slot.row = await this.host.options.store.outbox.keep(
				slot.entry,
				this.#holder,
			);
			if (slot.ending || this.#closed || !this.#sender(channel, parent.name))
				throw new AgentError("That helper is unavailable in this turn.");
			const run = await underHop(origin, () => this.#begin(slot, kind, job));
			if (!slot.ending && !this.#closed) {
				said = await this.#evict(slot, run);
				delete slot.replaces;
			}
			if (!slot.ending && !this.#closed) {
				slot.posting = this.#card(slot, parent, kind, "sent", job.task, caller);
				await slot.posting;
				underHop(origin, () => this.#listen(slot, kind, run.report, chain));
			}
			return `Working on it (${handle(slot)}). Its answer comes back here as a new turn; end your turn.${said}`;
		} catch (error) {
			slot.ready.resolve(undefined);
			await this.#drop(slot);
			throw error;
		}
	}

	async #evict(slot: Slot, run: HelperRun) {
		const { replaces } = slot;
		if (!replaces || !this.context) return "";
		const old = this.host.options.store.agent(replaces.name);
		if (old?.status !== "active") return "";
		try {
			if (old.finishedAt?.getTime() !== replaces.finishedAt)
				throw new AgentError("The temp knight is no longer finished.");
			return await makeRoom(this.context(), old);
		} catch (error) {
			await stopRun(run, slot.entry.jobId, this.host.options.logger);
			throw error;
		}
	}

	async #begin(
		slot: Slot,
		kind: HelperKind,
		job: HelperJob,
		replayId?: number,
	) {
		const { logger, store } = this.host.options;
		const run = await startKind(
			kind,
			job,
			logger,
			slot.cancel.signal,
			replayId === undefined
				? undefined
				: async () => {
						if (this.#closed || slot.ending) return true;
						const attempts = await store.outbox.timedOut(
							replayId,
							this.#holder,
						);
						return attempts === undefined || attempts >= MAX_TIMEOUTS;
					},
		);
		slot.ready.resolve(run);
		return run;
	}

	async replay(entry: JobEntry & { id: number }, chain: Chain) {
		if (this.#closed || this.#slots.has(entry.jobId)) return;
		const { store } = this.host.options;
		this.#touched = true;
		if (!(await store.outbox.takeJob(entry.id, this.#holder))) return;
		if (this.#closed) return store.outbox.releaseJobs(this.#holder);
		const slot = this.#open(entry, entry.id);
		try {
			await store.refreshSender(entry.sender);
			const kind = this.context && kindNamed(this.context(), entry.target);
			const speaker = await this.messages.stillRunsAs(entry.speaker);
			const provenance = entry.helperHandoff ? "handoff" : entry.provenance;
			if (
				!speaker ||
				!this.#sender(entry.channel, entry.sender) ||
				(kind && !kind.admits({ via: entry.via, provenance, speaker }))
			) {
				this.host.options.logger.warn(
					{ id: entry.id },
					"helper job dropped: kind, sender, channel or speaker unavailable",
				);
				await this.#drop(slot);
				return;
			}
			if (this.#closed || slot.ending) return;
			chain.speaker = speaker;
			if (!kind) {
				this.#listen(
					slot,
					{ displayName: entry.target },
					Promise.resolve({
						ok: false,
						text: "This helper is no longer available.",
					}),
					chain,
				);
				return;
			}
			if ((entry.timeouts ?? 0) >= MAX_TIMEOUTS) {
				this.#listen(slot, kind, Promise.resolve(failedReport), chain);
				return;
			}
			try {
				const run = await this.#begin(
					slot,
					kind,
					{
						id: entry.jobId,
						via: entry.via,
						speaker: { ...speaker },
						...(provenance ? { provenance } : {}),
						knight: {
							name: entry.sender,
							displayName: entry.knightDisplayName,
						},
						task: entry.text,
						...(entry.on !== undefined ? { on: entry.on } : {}),
					},
					entry.id,
				);
				if (this.#closed || slot.ending) return;
				this.#listen(slot, kind, run.report, chain);
			} catch (err) {
				this.host.options.logger.error(
					{ id: entry.id, err },
					"helper reattachment failed",
				);
				const failure =
					err instanceof RefusedStart
						? { ok: false, text: err.message }
						: failedReport;
				this.#listen(slot, kind, Promise.resolve(failure), chain);
			}
		} catch (error) {
			this.#slots.delete(entry.jobId);
			if (error instanceof AgentError) await this.#drop(slot);
			throw error;
		} finally {
			slot.ready.resolve(undefined);
		}
	}

	async #card(
		slot: Slot,
		sender: Agent,
		kind: Pick<HelperKind, "displayName" | "private">,
		status: "sent" | "answered" | "failed",
		text: string,
		caller?: AgentTurnScope,
		outcome?: IntercomCard["outcome"],
	) {
		const { speaker, channel } = slot.entry;
		const { privateReader, places, logger, store } = this.host.options;
		let sole = false;
		if (
			speaker.tier === "owner" &&
			((kind.private && status === "sent") || outcome)
		) {
			// A later card can have a different audience, including after a restart.
			const scope = caller ?? places.scopeOf(sender, channel);
			const reader = await privateReader?.(scope, channel).catch((err) => {
				logger.warn({ err }, "helper card reader unavailable");
				return undefined;
			});
			sole = reader !== undefined && reader === speaker.principalId;
		}
		const stateOnly = kind.private && !(status === "sent" && sole);
		const posted = await this.messages.card(channel, sender, {
			kind: status,
			...(sole &&
			(outcome === "stopped" || outcome === "waiting" || outcome === "question")
				? { outcome }
				: {}),
			peer: { name: handle(slot), displayName: kind.displayName },
			...(stateOnly && { stateOnly: true }),
			text: stateOnly ? fallback[status] : text,
		});
		if (posted && status === "sent" && slot.row !== undefined) {
			await store.outbox
				.sent(slot.row, this.#holder, kind)
				.catch((err) =>
					logger.warn({ row: slot.row, err }, "helper card not recorded"),
				);
		}
	}

	#listen(
		slot: Slot,
		kind: Pick<HelperKind, "displayName" | "private">,
		report: HelperRun["report"],
		chain: Chain,
	) {
		const { queue, logger } = this.host.options;
		const { channel, sender, jobId } = slot.entry;
		void report
			.then(async (result) => {
				if (this.#closed || slot.ending) return;
				slot.finished = true;
				await queue.run(channel, async () => {
					if (this.#closed || slot.ending || slot.row === undefined) return;
					// Only the winner posts a card and wakes the knight. A closed queue leaves the row intact.
					const agent = await this.#finish(slot, true);
					if (!agent) return;
					await this.#card(
						slot,
						agent,
						kind,
						result.ok ? "answered" : "failed",
						result.text,
						undefined,
						result.outcome,
					);
					if (!slot.ending && this.#sender(channel, sender))
						await this.messages.followUp(
							agent,
							channel,
							helperReportText(handle(slot), result.text),
							chain,
							kind.private,
						);
				});
			})
			.catch((err: unknown) => {
				if (!(err instanceof HostStoppingError))
					logger.error({ id: slot.row, err }, "helper report not delivered");
			})
			.finally(() => this.#slots.delete(jobId));
	}
}

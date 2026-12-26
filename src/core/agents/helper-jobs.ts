import type { ChannelKey } from "../domain/conversation.ts";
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
import { startKind } from "./helper-kinds.ts";
import {
	type Chain,
	MAX_HELPER_MESSAGES,
	type TurnHost,
} from "./team-turn-types.ts";

interface Slot {
	entry: JobEntry;
	row?: number;
	ready: PromiseWithResolvers<HelperRun | undefined>;
	finished: boolean;
	ending?: Promise<void>;
}

const handle = (slot: Slot) => `${slot.entry.target}#${slot.row}`;

/** A room holds only the dispatch and the eventual follow-up, never the plugin's work. */
export class HelperJobs {
	readonly #slots = new Map<string, Slot>();
	#closed = false;

	constructor(
		private readonly host: TurnHost,
		private readonly messages: AgentMessages,
		private readonly kinds: () => readonly HelperKind[],
	) {}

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
		this.#slots.clear();
	}

	#stop(slot: Slot): Promise<void> {
		slot.ending ??= this.#cancel(slot);
		return slot.ending;
	}

	async #cancel(slot: Slot) {
		const run = await slot.ready.promise;
		try {
			if (run && !slot.finished) await run.stop();
		} finally {
			await this.#drop(slot);
		}
	}

	async #drop(slot: Slot) {
		this.#slots.delete(slot.entry.jobId);
		if (slot.row !== undefined)
			await this.host.options.store.outbox.claim(slot.row);
	}

	#open(entry: JobEntry, row?: number): Slot {
		const slot = {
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
		makeRoom: () => Promise<string>,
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
		const said = await makeRoom();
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
		origin?.record.onLeave(() => this.#stop(slot), origin.since);
		try {
			// Write ahead: even a crash inside start leaves the plugin's original id to attach to.
			slot.row = await this.host.options.store.outbox.keep(slot.entry);
			if (slot.ending || this.#closed || !this.#sender(channel, parent.name))
				throw new AgentError("That helper is unavailable in this turn.");
			const run = await underHop(origin, () => startKind(kind, job));
			slot.ready.resolve(run);
			if (!slot.ending && !this.#closed) {
				await this.#card(slot, parent, kind, "sent", job.task);
				underHop(origin, () => this.#listen(slot, kind, run, chain));
			}
			return `Working on it (${handle(slot)}). Its answer comes back here as a new turn; end your turn.${said}`;
		} catch (error) {
			slot.ready.resolve(undefined);
			await this.#drop(slot);
			throw error;
		}
	}

	async replay(entry: JobEntry & { id: number }, chain: Chain) {
		if (this.#closed || this.#slots.has(entry.jobId)) return;
		const slot = this.#open(entry, entry.id);
		try {
			const kind = this.kinds().find((k) => k.name === entry.target);
			const speaker = await this.messages.stillRunsAs(entry.speaker);
			const turn = { speaker, via: entry.via, provenance: entry.provenance };
			if (
				!kind ||
				!speaker ||
				!this.#sender(entry.channel, entry.sender) ||
				!kind.admits({ ...turn, speaker })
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
			const run = await startKind(kind, {
				id: entry.jobId,
				via: entry.via,
				speaker: { ...speaker },
				...(entry.provenance ? { provenance: entry.provenance } : {}),
				knight: { name: entry.sender, displayName: entry.knightDisplayName },
				task: entry.text,
				...(entry.on !== undefined ? { on: entry.on } : {}),
			});
			slot.ready.resolve(run);
			this.#listen(slot, kind, run, chain);
		} catch (error) {
			this.#slots.delete(entry.jobId);
			if (error instanceof AgentError) await this.#drop(slot);
			throw error;
		} finally {
			slot.ready.resolve(undefined);
		}
	}

	#card(
		slot: Slot,
		sender: Agent,
		kind: HelperKind,
		status: "sent" | "answered" | "failed",
		text: string,
	) {
		return this.messages.card(slot.entry.channel, sender, {
			kind: status,
			peer: { name: handle(slot), displayName: kind.displayName },
			text,
		});
	}

	#listen(slot: Slot, kind: HelperKind, run: HelperRun, chain: Chain) {
		const { queue, store, logger } = this.host.options;
		const { channel, sender, jobId } = slot.entry;
		void run.report
			.then(async (result) => {
				if (this.#closed || slot.ending) return;
				slot.finished = true;
				await queue.run(channel, async () => {
					if (this.#closed || slot.ending || slot.row === undefined) return;
					// Only the winner posts a card and wakes the knight. A closed queue leaves the row intact.
					if (!(await store.outbox.claim(slot.row))) return;
					const agent = this.#sender(channel, sender);
					if (!agent || slot.ending) return;
					await this.#card(
						slot,
						agent,
						kind,
						result.ok ? "answered" : "failed",
						result.text,
					);
					if (!slot.ending && this.#sender(channel, sender))
						await this.messages.followUp(
							agent,
							channel,
							helperReportText(handle(slot), result.text),
							chain,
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

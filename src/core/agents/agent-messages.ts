import type { ChannelKey, IntercomCard } from "../domain/conversation.ts";
import { AgentError, IdentityError } from "../domain/errors.ts";
import type { AgentTurnScope } from "../domain/ports.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import { addressee, type Speaker } from "../identity/speakers.ts";
import { HostStoppingError } from "../kernel/errors.ts";
import { intercomPlain } from "../presentation/intercom.ts";
import { isQuiet } from "../presentation/reply-body.ts";
import {
	currentHop,
	currentRecord,
	type RecordOrigin,
	underHop,
} from "../routing/turn-records.ts";
import type { OutboxEntry, StoredOutboxEntry } from "./agent-outbox.ts";
import {
	agentFailureText,
	agentMessageText,
	agentReplyText,
	chainLimitReason,
	deliveredMessagePost,
	helperChainLimitReason,
} from "./agent-prompt.ts";
import { answersTo, isTaskScope } from "./agent-rules.ts";
import type { Agent } from "./agent-store.ts";
import type { HelperJobs } from "./helper-jobs.ts";
import { conversationLabel, messageTarget } from "./message-target.ts";
import {
	type Chain,
	MAX_CHAIN_MESSAGES,
	MAX_HELPER_MESSAGES,
	type TurnHost,
} from "./team-turn-types.ts";

/** The same chain fields travel with a kept request and its reply, in both directions. */
export function savedChain({
	messages,
	helperMessages,
	chainId,
	speaker,
	provenance,
	helperHandoff,
	cause,
}: Chain): Chain {
	return {
		messages,
		helperMessages,
		chainId,
		speaker,
		provenance,
		helperHandoff,
		cause,
	};
}

/** Messages between agents: each runs the target's turn, then wakes the sender with the answer. */
export class AgentMessages {
	readonly #host: TurnHost;
	/** The writes of entries the host refused while it stopped, which the shutdown waits for. */
	readonly #keeping = new Set<Promise<void>>();
	/** The last write, which the next waits for: ids follow the order the queue refused the entries in. */
	#lastKept: Promise<void> = Promise.resolve();

	constructor(host: TurnHost) {
		this.#host = host;
	}

	/** What is still being written to the outbox; the shutdown drain waits until it is empty. */
	busy(): string[] {
		return this.#keeping.size > 0 ? ["agent messages being kept"] : [];
	}

	message(
		caller: AgentTurnScope,
		to: string,
		text: string,
		conversation?: string,
	): string {
		if (isTaskScope(caller))
			throw new AgentError("A task cannot message another room.");
		const { store, queue, logger, places } = this.#host.options;
		if (to === caller.name)
			throw new AgentError("message_agent is for other agents, not yourself.");
		const target = store.activeAgent(to);
		const sender = store.activeAgent(caller.name);
		// The sender writes from its turn channel, to which the answer returns.
		const parent = this.#host.turnChannel(caller);
		const targetChannel = messageTarget(
			{
				store,
				places,
				latest: store.conversations.latest(target.name),
				from: parent,
				routes: this.#host.routes,
			},
			target,
			conversation,
		);
		// Every agent turn runs through #turn, which registers its chain; a message from anywhere
		// else would start an uncounted chain, so it is refused.
		const chain = this.#host.chains.get(caller.session);
		if (!chain)
			throw new AgentError(
				"message_agent can only be used during an agent turn.",
			);
		// Between an agent and its own temp knight the run is one agent's work, so it does not count
		// toward the chain cap; a higher cap of its own only stops the two writing to each other forever.
		const kin = target.parent === caller.name || sender.parent === target.name;
		if (kin && (chain.helperMessages ?? 0) >= MAX_HELPER_MESSAGES)
			throw new AgentError(
				helperChainLimitReason(
					addressee(chain.speaker, this.#host.options.owner),
				),
			);
		if (!kin && chain.messages >= MAX_CHAIN_MESSAGES)
			throw new AgentError(
				chainLimitReason(addressee(chain.speaker, this.#host.options.owner)),
			);
		// A temp knight talks only to the conversation it was made from (and to the owners), so one
		// person's helper session is not open to another person's turn.
		if (!answersTo(target, caller.name, parent, chain.speaker))
			throw new AgentError(
				`"${target.name}" is a temp knight of "${target.parent}" and answers only the conversation that made it; ask "${target.parent}" there.`,
			);
		if (kin) chain.helperMessages = (chain.helperMessages ?? 0) + 1;
		else chain.messages += 1;
		// A temp knight is working from the moment a message is handed to it until it has answered.
		this.#host.helpers.begin(target.name);
		// The request shows in the sender's turn channel as a small card under the sender's name.
		this.card(parent, sender, {
			kind: "sent",
			peer: this.#peer(target),
			text,
		});
		// The person's message this send goes back to: the exchange runs outside its record, so the
		// target's answer is not taken for the sender's, and what any later hop keeps for the next
		// start is taken out again once a shutdown leaves that message, which is then asked again.
		// A send under the record counts its answers then; a later hop takes those of the send it follows.
		const record = currentRecord();
		const origin = record ? { record, since: record.answers } : currentHop();
		void underHop(origin, () =>
			queue.run(targetChannel, async () =>
				this.#exchange(
					sender,
					target,
					text,
					chain,
					{ targetChannel, senderChannel: parent },
					origin,
				),
			),
		)
			.catch((error: unknown) => {
				if (error instanceof HostStoppingError) {
					this.#keep(origin, {
						kind: "message",
						sender: sender.name,
						target: target.name,
						channel: targetChannel,
						text,
						origin: parent,
						...savedChain(chain),
					});
					return;
				}
				logger.error(
					{ from: sender.name, to: target.name, err: error },
					"agent message not delivered",
				);
			})
			.finally(() => this.#host.helpers.end(target.name));
		logger.info(
			{
				from: sender.name,
				to: target.name,
				channel: targetChannel,
				chain: chain.messages,
			},
			"agent message queued",
		);
		return `Sent to "${target.displayName}" in its ${conversationLabel(targetChannel)}. It works there; its answer comes back to you as a new turn.`;
	}

	/** The other agent of a card, as it is named now. */
	#peer(agent: Agent): IntercomCard["peer"] {
		const current = this.#host.current(agent);
		return { name: current.name, displayName: current.displayName };
	}

	/**
	 * Posts a card of the exchange in the channel under `as`'s name: the card where the channel's
	 * surface shows cards, and its heading and text where it shows none. Never rejects.
	 */
	card(channel: ChannelKey, as: Agent, card: IntercomCard): Promise<boolean> {
		return this.#host
			.post(channel, this.#host.current(as), {
				chunks: this.#host.chunks(channel, intercomPlain(card)),
				intercom: card,
			})
			.catch((error: unknown) => {
				this.#host.options.logger.warn(
					{ channel, kind: card.kind, err: error },
					"agent message card not posted",
				);
				return false;
			});
	}

	/** Runs the target's turn, then shows its answer in the sender's channel and wakes the sender. */
	async #exchange(
		sender: Agent,
		target: Agent,
		text: string,
		chain: Chain,
		{
			targetChannel,
			senderChannel,
		}: { targetChannel: ChannelKey; senderChannel: ChannelKey },
		origin: RecordOrigin | undefined,
	): Promise<void> {
		const { queue, logger } = this.#host.options;
		await this.#host.post(targetChannel, this.#host.current(sender), {
			chunks: this.#host.chunks(
				targetChannel,
				deliveredMessagePost(this.#host.current(target), text),
			),
		});
		const result = await this.#host.turn(
			target,
			this.#host.options.places.scopeOf(target, targetChannel),
			targetChannel,
			agentMessageText(
				this.#host.current(sender),
				text,
				addressee(chain.speaker, this.#host.options.owner),
			),
			chain,
			{ unattended: true },
		);
		// A target with nothing to answer sends nothing back and wakes nobody.
		if (isQuiet(result)) {
			logger.info(
				{ from: sender.name, to: target.name },
				"agent message answered with nothing; no follow-up",
			);
			return;
		}
		const current = this.#host.options.store.agent(sender.name);
		if (current?.status !== "active") return;
		// The answer, or why none came, shows in the sender's channel as a small card.
		await this.card(senderChannel, target, {
			kind: result.ok ? "answered" : "failed",
			peer: this.#peer(target),
			text: result.ok ? result.text : result.error.message,
		});
		const followUp = result.ok
			? agentReplyText(
					addressee(chain.speaker, this.#host.options.owner),
					this.#host.current(target),
					result.text,
				)
			: agentFailureText(
					addressee(chain.speaker, this.#host.options.owner),
					this.#host.current(target),
					result.error.message,
				);
		// The answer is a report back to the sender, so its turn may ask the owner on cards.
		void queue
			.run(senderChannel, () =>
				this.followUp(current, senderChannel, followUp, chain),
			)
			.catch((error: unknown) => {
				if (error instanceof HostStoppingError) {
					// The sender would wait for this answer forever, so it waits in the outbox for the next start.
					this.#keep(origin, {
						kind: "reply",
						sender: current.name,
						target: target.name,
						channel: senderChannel,
						text: followUp,
						...savedChain(chain),
					});
					return;
				}
				logger.error({ err: error }, "agent follow-up failed");
			});
	}

	/** The sender's turn that carries the target's answer; it may ask the owner on cards, as a report back does. */
	followUp(
		sender: Agent,
		channel: ChannelKey,
		text: string,
		chain: Chain,
		privateReport?: boolean,
	) {
		return this.#host.turn(
			sender,
			this.#host.options.places.scopeOf(sender, channel),
			channel,
			text,
			chain,
			{ interactive: true, privateReport },
		);
	}

	/**
	 * Writes an entry the queue refused to the outbox; the write is waited for by the shutdown. When
	 * the shutdown leaves the person's message of the turn that sent it, the entry is taken out
	 * again, or not written at all: the next process answers that message anew, or its author is
	 * asked to send it again, and the turn sends it again then.
	 */
	#keep(origin: RecordOrigin | undefined, entry: OutboxEntry): void {
		const { store, logger } = this.#host.options;
		const about = { kind: entry.kind, from: entry.sender, to: entry.target };
		if (origin?.record.droppedSince(origin.since)) {
			logger.info(
				about,
				"agent message dropped: its person's message is asked again after the restart",
			);
			return;
		}
		const write = this.#lastKept
			.then(() => store.outbox.keep(entry))
			.then(
				(id) => {
					logger.info(about, "agent message kept for the next start");
					return id;
				},
				(error: unknown) => {
					logger.error(
						{ ...about, err: error },
						"agent message lost: not kept for the next start",
					);
					return undefined;
				},
			);
		this.#lastKept = write.then(() => undefined);
		const kept = write.then(() => undefined);
		this.#keeping.add(kept);
		void kept.finally(() => this.#keeping.delete(kept));
		origin?.record.onLeave(async () => {
			const id = await write;
			if (id === undefined) return;
			try {
				const taken = await store.outbox.claim(id);
				logger.info(
					about,
					taken
						? "kept agent message dropped: its person's message is asked again after the restart"
						: "kept agent message already taken",
				);
			} catch (error) {
				logger.warn(
					{ ...about, err: error },
					"kept agent message not dropped; it is replayed after the restart",
				);
			}
		}, origin.since);
	}

	/**
	 * Delivers what the last run kept, oldest first, each through the queue of the conversation it
	 * addressed; never rejects. An entry is taken out of the outbox when its turn starts, so it runs
	 * once even with a second replay or another host reading the same table; one the queue refuses
	 * stays for the next start.
	 */
	async replay(jobs: HelperJobs, jobsOnly = false): Promise<void> {
		const { store, queue, logger } = this.#host.options;
		// A failed read leaves the entries kept for the next start and does not fail this one.
		const entries = await store.outbox
			.pending(jobsOnly, true)
			.catch((error: unknown) => {
				logger.error({ err: error }, "kept agent messages not read");
				return [];
			});
		if (entries.length === 0) return;
		logger.info({ count: entries.length }, "replaying agent messages");
		const chains = new Map<string, Chain>();
		for (const entry of entries) {
			const chain =
				(entry.chainId && chains.get(entry.chainId)) || savedChain(entry);
			if (entry.chainId) chains.set(entry.chainId, chain);
			if (entry.kind === "job") {
				void jobs
					.replay(entry, chain)
					.catch((err: unknown) =>
						logger.error({ id: entry.id, err }, "helper job not replayed"),
					);
				continue;
			}
			void queue
				.run(entry.channel, () => this.#replayOne(entry, chain))
				.catch((error: unknown) => {
					if (error instanceof HostStoppingError)
						logger.info(
							{ id: entry.id },
							"agent message stays kept: the host is stopping",
						);
					else
						logger.error(
							{ id: entry.id, err: error },
							"agent message not replayed",
						);
				});
		}
	}

	/** The kept speaker as they stand now, like a background turn's author; undefined when gone or disabled. */
	async stillRunsAs(kept: Speaker): Promise<Speaker | undefined> {
		const principals = this.#host.options.principals?.();
		if (!principals || kept.principalId === SYSTEM_PRINCIPAL) return kept;
		try {
			const now = await principals.speakerFor(kept.principalId, kept.tier);
			return { ...kept, tier: now.tier, principalId: now.principalId };
		} catch (error) {
			if (error instanceof IdentityError) return undefined;
			throw error;
		}
	}

	async #replayOne(entry: StoredOutboxEntry, chain: Chain): Promise<void> {
		const { store, logger, places } = this.#host.options;
		if (!(await store.outbox.claim(entry.id))) return;
		const sender = store.agent(entry.sender);
		const target = store.agent(entry.target);
		// An agent archived or moved to another place since has no turn to give the entry; nor has a
		// key of a surface no provider serves, which is no room.
		const has = (agent: Agent | undefined, channel: ChannelKey) =>
			agent?.status === "active" &&
			places.serves(channel) &&
			(!places.isStored(channel) ||
				places.agentOf(channel)?.name === agent.name);
		const origin = entry.origin ?? entry.channel;
		const intact =
			entry.kind === "message"
				? has(target, entry.channel) && has(sender, origin)
				: has(sender, entry.channel);
		if (!sender || !target || !intact) {
			logger.warn(
				{ id: entry.id, from: entry.sender, to: entry.target },
				"kept agent message dropped: its agent or channel is gone",
			);
			return;
		}
		logger.info(
			{ id: entry.id, kind: entry.kind, from: entry.sender, to: entry.target },
			"replaying a kept agent message",
		);
		const speaker = await this.stillRunsAs(entry.speaker);
		if (!speaker) {
			logger.warn(
				{ id: entry.id, from: entry.sender },
				"kept agent message dropped: its speaker may no longer run",
			);
			return;
		}
		chain.speaker = speaker;
		if (entry.kind === "reply") {
			await this.followUp(sender, entry.channel, entry.text, chain);
			return;
		}
		// Its request card was posted when it was sent; the answer's card follows as it would have.
		this.#host.helpers.begin(target.name);
		try {
			await this.#exchange(
				sender,
				target,
				entry.text,
				chain,
				{ targetChannel: entry.channel, senderChannel: origin },
				undefined,
			);
		} finally {
			this.#host.helpers.end(target.name);
		}
	}
}

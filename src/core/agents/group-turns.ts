import type { TurnApproval } from "../contract/surface.ts";
import type { TurnAttachments } from "../domain/attachment.ts";
import type {
	ChannelKey,
	PendingConfirmation,
	TurnResult,
} from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { RoundEnd, RoundProgress } from "../domain/round.ts";
import { messages } from "../i18n/index.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { GuardedDelivery } from "../routing/guarded-message.ts";
import { groupTurnText } from "./agent-prompt.ts";
import type { Agent, AgentGroup } from "./agent-store.ts";
import {
	MAX_ROUND_REPLIES,
	mentionedMembers,
	planRound,
	RECENT_FOR_SCORING,
} from "./group-round.ts";
import {
	BACKLOG_LIMIT,
	type Chain,
	type TurnExtra,
	type TurnHost,
} from "./team-turn-types.ts";

/** A running round, as Stop reaches it: the flag it ends on, and the sessions whose turns it is running. */
interface RunningRound {
	stopped: boolean;
	sessions: Set<ChannelKey>;
}

/** A group channel's rounds: scoring, then the chosen members answer one at a time. */
export class GroupTurns {
	readonly #host: TurnHost;
	/** The round each channel runs now; a channel runs one at a time, inside its queue. */
	readonly #running = new Map<ChannelKey, RunningRound>();

	constructor(host: TurnHost) {
		this.#host = host;
	}

	/** Tells the channel's surface where the round stands; a surface that shows no rounds hears nothing, and a refusal only reaches the log. */
	#tell(channel: ChannelKey, round: RoundProgress): void {
		const { surfaces, logger } = this.#host.options;
		// pi-lens-ignore: no-unknown-parameters — a rejection reason is unknown; it only reaches the logger
		surfaces
			?.groupRound?.(channel, round)
			.catch((error: unknown) =>
				logger.warn({ channel, err: error }, "round not shown"),
			);
	}

	/**
	 * Ends the channel's running round: the member speaking is stopped, and the members still waiting
	 * do not speak. Returns the sessions whose turns the caller must stop, or undefined when no round runs
	 * in the channel.
	 */
	stopRound(channel: ChannelKey): ChannelKey[] | undefined {
		const round = this.#running.get(channel);
		if (!round) return undefined;
		round.stopped = true;
		return [...round.sessions];
	}

	/** The active group whose place the key is. */
	#groupOf(channel: ChannelKey): AgentGroup {
		const group = this.#host.options.places.groupOf(channel);
		if (group?.status !== "active")
			throw new AgentError(`no group owns ${channel}`);
		return group;
	}

	/**
	 * One owner message in a group channel: answered by the members it names, or else scored and
	 * answered by the chosen members, one at a time, each seeing every group message since its last
	 * turn. Call inside the queue.
	 */
	async answerGroup(
		channel: ChannelKey,
		speaker: Speaker,
		text: string,
		replyText: string,
		attachments: TurnAttachments,
		repliedToName: string | undefined,
		delivery?: GuardedDelivery,
		approval?: TurnApproval,
	): Promise<void> {
		const { store, places, scorer, confirmations, logger } = this.#host.options;
		const runtime = this.#host.options.runtime();
		const group = this.#groupOf(channel);
		// Each conversation of a group keeps its own log: a stored place's under the provider's name
		// for it (a Discord channel's, the group's own), a room's under `<group>@<surface>`.
		const log = places.logName(group, channel);
		const members = group.members
			.map((name) => store.agent(name))
			.filter((m): m is Agent => m?.status === "active");
		const recent = await store.recentGroupMessages(log, RECENT_FOR_SCORING);
		const append = () =>
			store.appendGroupMessage(log, {
				author: speaker.tier === "owner" ? "owner" : `human:${speaker.id}`,
				authorName:
					speaker.tier === "owner"
						? this.#host.options.owner.name
						: speaker.name,
				text,
			});

		// A guarded draft must not enter the members' backlog while deciding whom to wake.
		const recorded = delivery ? undefined : await append();
		const named = mentionedMembers(replyText, members);
		const forced = new Set(named);
		const repliedTo = members.find((m) => m.displayName === repliedToName);
		if (repliedTo) forced.add(repliedTo.name);
		const approvals = new Map<string, PendingConfirmation>();
		for (const member of members) {
			const pending = await runtime.heldActions(
				places.seatKey(group, member.name, channel),
			);
			// Only a speaker whose tier holds the held tools may approve or wake a seat for them.
			const batch = pending && this.#host.forApproval(speaker, pending);
			if (!batch) continue;
			if (delivery) await delivery.check();
			forced.add(member.name);
			if (await confirmations.approves(batch, replyText))
				approvals.set(member.name, batch);
		}
		// A message that names members is answered by them alone (and by a seat forced by a held
		// approval or a reply target), so nobody is scored.
		if (delivery) await delivery.check();
		const scores =
			named.length > 0 || forced.size === members.length
				? undefined
				: await scorer.score(members, recent, text);
		if (delivery) await delivery.accept();
		const openedBy = recorded ?? (await append());
		const order = planRound({
			members: members.map((m) => m.name),
			host: members.some((m) => m.name === group.host)
				? group.host
				: (members[0]?.name ?? group.host),
			scores,
			forced,
		});
		logger.info({ group: group.name, scores, order }, "group round planned");

		const chain: Chain = { messages: 0, speaker };
		const queued = [...order];
		const spoken = new Set<string>();
		const control: RunningRound = { stopped: false, sessions: new Set() };
		this.#running.set(channel, control);
		// The stop button belongs to the round, which ends whole: it is shown until the round ends.
		const hideStop = this.#host.options.showStop(channel);
		const share = (
			state: RoundProgress["state"],
			current: string | undefined,
			ended?: RoundEnd,
		) => {
			// The owner's messages waiting in the channel's queue, not counting this round's own task.
			const waiting = Math.max(this.#host.options.queue.size(channel) - 1, 0);
			this.#tell(channel, {
				id: openedBy,
				state,
				...(current === undefined ? {} : { current }),
				next: [...queued],
				spoken: [...spoken],
				replies,
				limit: MAX_ROUND_REPLIES,
				...(ended === undefined ? {} : { ended }),
				...(waiting > 0 ? { queued: waiting } : {}),
			});
		};
		let last: Agent | undefined;
		let replies = 0;
		let end: RoundEnd = "done";
		try {
			share("running", undefined);
			while (queued.length > 0 && replies < MAX_ROUND_REPLIES) {
				if (control.stopped) {
					end = "stopped";
					break;
				}
				// A member may archive the group during the round. Never follow a replacement.
				const current = store.group(group.name);
				if (current?.status !== "active" || (delivery && current !== group)) {
					queued.length = 0;
					break;
				}
				const name = queued.shift() as string;
				const member = store.agent(name);
				if (member?.status !== "active") continue;
				const first = !spoken.has(name);
				const backlog = await store.backlog(log, name, BACKLOG_LIMIT);
				// Delivered once the session has the text, so a message never comes twice.
				if (backlog.lastId !== undefined)
					await store.advanceCursor(log, name, backlog.lastId);
				if (delivery && store.group(group.name) !== group) {
					queued.length = 0;
					break;
				}
				// Attachments and a confirmation belong to a member's first turn of the round only.
				const extra: TurnExtra = { interactive: true, byMessage: true };
				if (approval) extra.approval = { kind: "message", binding: approval };
				if (first) {
					extra.attachments = attachments;
					extra.confirmed = approvals.get(name);
				}
				const scope = places.groupScope(member, group, channel);
				control.sessions.add(scope.session);
				share("running", name);
				let result: TurnResult;
				try {
					result = await this.#host.turn(
						member,
						scope,
						channel,
						groupTurnText(group, member, backlog),
						chain,
						extra,
					);
				} finally {
					control.sessions.delete(scope.session);
				}
				spoken.add(name);
				replies += 1;
				last = member;
				if (control.stopped || (!result.ok && result.stopped)) {
					end = "stopped";
					break;
				}
				if (result.ok) {
					await store.appendGroupMessage(log, {
						author: name,
						authorName: this.#host.current(member).displayName,
						text: result.text,
					});
					for (const handoff of mentionedMembers(result.text, members))
						if (handoff !== name && !queued.includes(handoff))
							queued.push(handoff);
				}
				share("running", undefined);
			}
			if (end !== "stopped" && queued.length > 0) end = "limit";
			if (queued.length > 0 && last)
				await this.#host.post(channel, this.#host.current(last), {
					chunks: [
						end === "stopped"
							? messages().roundStoppedNotice
							: messages().roundLimitNotice,
					],
				});
			if (end === "stopped") queued.length = 0;
		} finally {
			hideStop();
			this.#running.delete(channel);
			share("ended", undefined, end);
		}
	}
}

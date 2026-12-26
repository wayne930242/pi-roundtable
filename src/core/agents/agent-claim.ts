import type {
	Admission,
	BackgroundTarget,
	BackgroundTurn,
	ChannelClaim,
	InboundMessage,
} from "../contract/channels.ts";
import type { AgentRuntime } from "../contract/runtime.ts";
import { parseChannelKey, type SurfacePort } from "../contract/surface.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import { contactLogin } from "../identity/contact.ts";
import type { OwnerIdentity } from "../identity/owner-identity.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import { addressee, attributed, type Speaker } from "../identity/speakers.ts";
import type { Logger } from "../kernel/log.ts";
import type { GuardedDelivery } from "../routing/guarded-message.ts";
import { answersAuthor } from "../routing/peer-bots.ts";
import { outcome } from "../routing/settle-turn.ts";
import { systemTurn } from "../routing/system-turns.ts";
import {
	type TurnContextReader,
	turnAssembly,
} from "../routing/turn-assembly.ts";
import { PERSONAL_TARGET } from "../shared/personal-target.ts";
import { POLL_TARGET } from "../shared/poll-target.ts";
import type { AgentServerTeam } from "./agent-team.ts";

/**
 * The agent server outranks every other claim on the places it owns, and the other channels of a
 * space a place provider names (the Discord guild of the agents) stay silent even when another
 * plugin's mode or a mention would answer there; a claim of a plugin must use a higher priority to
 * answer in that space. It owns the places of an agent or group of the team, and the rooms on a
 * surface that declares `agentRooms`, never another of a surface's keys. It becomes the core's reserved branch once the team moves into the core
 * (pi-roundtable batch 7).
 */
export const AGENT_SERVER_PRIORITY = 100;

/**
 * The host's own background target, which the agent server answers.
 * @deprecated Use `PERSONAL_TARGET`, the same target, which the core contributes on every host;
 * this name goes away in 1.0.
 */
export const OWNER_TARGET: BackgroundTarget = PERSONAL_TARGET;

export interface AgentClaimOptions {
	/** The owner, as forwarded messages name them. */
	owner: OwnerIdentity;
	/**
	 * Who is answered in the agents' and groups' channels: `"everyone"` (default) every speaker the
	 * router resolved, `"owners"` only the owner tier; a webhook's report is the same either way.
	 */
	speakers?: "everyone" | "owners";
	/**
	 * The space of the place provider that serves a channel's surface, such as the Discord guild the
	 * agents' channels live in: a message from that space is the agent server's even outside the
	 * places it knows. Absent, or undefined for a surface whose provider names none, there is none.
	 */
	spaceOf?: (channel: ChannelKey) => string | undefined;
	team: Pick<
		AgentServerTeam,
		| "owns"
		| "answerOwner"
		| "answerGroup"
		| "stopRound"
		| "answerBackground"
		| "startFresh"
	>;
	runtime: Pick<AgentRuntime, "steer" | "stop">;
	/** `of` finds the surface that reads a message's attachments; without it every message's are fetched. */
	surface: Pick<SurfacePort, "react" | "unreact"> &
		Partial<Pick<SurfacePort, "of" | "approvals">>;
	/**
	 * Where the report turn of a webhook's post in an agent's channel runs, given the channel it was
	 * posted in: the routing table's `integration` rule. Without it, in that channel.
	 */
	integrationChannel?: (origin: ChannelKey) => ChannelKey;
	/** Where a channel's attachments are saved. */
	attachmentDir: (channel: ChannelKey) => string;
	/** The downloads' limits: all of a message's files together (default 60 s), and one file without a byte (default 10 s). */
	attachmentDownload?: { deadlineMs?: number; idleMs?: number };
	logger: Logger;
	/** Replaceable in tests. */
	fetchImpl?: typeof fetch;
	/**
	 * What was said in an agent's channel since its last post, `DISCORD.channelContext`; without it
	 * the turns carry none. A group's round carries what was said since its last turn already.
	 */
	channelContext?: TurnContextReader;
}

/**
 * The agent server's channels: every owner message in an agent's or group's channel is answered
 * there, mention or not, and an outside webhook's post in an agent's channel, such as a CI
 * failure notice, is a labelled report turn for the agent.
 */
export function agentClaim(options: AgentClaimOptions): ChannelClaim {
	const { team, runtime, surface, logger } = options;
	const assembly = turnAssembly({
		attachmentDir: options.attachmentDir,
		logger,
		// A surface that made a message's attachments reads them itself; they are never fetched.
		surfaces: surface,
		...(options.attachmentDownload
			? { download: options.attachmentDownload }
			: {}),
		...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
		context: options.channelContext ? { read: options.channelContext } : false,
	});

	/** Why the agent server would skip a background turn for its checked speaker; the turn's own skips. */
	const backgroundRefusal = (
		turn: BackgroundTurn & { speaker: Speaker },
	): string | undefined => {
		// Fail closed: a turn for any target but the owner's, or a poll's results, never reaches the owner's tools.
		const poll = turn.target === POLL_TARGET.name;
		if (turn.target !== PERSONAL_TARGET.name && !poll)
			return `the agent server answers only "${PERSONAL_TARGET.name}" and "${POLL_TARGET.name}" background turns`;
		if (
			turn.approval !== undefined &&
			(poll ||
				turn.report ||
				turn.provenance ||
				turn.speaker.principalId === SYSTEM_PRINCIPAL ||
				turn.approval?.occasion?.kind !== "schedule")
		)
			return "a scheduled approval requires its own firing and creator";
		if (team.owns(turn.channel) === "group")
			return poll ? "groups take no poll results" : "groups have no schedules";
		if (options.speakers === "owners" && turn.speaker.tier !== "owner")
			return 'the agent server answers owners only (speakers: "owners")';
		return undefined;
	};

	const webhookReport = (message: InboundMessage): Admission | undefined => {
		const text = message.text.trim();
		if (!text) return undefined;
		const channel =
			options.integrationChannel?.(message.channel) ?? message.channel;
		// Away from where it was posted, the turn says where, so the agent can find the raw post.
		const where =
			channel === message.channel
				? "your channel"
				: `your ${parseChannelKey(message.channel).surface} place (${message.channel})`;
		return {
			kind: "background",
			// The host's own turn, at the owner tier as in 0.8; what the webhook posted is untrusted input.
			turn: systemTurn({
				channel,
				target: PERSONAL_TARGET.name,
				author: { id: message.authorId, name: message.authorName },
				tier: "owner",
				turnId: `webhook-${message.messageId}`,
				text: `Webhook "${message.authorName}" posted in ${where}:\n${text}`,
				report: true,
				cause: { kind: "hook", name: message.authorName },
			}),
			unanswered: (result) =>
				logger.warn(
					{
						channel: message.channel,
						webhook: message.integration?.id,
						outcome: result,
					},
					"webhook post not answered",
				),
		};
	};

	const admit = (
		message: InboundMessage,
		delivery?: GuardedDelivery,
	): Admission | undefined => {
		const owned = team.owns(message.channel);
		// The agent server's other channels are the owner's notes: nothing there is answered.
		if (!owned) return undefined;
		if (owned === "agent" && message.integration && !message.integration.own)
			return webhookReport(message);
		// Who may talk to the agents, and at which tier, the router resolved through the identity service.
		const { speaker } = message;
		if (!answersAuthor(message) || !speaker) return undefined;
		if (options.speakers === "owners" && speaker.tier !== "owner")
			return undefined;
		const { channel, messageId } = message;
		const forwarder = addressee(speaker, options.owner);
		return {
			kind: "turn",
			busy: {
				// A group's round is not steered; its messages wait their turn.
				...(owned === "agent"
					? {
							steer: async () => {
								const turn = await assembly.steer(message, { forwarder });
								return runtime.steer(
									channel,
									attributed(speaker, turn.text),
									turn.attachments,
									speaker.id,
								);
							},
						}
					: {}),
				react: (emoji) => surface.react(channel, messageId, emoji),
				unreact: (emoji) => surface.unreact(channel, messageId, emoji),
			},
			run: async () => {
				// A group's history already names each author, so its round reads no channel context.
				const turn = await assembly.turn(message, {
					forwarder,
					context: owned === "agent",
				});
				const login = contactLogin(speaker);
				const input = {
					channel,
					speaker,
					kind: owned,
					...(login && { login }),
				};
				const approval = surface.approvals
					? surface.approvals(input)
					: surface.of?.(channel)?.approvals?.(input);
				if (owned === "agent")
					await team.answerOwner(
						channel,
						speaker,
						attributed(speaker, turn.text),
						message.text,
						turn.attachments,
						delivery,
						approval,
					);
				else
					await team.answerGroup(
						channel,
						speaker,
						turn.text,
						message.text,
						turn.attachments,
						message.reference?.webhookName,
						delivery,
						approval,
					);
			},
			failure: "agent message handling failed",
		};
	};

	const background: NonNullable<ChannelClaim["background"]> = async (turn) => {
		// Who the turn runs as, checked by the router: its author's principal, at a tier they hold.
		const { speaker } = turn;
		if (!speaker)
			return {
				status: "skipped",
				reason:
					"a background turn reaches the agent server through the router, which says whom it runs as",
			};
		const reason = backgroundRefusal({ ...turn, speaker });
		if (reason !== undefined) return { status: "skipped", reason };
		return outcome(
			await team.answerBackground(
				turn.channel,
				speaker,
				turn.text,
				turn.report === true,
				turn.timeLimitMs,
				turn.provenance,
				turn.approval
					? { turnId: turn.turnId, binding: turn.approval }
					: undefined,
				// A plugin's turn that does not say is a report of its author's.
				turn.cause ?? { kind: "report", name: turn.author.name },
				turn.helperHandoff,
			),
		);
	};

	return {
		name: "agent-server",
		priority: AGENT_SERVER_PRIORITY,
		// The place of an agent or group, or any channel of a provider's space: another surface's
		// key is never the agent server's, whatever its id, and a room needs a known name.
		owns: (channel, space) =>
			team.owns(channel) !== undefined ||
			(space !== undefined && options.spaceOf?.(channel) === space),
		admit: (message) => admit(message),
		admitGuarded: (message, check, accept) => admit(message, { check, accept }),
		backgroundRefusal,
		background,
		backgroundWithApproval: background,
		stop: (channel) => {
			// A group's round ends whole: the member speaking is stopped, and the ones waiting do not speak.
			const sessions = team.stopRound(channel);
			if (!sessions) return runtime.stop(channel);
			for (const session of sessions) runtime.stop(session);
			return true;
		},
		startFresh: async (channel) => {
			await team.startFresh(channel);
			return "agent";
		},
	};
}

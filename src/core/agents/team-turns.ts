import type { TurnApproval } from "../contract/surface.ts";
import type { TurnAttachments } from "../domain/attachment.ts";
import type {
	ChannelKey,
	PendingConfirmation,
	TurnResult,
} from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { TurnCause } from "../domain/turn.ts";
import { attributed, type Speaker } from "../identity/speakers.ts";
import type { ManagedOrigin } from "../plugin-api/managed-approvals.ts";
import { isQuiet, replyBody } from "../presentation/reply-body.ts";
import type { GuardedDelivery } from "../routing/guarded-message.ts";
import { OwnTurn } from "../routing/own-turn.ts";
import { endOf, settleTurnIn } from "../routing/settle-turn.ts";
import { confirmationForSpeaker } from "../runtime/extensions/held-batch.ts";
import { toolTiers } from "../runtime/tool-tiers.ts";
import { withReplyFiles } from "../shared/reply-files.ts";
import { AgentMessages } from "./agent-messages.ts";
import { taskHandoffText } from "./agent-prompt.ts";
import type { Agent } from "./agent-store.ts";
import { GroupTurns } from "./group-turns.ts";
import { HelperJobs } from "./helper-jobs.ts";
import { HelperWork } from "./helper-work.ts";
import { roomProgress } from "./room-progress.ts";
import { type Routes, routesOf } from "./routes.ts";
import { TaskHelpers } from "./task-helpers.ts";
import { TaskInvocations } from "./task-invocations.ts";
import { forTaskToolTurn } from "./task-tool-scope.ts";
import { announce } from "./team-announce.ts";
import { mayApprove } from "./team-approval.ts";
import {
	beginApproval,
	type Publication,
	type ScheduledApproval,
	settleApproval,
	uncertainReply,
} from "./team-approvals.ts";
import type { TeamContext } from "./team-options.ts";
import { TeamPosts } from "./team-posts.ts";
import {
	type Chain,
	MAX_CHAIN_MESSAGES,
	type TeamTurnsOptions,
	type TurnExtra,
	type TurnHost,
	turnFlags,
} from "./team-turn-types.ts";

export { MAX_CHAIN_MESSAGES, type TeamTurnsOptions };

type Turn = Parameters<TurnHost["turn"]>;

/**
 * The agent team's turns: owner messages, background turns, group rounds, and messages between
 * agents, each posted under the answering agent's name.
 */
export class TeamTurns {
	readonly #options: TeamTurnsOptions;
	readonly routes: Routes;
	/** What keeps each temp knight working, and so when it is finished. */
	readonly helpers: HelperWork;
	readonly jobs: HelperJobs;
	readonly taskHelpers = new TaskHelpers();
	readonly taskInvocations = new TaskInvocations();
	/** The chain of each running turn, by session key, read by message_agent. */
	readonly #chains = new Map<ChannelKey, Chain>();
	/** One entry per running session. A knight may be working in several conversations. */
	readonly #working = new Map<
		ChannelKey,
		{ agent: string; channel: ChannelKey }
	>();
	/** When each agent or group (by `group:<name>`) last started or ended a turn. */
	readonly #lastActive = new Map<string, Date>();

	readonly #posts: TeamPosts;
	readonly #messages: AgentMessages;
	readonly #groups: GroupTurns;

	constructor(options: TeamTurnsOptions, context?: () => TeamContext) {
		this.#options = options;
		this.routes = routesOf(options);
		this.#posts = new TeamPosts(options);
		this.helpers = new HelperWork({
			store: options.store,
			places: options.places,
			queue: options.queue,
			runtime: options.runtime,
			changed: () => options.changed(),
			logger: options.logger,
		});
		const host: TurnHost = {
			options,
			routes: this.routes,
			helpers: this.helpers,
			chains: this.#chains,
			turn: (agent, scope, postTo, text, chain, extra) =>
				this.#turn(agent, scope, postTo, text, chain, extra),
			post: (channel, as, body) => this.#posts.post(channel, as, body),
			current: (agent) => this.#current(agent),
			forApproval: (speaker, pending) => this.#forApproval(speaker, pending),
			turnChannel: (scope) => this.turnChannel(scope),
			chunks: (channel, text) => this.#posts.chunks(channel, text),
		};
		this.#messages = new AgentMessages(host);
		this.jobs = new HelperJobs(host, this.#messages, context);
		this.#groups = new GroupTurns(host);
	}

	/** The legacy board shows one place, never a task conversation. */
	workingIn(agent: string): ChannelKey | undefined {
		let place: ChannelKey | undefined;
		for (const turn of this.#working.values())
			if (turn.agent === agent) place = turn.channel;
		return place;
	}

	/** Whoever started the run the agent's session is in; undefined outside a turn. */
	speakerOf(scope: AgentTurnScope): Speaker | undefined {
		return this.#chains.get(scope.session)?.speaker;
	}

	helperProvenance(scope: AgentTurnScope): Chain["provenance"] {
		const chain = this.#chains.get(scope.session);
		return chain?.helperHandoff ? "handoff" : chain?.provenance;
	}

	/** What started that run, when no person's message did. */
	causeOf(scope: AgentTurnScope): TurnCause | undefined {
		return this.#chains.get(scope.session)?.cause;
	}

	isFollowup(scope: AgentTurnScope): boolean {
		return (
			!!scope.task &&
			this.#chains.get(scope.session)?.followupSession === scope.session
		);
	}

	lastActive(agent: string): Date | undefined {
		return this.#lastActive.get(agent);
	}

	lastGroupActive(group: string): Date | undefined {
		return this.#lastActive.get(`group:${group}`);
	}

	/**
	 * The owner's message in an agent's channel; call inside its queue. `text` carries the
	 * reference, `replyText` is what they typed.
	 */
	async answerOwner(
		channel: ChannelKey,
		speaker: Speaker,
		text: string,
		replyText: string,
		attachments: TurnAttachments,
		delivery?: GuardedDelivery,
		approval?: TurnApproval,
	): Promise<TurnResult> {
		const agent = this.#agentOf(channel);
		const scope = this.#options.places.scopeOf(agent, channel);
		const confirmed = await this.approves(
			scope.session,
			speaker,
			replyText,
			delivery,
		);
		if (delivery) await delivery.accept();
		return this.#turn(
			agent,
			scope,
			channel,
			text,
			{ messages: 0, speaker },
			{
				attachments,
				approval: approval && { kind: "message", binding: approval },
				confirmed,
				steerable: true,
				byMessage: true,
				interactive: true,
			},
		);
	}

	/** Only the message in this session can confirm the actions it holds. */
	async approves(
		session: ChannelKey,
		speaker: Speaker,
		text: string,
		delivery?: GuardedDelivery,
	): Promise<PendingConfirmation | undefined> {
		const pending = await this.#options.runtime().heldActions(session);
		if (!pending) return;
		if (delivery) await delivery.check();
		const batch = this.#forApproval(speaker, pending);
		return batch && (await this.#options.confirmations.approves(batch, text))
			? batch
			: undefined;
	}

	/** The task claim owns delivery and stop. Nothing is posted to a place of the knight. */
	async answerTask(
		agent: Agent,
		scope: AgentTurnScope & { task: NonNullable<AgentTurnScope["task"]> },
		chain: Chain,
		text: string,
		{
			confirmed,
			taskFiles,
			unattended,
			timeLimitMs,
			approvalOrigin,
		}: {
			confirmed: PendingConfirmation | undefined;
			taskFiles: boolean;
			unattended?: boolean;
			timeLimitMs?: number;
			approvalOrigin?: ManagedOrigin;
		},
		taskProgress?: TurnExtra["taskProgress"],
		committed?: Promise<void>,
	): Promise<TurnResult> {
		// The dispatch decision and invocation are synchronous under the lease lock.
		// Never let a new campaign reach the runtime before its ledger commit succeeds.
		if (committed) await committed;
		return this.#turn(
			agent,
			scope,
			scope.session,
			chain.provenance
				? taskHandoffText(text)
				: attributed(chain.speaker, text),
			chain,
			{
				taskFiles,
				approval: approvalOrigin && { kind: "task", origin: approvalOrigin },
				taskProgress,
				unattended,
				timeLimitMs,
				...(!chain.provenance && { byMessage: true, confirmed }),
			},
		);
	}

	/** A turn no owner message started; call inside its queue. A report turn is interactive. */
	answerBackground(
		channel: ChannelKey,
		speaker: Speaker,
		text: string,
		interactive = false,
		timeLimitMs?: number,
		provenance?: Chain["provenance"],
		approval?: ScheduledApproval,
		cause?: TurnCause,
		helperHandoff?: true,
	): Promise<TurnResult> {
		const agent = this.#agentOf(channel);
		return this.#turn(
			agent,
			this.#options.places.scopeOf(agent, channel),
			channel,
			text,
			{ messages: 0, speaker, provenance, helperHandoff, cause },
			{
				approval: approval && { kind: "schedule", ...approval },
				...(interactive ? { interactive: true } : { unattended: true }),
				...(timeLimitMs === undefined ? {} : { timeLimitMs }),
			},
		);
	}

	#forApproval(
		speaker: Speaker,
		pending: PendingConfirmation,
	): PendingConfirmation | undefined {
		const tiers = this.#options.toolTiers ?? toolTiers();
		const runner = this.#options.runnerMinTier;
		const batch = confirmationForSpeaker(pending, speaker, tiers, runner);
		return batch && mayApprove(tiers, speaker, batch, runner)
			? batch
			: undefined;
	}

	/** The agent whose place it is. */
	#agentOf(channel: ChannelKey): Agent {
		const agent = this.#options.places.agentOf(channel);
		if (agent?.status !== "active")
			throw new AgentError(`no agent owns ${channel}`);
		return agent;
	}

	/**
	 * Runs one agent turn and posts its reply, or a failure notice, in `postTo` under the
	 * agent's name, then tells the turn's tools how it ended. Never rejects.
	 */
	async #turn(...turn: Turn): Promise<TurnResult> {
		const own = new OwnTurn(turn[4], this.#options.logger, turn[1].task);
		try {
			const [, agent, channel, , { speaker, provenance }, extra] = turn;
			return await own.run(
				{ channel, agent, speaker, provenance, byMessage: extra?.byMessage },
				() => this.#run(own, ...turn),
			);
		} finally {
			await own.end();
		}
	}

	async #run(
		own: OwnTurn,
		...[agent, scope, postTo, text, chain, extra = {}]: Turn
	): Promise<TurnResult> {
		const { logger, startTyping, showStop } = this.#options;
		const stopTyping = scope.task ? undefined : startTyping(postTo);
		// A temp knight is working for as long as a turn of it runs.
		this.helpers.begin(agent.name);
		const hideStop = scope.group || scope.task ? undefined : showStop(postTo);
		this.#chains.set(scope.session, chain);
		if (!scope.task)
			this.#working.set(scope.session, { agent: agent.name, channel: postTo });
		// Only a turn in an ordinary place can change where a message to this knight lands.
		if (!scope.group && !scope.task)
			this.#options.store.conversations.keep(agent.name, postTo, logger);
		this.#active(agent.name, scope.group);
		const turn = {
			agent: agent.name,
			kind: "agent",
			channel: postTo,
			speaker: chain.speaker,
			...(scope.group ? { group: scope.group } : {}),
		};
		this.#options.events?.turnStarted(turn);
		const interim = scope.task ? undefined : this.#posts.interim(postTo, agent);
		const progress = scope.task
			? extra.taskProgress
			: roomProgress(this.#options, postTo);
		let result: TurnResult;
		let origin: ManagedOrigin | undefined;
		let publication: Publication | undefined;
		const plan = extra.approval;
		try {
			const originalReply =
				plan?.kind === "schedule" && plan.binding.originalReply === true;
			const files = scope.task
				? extra.taskFiles === true
				: this.#posts.carriesFiles(postTo);
			// Named for a turn outside a queue task too; inside one, the task's channel is the same.
			result = await settleTurnIn(
				postTo,
				() =>
					withReplyFiles(files, () => {
						const runtime = this.#options.runtime();
						const request = {
							channel: postTo,
							selection: forTaskToolTurn(
								this.#options.selection(scope),
								scope,
								postTo,
								chain,
								extra.byMessage,
							),
							text,
							agent: scope,
							speaker: chain.speaker,
							...(chain.provenance ? { provenance: chain.provenance } : {}),
							...(chain.helperHandoff || (chain.provenance && !scope.task)
								? { helperHandoff: true as const }
								: {}),
							handle: own.handle,
							...(interim ? { interim } : {}),
							...(progress ? { progress } : {}),
						};
						if (plan) origin = beginApproval(plan);
						return runtime.runTurn({ ...request, ...turnFlags(extra, origin) });
					}),
				"agent turn",
			);
			if (origin && plan && plan.kind !== "task")
				publication = await settleApproval(
					origin,
					result,
					originalReply,
					logger,
					postTo,
				);
		} finally {
			hideStop?.();
			this.#chains.delete(scope.session);
			this.#working.delete(scope.session);
			this.#active(agent.name, scope.group);
			this.helpers.end(agent.name);
		}
		this.#options.events?.turnEnded({
			...turn,
			result: endOf(result),
		});
		if (scope.task) return own.handOver(result);
		try {
			if (!result.ok && !result.stopped) {
				logger.error(
					{ agent: agent.name, channel: postTo, err: result.error },
					"agent turn failed",
				);
			}
			if (isQuiet(result))
				logger.info(
					{ agent: agent.name, channel: postTo },
					"unattended turn had nothing to say; nothing posted",
				);
			else {
				const support = this.#posts.support(postTo);
				const reply = publication?.uncertain
					? uncertainReply(result, support.lang)
					: result;
				await own.answer((told) =>
					this.#posts.post(postTo, this.#current(agent), {
						...replyBody(reply, support),
						scheduledApprovals: publication?.scheduledApprovals,
						...told,
					}),
				);
			}
		} catch (error) {
			logger.error({ agent: agent.name, err: error }, "agent reply not posted");
		} finally {
			stopTyping?.();
		}
		return result;
	}

	#active(agent: string, group: string | undefined): void {
		const now = new Date();
		this.#lastActive.set(agent, now);
		if (group) this.#lastActive.set(`group:${group}`, now);
		this.#options.changed();
	}

	/** The agent's latest row, so a display name or avatar changed during the turn shows. */
	#current(agent: Agent): Agent {
		return this.#options.store.agent(agent.name) ?? agent;
	}

	/**
	 * Posts text under the caller's name in the channel of its turn: the group's in a group
	 * round, otherwise its own, as a change report is.
	 */
	async postAs(caller: AgentTurnScope, text: string): Promise<void> {
		const agent = this.#options.store.activeAgent(caller.name);
		const channel = this.turnChannel(caller);
		const chunks = this.#posts.chunks(channel, text);
		await this.#posts.post(channel, this.#current(agent), { chunks });
	}

	/** The channel the scope's turns run in: the group's in a group round, otherwise its own. */
	turnChannel(scope: AgentTurnScope): ChannelKey {
		const group = scope.group
			? this.#options.store.group(scope.group)
			: undefined;
		if (!group) return scope.home;
		// A seat of a room's group runs in that room; its running turn knows which.
		return (
			this.#working.get(scope.session)?.channel ??
			this.#options.places.seatChannel(group, scope)
		);
	}

	/**
	 * The assistant's own notice, such as a new release, posted in the coordinator's channel under
	 * its name: the entry channel, or, without one, its place on the first surface that has one.
	 */
	announce(text: string): Promise<void> {
		return announce(this.#options, this.routes, this.#posts, text);
	}

	message(...args: Parameters<AgentMessages["message"]>): string {
		return this.#messages.message(...args);
	}

	/** Delivers the agent messages the last run kept while it stopped; never rejects. */
	replayMessages(): Promise<void> {
		return this.#messages.replay(this.jobs);
	}

	/** What the team still writes that a shutdown must wait for. */
	busy(): string[] {
		return this.#messages.busy();
	}

	/** Ends the group channel's running round on Stop: the sessions to stop, or undefined when none runs. */
	readonly stopRound = (channel: ChannelKey) => this.#groups.stopRound(channel);

	/** The group's members read the backlog in their own seats, inside the channel queue. */
	answerGroup(...args: Parameters<GroupTurns["answerGroup"]>): Promise<void> {
		return this.#groups.answerGroup(...args);
	}
}

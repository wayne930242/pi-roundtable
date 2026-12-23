import type { TurnResult } from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { taskChannel } from "../domain/task-channel.ts";
import { taskHistoryWriter } from "../domain/task-history.ts";
import { taskTurnGuard } from "../domain/task-turn-guard.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import { type Speaker, tierAtLeast } from "../identity/speakers.ts";
import type { TaskLedgerView } from "../modules/task-ledger/ledger.ts";
import type {
	TaskConversation,
	TaskSessionResolver,
	TaskTurnLease,
} from "../plugin-api/task-conversation.ts";
import { waitingForApproval } from "./agent-ports.ts";
import { isHelper } from "./agent-rules.ts";
import { cancelledTurn } from "./task-invocations.ts";
import { withTaskRunStatus } from "./task-run-status.ts";
import { settleApproval, uncertainReply } from "./team-approvals.ts";
import type { TeamContext } from "./team-options.ts";

const refused = () => new AgentError("Task conversation unavailable.");

function hasTaskReads(
	manager: TaskSessionResolver,
): manager is TaskSessionResolver & Pick<TaskLedgerView, "get"> {
	return "get" in manager && typeof manager.get === "function";
}

/**
 * Bind the authenticated claim to the assignment it saw, not to a room or the knight's latest
 * turn. The manager owns access, liveness and assignment epochs. An open handle is not a grant.
 */
export async function openTaskConversation(
	{ options, turns }: TeamContext,
	{ principalId, tier, id }: Speaker,
	manager: TaskSessionResolver,
	conversationId: string,
): Promise<TaskConversation> {
	const channel = taskChannel(conversationId);
	if (
		!principalId ||
		principalId === SYSTEM_PRINCIPAL ||
		!tierAtLeast(tier, "member")
	)
		throw refused();
	const writer = taskHistoryWriter(manager);
	const resolve = async (readVersion = false) => {
		const identity = options.principals?.();
		if (!identity) throw refused();
		const current = await identity.speakerFor(principalId, tier);
		if (
			current.principalId !== principalId ||
			!tierAtLeast(tier, current.tier) ||
			(options.speakers === "owners" && current.tier !== "owner")
		)
			throw refused();
		const session = await manager.resolveSession(conversationId);
		if (!session || session.conversationId !== conversationId) throw refused();
		// An edit can keep the assignment alive while changing the text of a handoff.
		// Read only through the original ledger view, never an unrelated resolver's get().
		let version: number | undefined;
		if (readVersion && writer && hasTaskReads(manager)) {
			const task = await manager.get(session.taskId);
			if (
				task?.status !== "open" ||
				task.assignee !== session.agent ||
				!task.sessions.some(
					(s) =>
						s.conversationId === conversationId &&
						s.assignmentVersion === task.assignmentVersion,
				)
			)
				throw refused();
			version = task.version;
		}
		const agent = options.store.agent(session.agent);
		if (agent?.status !== "active" || isHelper(agent)) throw refused();
		return { agent, speaker: { ...current, id }, session, version };
	};
	const {
		agent: { name },
		session: { taskId },
	} = await resolve();
	const check = async (effect?: "turn" | "stop") => {
		// The directory replaces the object on every edit. If it changes during either
		// lookup, resolve once more: only the manager can distinguish a rename of the
		// display label from a new definition using the old name.
		let expected = options.store.agent(name);
		for (let attempt = 0; attempt < 2; attempt++) {
			const live = await resolve(effect === "turn");
			if (live.agent.name !== name || live.session.taskId !== taskId)
				throw refused();
			if (!effect || live.agent === expected) return live;
			expected = live.agent;
		}
		throw refused();
	};
	const binding = {
		channel,
		principal: principalId,
		taskId,
		conversationId,
		guard: taskTurnGuard(manager),
	};
	if (!!writer !== !!binding.guard || (writer && !manager.startRun))
		throw refused();
	const send = (
		text: string,
		beforeDispatch?: () => Promise<void>,
		veto?: (version: number | undefined) => boolean,
		requestId?: string,
		mode?: "handoff" | "followup",
	) =>
		turns.taskInvocations.enqueue(
			options.queue,
			binding,
			requestId,
			async (turn) => {
				if (typeof text !== "string") throw refused();
				const provenance = mode === "handoff" ? mode : undefined;
				const { speaker } = await check();
				if (binding.guard && !(await turn.pending())) {
					// Keep the caller's authenticated revision-conflict response, but never
					// send revoked queued input to the confirmation judge.
					await beforeDispatch?.();
					if (turn.cancelled)
						return provenance
							? cancelledTurn()
							: { ...cancelledTurn(), unsaved: true as const };
					throw refused();
				}
				const approved =
					!turn.cancelled &&
					!provenance &&
					(await turns.approves(channel, speaker, text));
				// The caller can veto a stale request, never replace the live assignment check.
				const admitted = async () => {
					if (beforeDispatch) await beforeDispatch();
					const live = await check(
						veto && !binding.guard?.unattended ? "turn" : undefined,
					);
					// A source exclusion can change while resolving the speaker and assignment.
					// Run surface checks outside SQL before locking the verified generation.
					if (turn.draft) await turn.draft.recheck();
					return live;
				};
				// No await between a veto and the effect it protects, including an approved turn.
				const guard = (
					live: Awaited<ReturnType<typeof check>>,
					lockedVersion?: number,
				) => {
					if (veto && veto(lockedVersion ?? live.version) !== false)
						throw refused();
					// Under the ledger's definition lock, an in-place edit can supply the latest label.
					// Without that proof, an object change still requires fresh resolution.
					const agent = options.store.agent(name);
					if (
						agent?.status !== "active" ||
						isHelper(agent) ||
						(lockedVersion === undefined && agent !== live.agent)
					)
						throw refused();
					return agent;
				};
				const checked = await admitted();
				if (writer) guard(checked);
				const turnId = crypto.randomUUID();
				const finish = await writer?.({
					principalId: checked.speaker.principalId,
					channel,
					session: checked.session,
					turnId,
					requireUnclosed: turn.requireUnclosed,
					checkDraft: turn.draft?.checkSession,
					validate: (version) => {
						guard(checked, version);
					},
					role: provenance ?? "user",
					text,
				});
				const scope = {
					name,
					session: channel,
					home: channel,
					task: { taskId, conversationId },
				};
				const answer = (
					live: typeof checked,
					lease?: TaskTurnLease,
					progress?: TurnRequest["progress"],
				) => {
					const runtime = options.runtime();
					return turn.dispatch(
						lease,
						turnId,
						(version, committed) => {
							const agent = guard(live, version);
							return turns.taskHelpers.during(
								scope,
								live.speaker,
								check,
								turn.helpers,
								() =>
									turns.answerTask(
										agent,
										scope,
										{
											messages: 0,
											speaker: live.speaker,
											provenance,
											cause: binding.guard?.cause,
											turnId,
											...(mode === "followup" && { followupSession: channel }),
										},
										text,
										{
											confirmed:
												approved && live.speaker.tier === speaker.tier
													? approved
													: undefined,
											taskFiles: finish !== undefined,
											unattended: binding.guard?.unattended,
											timeLimitMs: binding.guard?.timeLimitMs,
											approvalOrigin: turn.origin,
										},
										progress,
										committed,
									),
							);
						},
						() => runtime.stop(channel),
						live.speaker.id,
					);
				};
				let result: TurnResult | undefined;
				if (manager.startRun) {
					// Don't publish a run if the request expired while recording its text.
					const prior = veto && finish ? await admitted() : checked;
					if (veto) guard(prior);
					else if (finish && beforeDispatch) await beforeDispatch();
					const lease = await turn.publish(
						manager.startRun.bind(manager, conversationId),
						(version) => {
							guard(prior, version);
						},
					);
					if (!lease) return cancelledTurn();
					result = await withTaskRunStatus(
						lease,
						options.logger,
						// A refusal after publication must also settle the lease.
						async (progress) => answer(await admitted(), lease, progress),
						() => waitingForApproval(options.runtime(), channel),
						finish,
					);
					if (!result) throw refused();
				} else {
					result = await answer(finish ? await admitted() : checked);
					await finish?.(result);
				}
				// The assistant history and the exact run lease have now settled in
				// one commit. Transfer responsibility before attempting publication.
				if (turn.origin && result.ok) {
					const origin = turn.origin;
					turn.origin = undefined;
					const published = await settleApproval(
						origin,
						result,
						false,
						options.logger,
						channel,
					);
					if (published.uncertain) result = uncertainReply(result);
				}
				await check();
				return result;
			},
		);
	const stop = async (veto?: () => boolean, requestId?: string | null) => {
		const turn = turns.taskInvocations.capture(binding, requestId);
		const live = await check("stop");
		const validate = () => {
			if (veto && veto() !== false) throw refused();
			const agent = options.store.agent(name);
			if (
				agent?.status !== "active" ||
				isHelper(agent) ||
				(!binding.guard && agent !== live.agent)
			)
				throw refused();
		};
		validate();
		return turn ? turn.stop(validate, binding.guard) : false;
	};
	return {
		channel,
		run: (text, beforeDispatch, veto, requestId) =>
			send(text, beforeDispatch, veto, requestId),
		followup: (text, beforeDispatch, veto, requestId) =>
			send(text, beforeDispatch, veto, requestId, "followup"),
		handoff: (text, beforeDispatch, veto, requestId) =>
			send(text, beforeDispatch, veto, requestId, "handoff"),
		stop: (veto) => stop(veto),
		stopRequest: (id, veto) => stop(veto, id ?? null),
		async recentTranscript(limit) {
			await check();
			const entries = await options
				.runtime()
				.recentTranscript(channel, limit, { fullReplies: true });
			await check();
			return entries;
		},
	};
}

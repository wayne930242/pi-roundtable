import type { TurnResult } from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { taskChannel } from "../domain/task-channel.ts";
import { taskHistoryWriter } from "../domain/task-history.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import { type Speaker, tierAtLeast } from "../identity/speakers.ts";
import type { TaskLedgerView } from "../modules/task-ledger/ledger.ts";
import type {
	TaskConversation,
	TaskSessionResolver,
} from "../plugin-api/task-conversation.ts";
import { isHelper } from "./agent-rules.ts";
import { withTaskRunStatus } from "./task-run-status.ts";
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
	const send = (
		text: string,
		beforeDispatch?: () => Promise<void>,
		veto?: (version: number | undefined) => boolean,
		provenance?: "handoff",
	) =>
		options.queue.run(channel, async () => {
			if (typeof text !== "string") throw refused();
			const { speaker } = await check();
			const approved =
				!provenance && (await turns.approves(channel, speaker, text));
			// The caller can veto a stale request, never replace the live assignment check.
			const admitted = async () => {
				if (beforeDispatch) await beforeDispatch();
				return check(veto ? "turn" : undefined);
			};
			// No await between a veto and the effect it protects, including an approved turn.
			const guard = (live: Awaited<ReturnType<typeof check>>) => {
				if (
					veto &&
					(veto(live.version) !== false ||
						options.store.agent(name) !== live.agent)
				)
					throw refused();
			};
			const checked = await admitted();
			if (writer) guard(checked);
			const finish = await writer?.({
				principalId: checked.speaker.principalId,
				channel,
				session: checked.session,
				turnId: crypto.randomUUID(),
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
				progress?: TurnRequest["progress"],
			) => {
				guard(live);
				return turns.taskHelpers.during(scope, live.speaker, check, () =>
					turns.answerTask(
						live.agent,
						scope,
						{ messages: 0, speaker: live.speaker, provenance },
						text,
						{
							confirmed: approved && live.speaker.tier === speaker.tier,
							taskFiles: finish !== undefined,
						},
						progress,
					),
				);
			};
			let result: TurnResult | undefined;
			if (manager.startRun) {
				// Don't publish a run if the request expired while recording its text.
				if (veto) guard(finish ? await admitted() : checked);
				else if (finish && beforeDispatch) await beforeDispatch();
				result = await withTaskRunStatus(
					await manager.startRun(conversationId),
					options.logger,
					// A refusal after publication must also settle the lease.
					async (progress) => answer(await admitted(), progress),
					() => options.runtime().heldActions(channel),
					finish,
				);
				if (!result) throw refused();
			} else {
				result = await answer(finish ? await admitted() : checked);
				await finish?.(result);
			}
			await check();
			return result;
		});
	return {
		channel,
		run: (text, beforeDispatch, veto) => send(text, beforeDispatch, veto),
		handoff: (text, beforeDispatch, veto) =>
			send(text, beforeDispatch, veto, "handoff"),
		async stop(veto) {
			const live = await check(veto ? "stop" : undefined);
			if (
				veto &&
				(veto() !== false || options.store.agent(name) !== live.agent)
			)
				throw refused();
			turns.taskHelpers.stop(channel);
			return options.runtime().stop(channel);
		},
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

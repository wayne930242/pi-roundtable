import { AgentError } from "../domain/errors.ts";
import { taskChannel } from "../domain/task-channel.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import { type Speaker, tierAtLeast } from "../identity/speakers.ts";
import type {
	TaskConversation,
	TaskSessionResolver,
} from "../plugin-api/task-conversation.ts";
import { isHelper } from "./agent-rules.ts";
import type { TeamContext } from "./team-options.ts";

const refused = () => new AgentError("Task conversation unavailable.");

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
	const resolve = async () => {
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
		const agent = options.store.agent(session.agent);
		if (agent?.status !== "active" || isHelper(agent)) throw refused();
		return { agent, speaker: { ...current, id }, taskId: session.taskId };
	};
	const {
		agent: { name },
		taskId,
	} = await resolve();
	const check = async () => {
		const live = await resolve();
		if (live.agent.name !== name || live.taskId !== taskId) throw refused();
		return live;
	};
	const send = (
		text: string,
		beforeDispatch?: () => Promise<void>,
		provenance?: "handoff",
	) =>
		options.queue.run(channel, async () => {
			if (typeof text !== "string") throw refused();
			const { speaker } = await check();
			const approved =
				!provenance && (await turns.approves(channel, speaker, text));
			// The queue and judge can outlive the caller's credential or task revision.
			// Keep the core's own access check last: even the caller's check can take time.
			if (beforeDispatch) await beforeDispatch();
			const live = await check();
			const result = await turns.answerTask(
				live.agent,
				{
					name,
					session: channel,
					home: channel,
					task: { taskId, conversationId },
				},
				{ messages: 0, speaker: live.speaker, provenance },
				text,
				approved && live.speaker.tier === speaker.tier,
			);
			// A reply produced under an expired assignment stays in its original history.
			await check();
			return result;
		});
	return {
		channel,
		run: (text, beforeDispatch) => send(text, beforeDispatch),
		handoff: (text, beforeDispatch) => send(text, beforeDispatch, "handoff"),
		async stop() {
			await check();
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

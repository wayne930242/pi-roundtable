import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { ConversationPort } from "../contract/channels.ts";
import type { ChannelKey, SessionContext } from "../domain/sessions.ts";
import type { TaskPlaces, TaskWorkUse } from "../domain/task-background.ts";
import { taskConversationOf } from "../domain/task-channel.ts";
import type { Logger } from "../kernel/log.ts";

interface TaskOfferDeps {
	/** The ledger's word on its conversations, asked at use; undefined on a host without one. */
	places(): TaskPlaces | undefined;
	conversations: Pick<ConversationPort, "takesBackground">;
	logger: Logger;
}

/**
 * The tools whose work comes back as a background turn, for a knight's own task conversation: a
 * group seat, a one-call helper and a to-do's session are none. A session outlives its turns, so
 * each call asks the ledger again (`taskRunChannel`).
 */
export function offeredInTask(
	{ places, conversations, logger }: TaskOfferDeps,
	session: SessionContext,
	extension: () => ExtensionFactory,
): ExtensionFactory | null {
	const { agent, homeChannel: home, turnChannel } = session;
	const id = taskConversationOf(home);
	const ledger = places();
	if (
		!id ||
		!ledger ||
		agent?.task?.conversationId !== id ||
		agent.group !== undefined ||
		agent.home !== home ||
		agent.session !== home ||
		turnChannel !== home ||
		!conversations.takesBackground(home)
	)
		return null;
	return async (pi) => {
		try {
			if (!(await ledger.assigned(agent))) return;
		} catch (error) {
			logger.warn(
				{ channel: home, err: error },
				"could not tell whether the task conversation is still assigned",
			);
			return;
		}
		await extension()(pi);
	};
}

/** The task conversation itself, when the ledger lets the principal's running turn do this there. */
export async function taskRunChannel(
	places: TaskPlaces | undefined,
	channel: ChannelKey,
	principalId: string,
	use: TaskWorkUse,
	refused: (message: string) => Error,
): Promise<ChannelKey> {
	const reason = places
		? await places.refusal(channel, principalId, use)
		: "this host keeps no tasks";
	if (reason !== undefined)
		throw refused(`this task conversation does not take that now: ${reason}`);
	return channel;
}

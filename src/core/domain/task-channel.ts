import { AgentError } from "./errors.ts";
import type { ChannelKey } from "./sessions.ts";

// Like a group seat, a task conversation is not a place on any room surface.
const PREFIX = "agenttask:";
// Outside the UUID grammar: a one-call helper never owns a resolvable task conversation.
const HELPER_PREFIX = `${PREFIX}helper-`;
export const TASK_TOOL_GROUP = "roundtable:task-conversation";
const UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function taskChannel(conversationId: string): ChannelKey {
	if (typeof conversationId !== "string" || !UUID.test(conversationId))
		throw new AgentError("Invalid task conversation id.");
	return `${PREFIX}${conversationId}`;
}

export function taskHelperChannel(): ChannelKey {
	return `${HELPER_PREFIX}${crypto.randomUUID()}`;
}

export function isTaskHelperChannel(channel: ChannelKey): boolean {
	return channel.startsWith(HELPER_PREFIX);
}

export function isTaskChannel(channel: ChannelKey): boolean {
	return channel.startsWith(PREFIX);
}

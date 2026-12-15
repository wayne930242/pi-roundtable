import { AgentError } from "./errors.ts";
import type { ChannelKey } from "./sessions.ts";

// Like a group seat, a task conversation is not a place on any room surface.
const PREFIX = "agenttask:";
export const TASK_TOOL_GROUP = "roundtable:task-conversation";
const UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function taskChannel(conversationId: string): ChannelKey {
	if (typeof conversationId !== "string" || !UUID.test(conversationId))
		throw new AgentError("Invalid task conversation id.");
	return `${PREFIX}${conversationId}`;
}

export function isTaskChannel(channel: ChannelKey): boolean {
	return channel.startsWith(PREFIX);
}

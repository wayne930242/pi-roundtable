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

/** The conversation of a key `taskChannel` made; a helper's, a to-do's or a room's has none. */
export function taskConversationOf(channel: ChannelKey): string | undefined {
	if (!channel.startsWith(PREFIX)) return undefined;
	const id = channel.slice(PREFIX.length);
	return UUID.test(id) ? id : undefined;
}

export function taskHelperChannel(): ChannelKey {
	return `${HELPER_PREFIX}${crypto.randomUUID()}`;
}

// A recipient gets a fresh, non-resolvable key per explicit todo dispatch.
const TODO_PREFIX = `${PREFIX}todo-`;
export function todoChannel(): ChannelKey {
	return `${TODO_PREFIX}${crypto.randomUUID()}`;
}

// Under the to-do prefix, so a runtime that knows only to-dos still isolates a check and offers it no tool.
const CHECK_PREFIX = `${TODO_PREFIX}check-`;
/** The key of the coordinator's look at one requested task, apart from every conversation of its own. */
export function checkChannel(): ChannelKey {
	return `${CHECK_PREFIX}${crypto.randomUUID()}`;
}

export function isCheckChannel(channel: ChannelKey): boolean {
	return channel.startsWith(CHECK_PREFIX);
}

export function isTodoChannel(channel: ChannelKey): boolean {
	return channel.startsWith(TODO_PREFIX);
}

export function isTaskHelperChannel(channel: ChannelKey): boolean {
	return channel.startsWith(HELPER_PREFIX);
}

export function isTaskChannel(channel: ChannelKey): boolean {
	return channel.startsWith(PREFIX);
}

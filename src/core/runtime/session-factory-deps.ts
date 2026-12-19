import type { ChannelAttachmentReader } from "../contract/channel-attachment.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { TransientTask } from "../domain/sessions.ts";
import type { RunningTurn } from "./running-turn.ts";
import type { PiAgentRuntimeOptions } from "./runtime-types.ts";

/** What a session factory asks of the runtime that owns the turns. */
export interface SessionFactoryDeps {
	/** Read afresh for each tool call: one session serves many turns. */
	turn(channel: ChannelKey): RunningTurn | undefined;
	/** The formatting guidance of the surface the conversation's running turn replies on. */
	formatting(channel: ChannelKey): string | undefined;
	/**
	 * Reads a file of the channel the conversation's running turn is in, by its ids, asked when the
	 * model calls; it answers undefined when no turn runs or that channel's surface cannot read one.
	 * A worker's session (a task beside the turn) gets none.
	 */
	channelAttachment(channel: ChannelKey): ChannelAttachmentReader;
	/** Whether the conversation's running turn loads no memory, as the agent server's option keeps a speaker out of it. */
	withholdsMemory(channel: ChannelKey): boolean;
	/**
	 * Runs a task beside the conversation of `home`, under its gate, at the tier of the running
	 * turn of `turn`: the conversation's own channel, or an agent's seat in a group.
	 */
	runTask(
		scope: { turn: ChannelKey; home: ChannelKey },
		task: TransientTask,
	): Promise<string>;
}

export function sessionDeps(
	options: PiAgentRuntimeOptions,
	turns: ReadonlyMap<ChannelKey, RunningTurn>,
	runTask: SessionFactoryDeps["runTask"],
): SessionFactoryDeps {
	return {
		turn: (channel) => turns.get(channel),
		formatting: (channel) => {
			const reply = turns.get(channel)?.channel;
			return reply === undefined ? undefined : options.formatting?.(reply);
		},
		// The running turn's own channel, looked up when the model asks; no turn, no reader.
		channelAttachment: (channel) => (request) => {
			const reply = turns.get(channel)?.channel;
			return reply === undefined
				? undefined
				: options.channelAttachment?.(reply, request);
		},
		withholdsMemory: (channel) => turns.get(channel)?.withheld === true,
		runTask,
	};
}

import type { ChannelAttachmentReader } from "../contract/channel-attachment.ts";
import type { ClientPort } from "../domain/client.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { TransientTask } from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";

/** What a session factory asks of the runtime that owns the turns. */
export interface SessionFactoryDeps {
	/** The person the conversation's running turn is for. */
	speaker(channel: ChannelKey): Speaker | undefined;
	/** Where the conversation's running turn came from, as its transport reported it. */
	origin(channel: ChannelKey): string | undefined;
	/** What the client that started the conversation's running turn can do for its tools. */
	client(channel: ChannelKey): ClientPort | undefined;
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

import type { Agent, AgentGroup } from "../agents/agent-rules.ts";
import type { ChannelKey } from "../domain/sessions.ts";

/** The read half of the agent store: every inbound message asks, and only this process changes them. */
export interface AgentDirectory {
	agents(): Agent[];
	/** Configured intake role, including the coordinator on a mixed host. Not a liveness or access check. */
	isFixedEntry?(name: string): boolean;
	agent(name: string): Agent | undefined;
	/** The agent, or throws AgentError when it is unknown or archived. */
	activeAgent(name: string): Agent;
	/** @deprecated Finds an agent by its Discord channel only; read `placeOwner`, which takes a place of any surface. Removed in 1.0. */
	agentByChannel(channelId: string): Agent | undefined;
	groups(): AgentGroup[];
	group(name: string): AgentGroup | undefined;
	/** @deprecated Finds a group by its Discord channel only; read `placeOwner`, which takes a place of any surface. Removed in 1.0. */
	groupByChannel(channelId: string): AgentGroup | undefined;
	/**
	 * The agent or group whose place the conversation key is, on any surface that holds places and
	 * whatever the owner's status; undefined for a key that is nobody's place. Optional, because a
	 * directory written before places were providers has none.
	 */
	placeOwner?(
		key: ChannelKey,
	): { kind: "agent" | "group"; name: string } | undefined;
}

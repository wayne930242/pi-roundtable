import type { AgentRuntime, ContextUse } from "../contract/runtime.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { ThinkingSetting } from "../domain/models.ts";

export type { ContextUse };

/** The part of the runtime the agent team drives. */
export type AgentTurnRunner = Pick<
	AgentRuntime,
	| "runTurn"
	| "heldActions"
	| "hasHeldActions"
	| "startFresh"
	| "deleteConversation"
	| "discardEnded"
	| "contextUsage"
>;

/** Unlike heldActions, this status includes staged approvals and is never judge input. */
export async function waitingForApproval(
	runtime: Pick<AgentTurnRunner, "heldActions" | "hasHeldActions">,
	key: ChannelKey,
) {
	return runtime.hasHeldActions
		? runtime.hasHeldActions(key)
		: !!(await runtime.heldActions(key));
}

/** The models an agent can run on, and the assistant's own, which unset agents follow. */
export interface AgentModels {
	/** The assistant's thinking is `auto`: the judge picks each turn's level. */
	defaults: { model: string; thinking: ThinkingSetting };
	/** Every model the host can run, as `<provider>/<id>`. */
	usable(): Promise<string[]>;
}

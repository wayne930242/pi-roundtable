import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type { TaskLedgerView } from "./ledger.ts";

export type { TaskChange } from "./ledger-tasks.ts";

export interface TaskLedger {
	/** Pass the signed-in owner's server-resolved speaker, never a tool's speaker. When
	 * authenticated by a linked account, pin that identity through the final turn decision. */
	forOwner(speaker: Speaker & { identity?: IdentityRef }): TaskLedgerView;
	/** Pass the actual host turn, not tool arguments. An agentless turn has no ledger access. */
	forTurn(
		turn: Pick<ToolTurn, "speaker" | "channel" | "agent">,
	): TaskLedgerView;
}

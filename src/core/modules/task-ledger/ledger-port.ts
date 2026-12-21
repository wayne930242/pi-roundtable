import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type {
	ManagedAdmission,
	ManagedCard,
	ManagedRef,
} from "../../plugin-api/managed-approvals.ts";
import type { TaskLocation } from "./approval-origins.ts";
import type { entryHooks } from "./entry-hooks.ts";
import type { incomingHook, OwnerWebhookView } from "./inbox-hooks.ts";
import type { TaskLedgerView } from "./ledger.ts";

export type { TaskChange } from "./ledger-tasks.ts";

export interface TaskLedger {
	/** Re-read one exact card with its task locator. No search by agent or title. */
	approval?(
		admission: ManagedAdmission,
		key: ManagedRef,
	): Promise<(TaskLocation & { card: ManagedCard }) | undefined>;
	/** Pass the signed-in owner's server-resolved speaker, never a tool's speaker. When
	 * authenticated by a linked account, pin that identity through the final turn decision. */
	forOwner(
		speaker: Speaker & { identity?: IdentityRef },
	): TaskLedgerView & OwnerWebhookView;
	/** A webhook token permits a deposit, never task reads or owner actions. */
	incoming?: ReturnType<typeof incomingHook>;
	/** Trusted surface only: bind a fixed entry to the consenting owner and file an unassigned notification. */
	entryHooks?: ReturnType<typeof entryHooks>;
	/** Pass the actual host turn, not tool arguments. An agentless turn has no ledger access. */
	forTurn(
		turn: Pick<ToolTurn, "speaker" | "channel" | "agent">,
	): TaskLedgerView;
}

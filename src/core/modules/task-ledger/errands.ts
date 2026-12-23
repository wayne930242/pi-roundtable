import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import { checkUnclosed } from "./campaigns.ts";
import type { Target } from "./inbox-hooks.ts";
import { TaskLedgerError } from "./ledger-error.ts";
import type { LiveLink } from "./reads.ts";

/** A due schedule or a delegated report on its way back to the conversation that set it up.
 * Like an inbox delivery, only a private, single-use owner view gets this value. */
export interface Errand extends Target {
	conversationId: string;
	assignmentVersion: number;
	message: string;
	/** A schedule's own limit. */
	timeLimitMs?: number;
	/** The locked dispatch took it. Whatever happens after that, it is never sent again. */
	spent: boolean;
}

/** The caller holds the task lock and has already found the task open, the link's assignment
 * current and the knight's definition the assigned one. An edit or a progress note while the
 * errand waited is no reason to drop it; another assignment or a closing is. */
export async function checkErrand(
	tx: TransactionSQL,
	errand: Errand,
	row: LiveLink,
	lease?: string,
) {
	if (
		errand.spent ||
		row.id !== errand.taskId ||
		row.conversation_id !== errand.conversationId ||
		row.assignment_version !== errand.assignmentVersion
	)
		throw new TaskLedgerError("conflict");
	await checkUnclosed(tx, errand.conversationId);
	// A cached tier can outlive the role; the row does not.
	if (!(await lockOwner(tx, errand.owner))) throw new TaskLedgerError("denied");
	if (lease) errand.spent = true;
}

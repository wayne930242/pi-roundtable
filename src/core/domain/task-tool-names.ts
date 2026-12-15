/** A call that stops before the ledger can tag its result leaves only its name in history. */
export const LEDGER_TOOLS = [
	"task_archive",
	"task_assign",
	"task_complete",
	"task_create",
	"task_current",
	"task_defer",
	"task_edit",
	"task_get",
	"task_progress",
	"task_reopen",
	"task_report",
	"task_search",
] as const;

export type LedgerToolName = (typeof LEDGER_TOOLS)[number];

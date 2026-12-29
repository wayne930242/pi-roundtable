/** A call that stops before the ledger can tag its result leaves only its name in history. */
export const LEDGER_TOOLS = [
	"rt",
	"task_archive",
	"task_assign",
	"task_check",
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
	"task_standing_review",
	"task_todo",
	"todo",
] as const;

export type LedgerToolName = (typeof LEDGER_TOOLS)[number];

/** Ledger arguments and results are private even when a call ends before it gets an owner tag. */
export function isLedgerTool(name: string): boolean {
	return LEDGER_TOOLS.some((tool) => tool === name);
}

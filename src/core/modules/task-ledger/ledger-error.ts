export class TaskLedgerError extends Error {
	override name = "TaskLedgerError";
	constructor(
		readonly code:
			| "denied"
			| "not-found"
			| "conflict"
			| "invalid"
			| "transition",
		/** With "conflict": the revision is right, but something of the task still runs or waits. */
		readonly busy = false,
	) {
		super(`Task ledger: ${code}`);
	}
}

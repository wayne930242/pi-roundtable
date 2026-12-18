export class TaskLedgerError extends Error {
	override name = "TaskLedgerError";
	constructor(
		readonly code:
			| "denied"
			| "not-found"
			| "conflict"
			| "invalid"
			| "transition",
	) {
		super(`Task ledger: ${code}`);
	}
}

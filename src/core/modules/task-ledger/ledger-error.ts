export class TaskLedgerError extends Error {
	override name = "TaskLedgerError";
	constructor(
		readonly code:
			| "denied"
			| "not-found"
			| "conflict"
			| "invalid"
			| "transition",
		readonly reason?: "suggested-knight-replaced",
	) {
		super(`Task ledger: ${code}`);
	}
}

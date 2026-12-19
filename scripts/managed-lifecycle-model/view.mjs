const progress = {
	start: "ready",
	ready: "reserved",
	lock: "row wait",
	inspect: "checking",
	load: "needs DB",
	fetch: "loading",
	commit: "loaded",
	done: "done",
};
function pool(v) {
	const busy = v.job === "queued" ? " / pinned" : "";
	return (
		Object.values(v.pc)
			.map((p, i) => `${i + 1} ${progress[p]}`)
			.join(" / ") +
		busy +
		(v.emitted === "orphan" ? " / false orphan" : "")
	);
}
function exact({ card, pending, output }) {
	return (
		`${card.id === 1 ? "Original" : "New"} ${card.phase}` +
		(pending.pc === "reading" ? ` / Stop waiting on ${pending.ref}` : "") +
		(output.command === "oldReceipt" ? " / original receipt" : "")
	);
}
function lifecycle({ db, job, seen }) {
	const suffix =
		(seen.target === "foreign" ? " / peer offers Stop" : "") +
		(seen.refused ? " / no route" : "") +
		(seen.after ? " / late start" : "");
	if (job.pc === "rejected") return "Decision rolled back";
	if (db.phase === "queued") return `Approved and queued${suffix}`;
	if (db.phase === "dispatched")
		return (
			(job.pc === "running"
				? "Effect started"
				: job.pc === "returned"
					? "Result ready"
					: "Claim committed") + suffix
		);
	if (db.phase === "stopping")
		return (
			(seen.ack === "none"
				? "Stop recorded"
				: seen.delivered
					? "Abort sent"
					: "No signal") + suffix
		);
	return (
		{
			open: "Awaiting decision",
			declined: "Declined",
			cancelled: "Cancelled",
			succeeded: "Succeeded",
			failed: "Failed",
			unknown: "Unknown result",
			stale: "Retired",
			stopped: job.calls ? "Stopped after start" : "Stopped before start",
		}[db.phase] + suffix
	);
}
export const state = (v) => (v.pc ? pool(v) : v.card ? exact(v) : lifecycle(v));
const labels = {
	Reserve: "Reserve a connection",
	Begin: "Start transaction",
	Row: "Lock operation",
	Request: "Look up session",
	Query: "Borrow connection",
	Commit: "Commit and release",
	RunJob: "Complete queued work",
	Probe: "Check live lock",
	Approve: "Approve",
	Decline: "Decline",
	RejectDecision: "Roll back",
	LostDecision: "Lose decision reply",
	Attach: "Receive ticket",
	RepeatPress: "Press again",
	Observe: "Read target",
	Stop: "Request Stop",
	Notify: "Return Stop receipt",
	Dequeue: "Burn ticket",
	Claim: "Commit claim",
	FailClaim: "Lose claim proof",
	FencedClaim: "Reject stale ticket",
	FinalRead: "Recheck before effect",
	Invoke: "Call tool",
	Finish: "Save result",
	LoseFinish: "Lose result",
	Release: "Release lease",
	Disconnect: "Lose only the lease",
	Crash: "Restart",
	Recover: "Reconcile on read",
	Again: "Repeat effect",
	Control: "Request target",
	Decide: "Approve this card",
	BeginStop: "Look up Stop target",
	EarlierStop: "Another Stop wins",
	Run: "Start tool",
	Reissue: "Issue new card",
	OldReceipt: "Return original Stop receipt",
	Revoke: "Refuse after access changed",
};
export function step(action, from, to) {
	if (action === "Stop" && to.output?.actor === "stopper")
		return `Stop-only reader stops request ${to.output.checked}`;
	if (action === "Decide" && to.output.actor === "decider")
		return "Decision-only reader approves";
	if (action === "FailClaim")
		return to.job.claim === "rollback"
			? "Claim rolls back"
			: "Lose claim reply";
	if (action === "Return")
		return from.pc ? "Release nested connection" : "Tool returns";
	if (action === "Stop" && to.seen?.refused) return "Cannot reach owner";
	if (action === "Notify" && to.seen.delivered) return "Send abort";
	if (action === "Finish" && from.db.phase === "stopping") {
		if (to.db.phase === "succeeded") return "Save earlier success";
		if (to.db.phase === "failed") return "Save failure";
		return to.job.calls ? "Cannot undo effect" : "No effect";
	}
	if (action === "Invoke" && !to.job.calls) return "Skip tool";
	if (!labels[action]) throw new Error(`Unlabelled action: ${action}`);
	return labels[action];
}

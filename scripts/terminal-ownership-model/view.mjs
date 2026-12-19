const jobs = {
	prepared: "Approval pending",
	unconfirmed: "Approved before attachment",
	waiting: "In the queue",
	running: "Tool started",
	settled: "Tool settled",
	rejected: "Approval rolled back",
	retired: "Retired",
};
function queue(v) {
	const job =
		v.job === "waiting" && v.worker === "returned"
			? "Queue returned"
			: jobs[v.job];
	const receipt =
		v.peer === "missing"
			? "no terminal receipt"
			: v.peer === "receipt"
				? "peer has receipt"
				: v.peer === "earlyAck"
					? "premature receipt"
					: v.peer === "unavailable"
						? "peer refused"
						: "";
	const response = {
		pending: "reply pending",
		delivered: "abort sent",
		answered: "answered",
		rollback: "Stop rejected",
	}[v.response];
	return [
		job,
		v.row !== "open" ? v.row : "",
		v.pin ? "pinned" : "free",
		v.signal && v.response !== "delivered" ? "signalled" : "",
		response,
		v.retry !== "none" ? "owner retry" : "",
		receipt,
		v.worker === "afterRetry" ? "queue resumed after receipt" : "",
		v.job === "retired" && v.worker === "returned" ? "queue resumed" : "",
	]
		.filter(Boolean)
		.join(" / ");
}
function handoff(v) {
	const status = {
		staging: "Origin holds prompts",
		committed: "Publication committed",
		aborted: "Discarded before reply",
		withdrawn: "Unbound rows withdrawn",
		discarded: "Discarded before publication",
		rollback: "Publication rolled back",
		refresh: "Published and refreshing",
		resolved: "Refresh complete",
		listed: v.shown.length ? "Card listed" : "No card",
		spent: "Tool ran",
		done: "Released",
	}[v.pc];
	const conflict = v.stage.some((i) => v.watch.includes(i));
	return [
		status,
		conflict ? "two owners" : "",
		v.event !== "none" ? v.event : "",
		v.retired.length ? "sibling withdrawn" : "",
		`closes ${Object.values(v.closes).join(" and ")}`,
		v.late ? "ran after close" : "",
	]
		.filter(Boolean)
		.join(" / ");
}
function decline(v) {
	if (v.reply === "none") return "Awaiting decision";
	if (v.reply === "rollback") return "Decline rolled back";
	return [
		v.row,
		v.reply === "pending" ? "reply pending" : "confirmed",
		v.observed !== "none" ? `early ${v.observed}` : "",
		v.withdrawn ? "close sent withdrawal" : "",
		v.repeated ? "repeated" : "",
		`callbacks ${v.calls}`,
	]
		.filter(Boolean)
		.join(" / ");
}
export const state = (v) => (v.job ? queue(v) : v.pc ? handoff(v) : decline(v));
const labels = {
	Approve: "Approve",
	Rollback: "Reject approval at commit",
	Attach: "Hand off to queue",
	Start: "Start tool",
	StopWrite: "Commit Stop",
	RejectStop: "Roll back Stop",
	SourceAbort: "Abort the queue signal",
	CloseRow: "Record terminal status",
	Deliver: "Deliver abort",
	Reply: "Return to caller",
	OwnerRetry: "Owner retries Stop",
	Probe: "Peer retries before signal",
	Retire: "Release waiting pin",
	Replay: "Peer retries after cleanup",
	LateRun: "Let queue resume",
	Settle: "Save result",
	Unlock: "Release execution pin",
	WithdrawSibling: "Withdraw second prompt",
	Commit: "Commit live prompts",
	DiscardPending: "Discard while awaiting reply",
	RecoverPending: "Handle publication reply",
	Publish: "Bind native prompt",
	Refresh: "Return from publication",
	List: "List cards",
	Dispose: "Dispose remaining prompts",
	Write: "Commit decline",
	Stop: "Commit cancellation",
	Observe: "Observe committed decision",
	Confirm: "Receive commit reply",
	Duplicate: "Repeat decision",
};
export function step(action, from, to) {
	if (action === "Approve" && from.pc) return "Approve the listed card";
	if (action === "Abandon")
		return to.pc === "rollback"
			? "Reject publication at commit"
			: "Discard staged turn";
	if (action === "InterruptOrigin")
		return {
			reset: "Reset session",
			dispose: "Dispose runtime",
			discard: "Discard origin",
		}[to.event];
	if (action === "Rollback" && from.reply) return "Roll back decline";
	if (action === "Observe")
		return to.observed === "read"
			? "Read receipt"
			: "Repeat decline before reply";
	if (action === "CloseRow") return `Mark ${to.row}`;
	if (!labels[action]) throw new Error(`Unlabelled action: ${action}`);
	return labels[action];
}

export const title = "One turn on the original task link";

const phases = {
	ready: "Input available",
	recorded: "Request saved",
	published: "Card working",
	checking: "Checking assignment",
	sent: "Turn dispatched",
	running: "Runtime registered",
	reply: "Reply ready",
	held: "Approval needed",
	failed: "Turn failed",
	aborted: "Turn aborted",
	refused: "Dispatch refused",
};

const cards = {
	absent: "No card",
	idle: "Idle",
	waiting: "Waiting for approval",
	blocked: "Blocked",
	stopped: "Stopped",
	active: "Card working",
	writing: "Writing",
};

export function state(v) {
	if (v.stage === "ready" && v.mode === "handoff") return "Handoff ready";
	if (v.stage === "ready" && v.card === "waiting") return "Approval received";
	if (v.host === "down") return "Host lost";
	if (v.agent === "away") return "Agent archived";
	if (v.host === "back" && ["active", "writing"].includes(v.card)) {
		if (v.stop.startsWith("asked"))
			return v.target === "first"
				? "Earlier Stop in transit"
				: "Stop requested by observer";
		if (v.stop === "miss") return "No local runtime to stop";
		return "Observer sees a working card";
	}
	if (v.host === "observed") {
		if (v.lease === "other") return "Another host owns the card";
		if (!["active", "writing"].includes(v.card))
			return `Checking - ${cards[v.card]}`;
		return v.proof === "first" ? "Runner confirmed dead" : "No proof of loss";
	}
	if (
		v.event.op === "refresh" &&
		v.proof === "first" &&
		v.lease === v.proof &&
		v.card === "active"
	)
		return "Only Stop remains";
	if (v.stage === "done") {
		if (v.lease === "other") return "Replacement still working";
		if (v.event.op === "append" && v.card === "idle")
			return "Reply and files saved";
		return cards[v.card];
	}
	if (
		v.stage === "sent" &&
		["run", "handoff", "confirmed"].includes(v.event.op) &&
		(v.event.token !== v.turn || v.revoked)
	)
		return v.approval === "executed"
			? "Revoked approval spent"
			: "Revoked turn dispatched";
	if (["published", "checking"].includes(v.stage) && v.lease !== v.turn) {
		const owner =
			v.lease === "other" ? "Replacement working" : "Restored without lease";
		return `${owner} - ${v.stage === "published" ? "before lookup" : "checking assignment"}`;
	}
	if (v.stop === "cancel") return "Request cancelled";
	if (v.stage === "running" && v.stop === "ack") {
		if (v.target === "unknown")
			return v.helper
				? "Parent and helper accept Stop without a target id"
				: "Runtime accepts Stop without a target id";
		if (v.target !== v.turn)
			return v.helper
				? "Fresh parent and helper accept earlier Stop"
				: "Fresh turn accepts earlier Stop";
		if (v.revoked) return "Revoked turn accepts Stop";
		return v.helper ? "Parent and helper accept Stop" : "Stop acknowledged";
	}
	if (v.helper)
		return v.turn === "fresh" ? "Fresh helper running" : "Helper running";
	if (v.stop.startsWith("asked") || v.stop.startsWith("looking")) {
		if (v.target === "unknown") return "Stop without an identified turn";
		if (v.target !== v.turn) return `${phases[v.stage]} - earlier Stop pending`;
		return v.stop.startsWith("asked") ? "Stop requested" : "Checking Stop";
	}
	return phases[v.stage];
}

const labels = {
	BeginLookup: "recheck the request",
	RegisterRuntime: "begin execution",
	StartHelper: "start a helper for this turn",
	Return: "runtime returns",
	Archive: "archive the agent",
	Restore: "restore the same agent",
	TakeOver: "another run takes over",
	OtherFinish: "replacement finishes",
	Relabel: "change the display name",
	EditTask: "edit the task",
	BeginStop: "begin the Stop lookup",
	Withdraw: "keep the saved input without publishing",
	Crash: "lose the process",
	Reboot: "restart and load the card",
	ObserveLive: "check a live run from another host",
	Inspect: "check ownership evidence",
	LateStatus: "record a non-active status",
};

export function step(action, from, to) {
	switch (action) {
		case "Record":
			if (to.turn === "first") return "record the input";
			if (to.mode === "confirmed") return "approve again";
			return from.approval === "held"
				? "decline the held action"
				: "send fresh input";
		case "Publish":
			return from.stage === "recorded"
				? "publish the run"
				: "replay saved input";
		case "Dispatch":
			if (to.approval === "dismissed" && from.approval === "held")
				return "dispatch without releasing the held action";
			return to.event.op === "refuse"
				? "reject the request"
				: `dispatch ${to.event.op}`;
		case "RequestStop":
			return to.target === "unknown"
				? "press Stop without a target id"
				: "press Stop";
		case "HandleStop":
			if (to.stop === "cancel") return "cancel before dispatch";
			if (to.stop !== "ack") return "Stop returns false";
			return to.turn === "fresh" && to.target === "first"
				? "new runtime accepts earlier Stop"
				: "runtime accepts Stop";
		case "Progress":
			return to.event.op === "progress"
				? "report writing"
				: "reject stale progress";
		case "Refresh":
			return to.event.op === "edit"
				? "edit the card in place"
				: "refresh the original link";
		case "Finish":
			return to.event.op === "ignored"
				? "reject the stale result"
				: "settle the turn";
		default:
			if (!labels[action])
				throw new Error(`Unknown action ${action} at ${from.stage}`);
			return labels[action];
	}
}

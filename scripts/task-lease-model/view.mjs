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
};

export function state(v) {
	if (v.stage === "ready" && v.card === "absent") return "Handoff ready";
	if (v.stage === "ready" && v.card === "waiting") return "Approval received";
	if (v.host === "down") return "Host lost";
	if (v.agent === "away") return "Agent archived";
	if (v.host === "back" && v.card === "active") {
		if (v.stop.startsWith("asked")) return "Stop requested after restart";
		if (v.stop === "miss") return "No local runtime to stop";
		return "Restarted with a working card";
	}
	if (v.host === "observed") {
		if (v.lease === "other") return "Another host owns the card";
		if (v.card !== "active") return `Checking - ${cards[v.card]}`;
		return v.proof === "none" ? "No proof of loss" : "Runner confirmed dead";
	}
	if (v.event.op === "refresh" && v.proof !== "none" && v.lease === v.proof)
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
		v.event.token !== v.turn
	)
		return "Revoked turn dispatched";
	if (["published", "checking"].includes(v.stage) && v.lease !== v.turn) {
		const owner =
			v.lease === "other" ? "Replacement working" : "Restored without lease";
		return `${owner} - ${v.stage === "published" ? "before lookup" : "checking assignment"}`;
	}
	if (v.stage === "running" && v.stop === "ack")
		return v.turn === "fresh"
			? "Fresh runtime acknowledges Stop"
			: "Stop acknowledged";
	if (v.stop.startsWith("asked"))
		return v.turn === "fresh"
			? `${phases[v.stage]} - earlier Stop pending`
			: "Stop requested";
	return phases[v.stage];
}

const labels = {
	BeginLookup: "recheck the request",
	RegisterRuntime: "begin execution",
	Return: "runtime returns",
	Archive: "archive the agent",
	Restore: "restore the same agent",
	TakeOver: "another run takes over",
	Relabel: "change the display name",
	EditTask: "edit the task",
	RequestStop: "press Stop",
	Crash: "lose the process",
	Reboot: "restart and load the card",
	Inspect: "check ownership evidence",
	Refresh: "refresh the original link",
};

export function step(action, from, to) {
	switch (action) {
		case "Record":
			return to.turn === "fresh" ? "send fresh input" : "record the input";
		case "Publish":
			return from.stage === "recorded"
				? "publish the run"
				: "replay saved input";
		case "Dispatch":
			return to.stage === "refused"
				? "reject the request"
				: `dispatch ${to.event.op}`;
		case "HandleStop":
			if (to.stop !== "ack") return "Stop returns false";
			return to.turn === "fresh"
				? "new runtime accepts earlier Stop"
				: "runtime accepts Stop";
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

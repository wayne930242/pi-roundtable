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
	if (v.host === "down") return "Host lost";
	if (v.agent === "away") return "Agent archived";
	if (v.host === "back" && v.card === "active") {
		if (v.stop === "asked") return "Stop requested after restart";
		if (v.stop === "miss") return "No local runtime to stop";
		return "Restarted with a working card";
	}
	if (v.host === "observed")
		return v.proof === "none" ? "No proof of loss" : "Runner confirmed dead";
	if (v.event.op === "refresh" && v.proof !== "none" && v.lease === v.proof)
		return "Only Stop remains";
	if (v.stage === "done")
		return v.event.op === "append" ? "Reply and files saved" : cards[v.card];
	if (v.stage === "sent" && v.event.op !== "none" && v.event.op === "run" && v.event.token !== v.turn)
		return "Revoked turn dispatched";
	if (["published", "checking"].includes(v.stage)) {
		if (v.lease === "other") return `New run owns card - ${phases[v.stage]}`;
		if (v.agent === "restored") return `Restored without lease - ${phases[v.stage]}`;
	}
	return phases[v.stage];
}

const labels = {
	Publish: "publish the run",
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
		case "Dispatch":
			return to.stage === "refused" ? "reject the request" : `dispatch ${to.event.op}`;
		case "HandleStop":
			return to.stop === "ack" ? "runtime accepts Stop" : "Stop returns false";
		case "Finish":
			return to.event.op === "ignored" ? "reject the stale result" : "settle the turn";
		default:
			if (!labels[action]) throw new Error(`Unknown action ${action} at ${from.stage}`);
			return labels[action];
	}
}

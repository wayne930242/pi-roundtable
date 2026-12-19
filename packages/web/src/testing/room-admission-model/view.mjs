export const title = "Room membership and delivery";
const phases = {
	ready: "Following",
	login: "Leave at login",
	gate: "Checking gate",
	refused: "Leave refused",
	visible: "Visibility reported",
	lifted: "Gate lifted",
	one: "First post",
	closed: "Prompt closed",
	two: "Second post",
	leaving: "Stopping delivery",
	left: "Left room",
	gone: "Old subscription retired",
	fresh: "Rejoined",
	done: "New post",
};
const progress = {
	idle: "not started",
	login: "at login",
	gate: "at gate",
	read: "checking access",
	again: "left",
	closing: "closing",
	done: "finished",
};
const list = (seq) => Object.values(seq).join(" then ");
export function state({ s }) {
	const member = !s.open
		? s.member
			? "Closed with membership"
			: "Disconnected"
		: s.member
			? "Subscribed"
			: "Not subscribed";
	if (s.phase === "start") return member;
	const parts = [];
	if (s.phase === "cross") {
		parts.push(
			`First ${s.action} ${progress[s.first]}`,
			`later frame ${progress[s.later]}`,
			member,
		);
		if (s.action === "join" && s.later === "read" && s.first === "done")
			parts.push(
				s.join === 2 ? "new join still pending" : "new join cancelled",
			);
		if (s.gated) parts.push("gated");
		if (s.old) parts.push("render pending");
		if (s.fenced) parts.push("traffic stopped");
	} else {
		parts.push(phases[s.phase], member);
		if (s.old) parts.push("old card rendering");
		if (s.first === "late") parts.push("earlier leave still at login");
		if (s.join === 2) parts.push("new join pending");
	}
	if (s.pending.length) parts.push(`waiting for ${s.pending.join(" and ")}`);
	if (s.latest)
		parts.push(
			s.hold
				? `held for ${s.hold}`
				: s.truth === "yes"
					? "can read"
					: s.truth === "no"
						? "denied"
						: "no hold",
		);
	if (s.dq[1]) parts.push(`held ${list(s.dq)}`);
	if (s.hq[1]) parts.push(`queued ${list(s.hq)}`);
	if (s.desk[1]) parts.push(`received ${list(s.desk)}`);
	if (s.host[1]) parts.push(`received ${list(s.host)}`);
	if (s.peer[1]) parts.push("other reader received new post");
	if (s.notice) parts.push("page notified");
	return parts.join(". ");
}
const labels = {
	Refresh: "Recheck reading access",
	Replace: "Replace the check",
	IntendLeave: "Request leave",
	Login: "Pass login",
	Refuse: "Gate refuses leave",
	Visibility: "Report visibility",
	Lift: "Lift gate and replay open prompt if subscribed",
	Post: "Publish first message",
	ClosePrompt: "Close prompt",
	SecondPost: "Publish second message",
	Drain: "Process next host message",
	PeerDrain: "Send to other reader",
	Exit: "Leave or disconnect",
	Admit: "Retire old subscription",
	Renew: "Complete new join and replay current prompt",
	FreshPost: "Publish new message",
	NewJoin: "Request a new subscription",
	LateLeave: "Ignore late leave",
	Obsolete: "Queue old post and withdraw old prompt",
	LaterLogin: "Later frame passes login",
	LaterGate: "Admit later frame",
	RejoinFrame: "Subscribe again",
	LaterGrant: "Grant later read",
	FirstGate: "Finish first gate check",
	FirstGrant: "Grant earlier read",
	FinishRender: "Old card ready",
	LiftAgain: "Lift gate on visibility",
	NewPost: "Publish new message",
	TransportClose: "Receive close callback",
	StartLookup: "Recheck access",
};
export function step(action, { s: from }, { s: to }) {
	if (action === "Answer") {
		const id = from.pending.find((n) => !to.pending.includes(n));
		return id !== to.latest
			? "Superseded lookup returns"
			: `Check ${id} ${to.truth === "yes" ? "allows" : "denies"} reading`;
	}
	if (from.action === "join" && from.later === "read") {
		if (action === "FirstGrant")
			return "Earlier join handles shared grant first";
		if (action === "LaterGrant" && from.first === "done")
			return "New join handles same grant";
	}
	if (action === "FirstFrame")
		return to.action === "leave" ? "Request leave" : "Request subscription";
	if (action === "LaterFrame")
		return !to.open
			? "Disconnect"
			: to.action === "join"
				? "Request leave"
				: "Request subscription";
	if (action === "FirstLogin")
		return to.first === "closing" ? "Login refused" : "First login returns";
	if (!labels[action]) throw new Error(`Unknown step: ${action}`);
	return labels[action];
}

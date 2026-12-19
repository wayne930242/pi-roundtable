const rules = {
	Capacity: ["NoPoolStall", "LivePin"],
	Lifecycle: [
		"NoForeignTarget",
		"NoForeignAck",
		"OwnerReachable",
		"SignalDelivered",
		"NoStartAfterAck",
		"OneCall",
		"KnownCommit",
		"NoReconstruction",
		"SameDecision",
		"RecoveryResult",
		"ReportTruth",
		"NoStranded",
	],
	Identity: [
		"DecisionRights",
		"StopRights",
		"ExactStop",
		"ExactAnswer",
		"LockedRequest",
		"FreshGrant",
		"FreshIdentity",
		"OriginalExpiry",
		"UndispatchedOnly",
	],
};
const fixes = {
	Capacity: ["reuse", "lane", "self"],
	Lifecycle: ["owner", "bind"],
};
const defaults = {
	Capacity: { Slots: 2 },
	Lifecycle: {
		Window: "any",
		Failures: false,
		Restart: false,
		Loss: false,
		Repeat: false,
	},
	Identity: {},
};
export const cases = [];
function add(
	module,
	name,
	settings,
	broken = [],
	goals = [],
	mutation = false,
) {
	const design = fixes[module] ? { Design: "today", Fixes: [] } : {};
	const constants = {
		...defaults[module],
		...design,
		...(module === "Capacity" ? {} : { Fault: "none" }),
		...settings,
	};
	cases.push({
		module,
		name,
		constants,
		broken,
		goals,
		mutation,
		rules: rules[module],
	});
}
const proposal = (module, without) => ({
	Design: "proposal",
	Fixes: fixes[module].filter((fix) => fix !== without),
});
const capacity = (...args) => add("Capacity", ...args);
const lifecycle = (...args) => add("Lifecycle", ...args);
const identity = (...args) => add("Identity", ...args);
const planned = proposal("Lifecycle");
const admission = proposal("Capacity");
const race = { Repeat: true };
const restart = { ...race, Failures: true, Restart: true };
const stall = ["NoPoolStall"];
const peer = ["NoForeignTarget", "NoForeignAck"];
const miss = [...peer, "SignalDelivered"];

lifecycle("small", planned);
for (const Shape of ["direct", "sibling", "readers"]) {
	capacity(`today-${Shape}`, { Shape }, stall);
	capacity(`room-${Shape}`, { Shape, Slots: Shape === "sibling" ? 4 : 3 });
	capacity(`proposal-${Shape}`, { Shape, ...admission });
}
capacity(
	"without-reuse",
	{ Shape: "direct", ...proposal("Capacity", "reuse") },
	stall,
);
capacity(
	"without-lane",
	{ Shape: "readers", ...proposal("Capacity", "lane") },
	stall,
);
capacity(
	"without-self",
	{ Shape: "sibling", ...proposal("Capacity", "self") },
	["LivePin"],
);
capacity(
	"witness-capacity",
	{ Shape: "sibling", ...admission },
	[],
	["NoDelayedQuery", "NoBusyRead", "NoDrain"],
);
for (const Window of ["queued", "fence", "running"]) {
	const violations =
		Window === "queued"
			? peer
			: Window === "running"
				? miss
				: [...miss, "NoStartAfterAck"];
	lifecycle(`today-${Window}`, { Window, ...race }, violations);
	lifecycle(`proposal-${Window}`, { Window, ...race, ...planned });
}
lifecycle(
	"without-owner",
	{ Window: "fence", ...race, ...proposal("Lifecycle", "owner") },
	[...miss, "NoStartAfterAck"],
);
lifecycle("without-bind", { ...race, ...proposal("Lifecycle", "bind") }, [
	"OwnerReachable",
]);
for (const [name, settings] of Object.entries({
	owner: race,
	restart,
	loss: { ...restart, Loss: true },
})) {
	lifecycle(`today-${name}`, settings);
	lifecycle(`proposal-${name}`, { ...settings, ...planned });
}
lifecycle(
	"witness-stop",
	planned,
	[],
	["NoLateSuccess", "NoPersistingEffect", "NoFencedStop", "NoEarlyStop"],
);
lifecycle(
	"witness-commit",
	{ ...restart, ...planned },
	[],
	["NoOrphan", "NoQueueLoss", "NoUncertain", "NoRollback", "NoLostAnswer"],
);
lifecycle("witness-loss", { ...planned, Loss: true }, [], ["NoLiveLoss"]);
lifecycle(
	"witness-peer",
	{ ...planned, Window: "running" },
	[],
	["NoForeignSuccess"],
);
identity("identity", {});
identity(
	"witness-identity",
	{},
	[],
	[
		"NoStopOnly",
		"NoDecisionOnly",
		"NoRefreshed",
		"NoStalePress",
		"NoRevocation",
	],
);

for (const [Fault, broken, settings] of [
	["drop", ["SignalDelivered", "NoStartAfterAck"]],
	["ignore", ["NoStartAfterAck"]],
	["twice", ["OneCall"], race],
	["trust", ["KnownCommit"], { Failures: true }],
	["replay", ["NoReconstruction"], restart],
	["reviveStale", ["NoReconstruction", "RecoveryResult"], restart],
	["reviveUnknown", ["NoReconstruction", "RecoveryResult"], restart],
	["omit", ["SameDecision"], restart],
	["omitDecision", ["SameDecision"]],
	["uncertainFail", ["RecoveryResult"], restart],
	["clobber", ["RecoveryResult"], { Restart: true }],
	["overwrite", ["SameDecision"], race],
	["erase", ["SameDecision"], { Restart: true }],
	["forgetDispatch", ["RecoveryResult"], { Restart: true }],
	["promise", ["ReportTruth"]],
	["strand", ["NoStranded"], { Restart: true }],
])
	lifecycle(
		`negative-${Fault}`,
		{ ...planned, ...settings, Fault },
		broken,
		[],
		true,
	);
for (const [Fault, broken] of Object.entries({
	conflate: "DecisionRights",
	imply: "StopRights",
	frozen: "StopRights",
	revive: "UndispatchedOnly",
	retarget: "ExactStop",
	lateAnswer: ["ExactAnswer", "FreshIdentity"],
	reuseTarget: "FreshIdentity",
	reuseGen: "FreshIdentity",
	reuseRef: "FreshIdentity",
	reuseRequest: "FreshIdentity",
	reuseInvocation: "FreshIdentity",
	wrongReceipt: "ExactStop",
	snapshot: "LockedRequest",
	carry: "FreshGrant",
	extend: "OriginalExpiry",
}))
	identity(`negative-${Fault}`, { Fault }, [broken].flat(), [], true);

function tla(value) {
	if (Array.isArray(value)) return `{${value.map(tla).join(", ")}}`;
	return typeof value === "boolean"
		? String(value).toUpperCase()
		: JSON.stringify(value);
}
export function config(test, check) {
	return [
		"INIT Init",
		"NEXT Next",
		"CHECK_DEADLOCK FALSE",
		"CONSTANTS",
		...Object.entries(test.constants).map(
			([key, value]) => `    ${key} = ${tla(value)}`,
		),
		...(check
			? [...test.rules, ...test.goals].map((r) => `INVARIANT ${r}`)
			: []),
		"",
	].join("\n");
}

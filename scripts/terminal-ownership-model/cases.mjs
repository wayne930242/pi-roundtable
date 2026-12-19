const modules = {
	Waiting: {
		fix: "retire",
		defaults: {
			Reason: "stop",
			Window: "blocked",
			Overlap: false,
			Reject: false,
		},
		rules: [
			"Independent",
			"SignalFirst",
			"PinUntilAbort",
			"NoEarlyReceipt",
			"TerminalReceipt",
			"NoLateEffect",
			"KeepRunning",
			"NoRejectedPin",
			"NoSpeculation",
		],
	},
	Handoff: {
		fix: "transfer",
		defaults: { Sibling: false, Interrupt: "none", Failures: false },
		rules: [
			"Exclusive",
			"OneClose",
			"NoClosedOffer",
			"NoClosedEffect",
			"PublishedOnce",
			"NoFailedGrant",
			"LiveSibling",
			"AllReleased",
		],
	},
	Decline: {
		fix: "callback",
		defaults: { SelfAbort: true, Observer: "none", Failures: false },
		rules: [
			"ConfirmedCallback",
			"WriterOnly",
			"AtMostOne",
			"SingleRelease",
			"SameReceipt",
		],
	},
};
export const cases = [];
function family(module) {
	const { fix, defaults, rules } = modules[module];
	return (name, settings = {}, broken = [], goals = [], fault = "none") => {
		const today = name.startsWith("today-");
		const constants = {
			Design: today ? "today" : "proposal",
			Fixes: today || name === `without-${fix}` ? [] : [fix],
			Fault: fault,
			...defaults,
			...settings,
		};
		cases.push({
			module,
			name,
			constants,
			rules,
			broken,
			goals,
			mutation: fault !== "none",
		});
	};
}
const waiting = family("Waiting"),
	handoff = family("Handoff"),
	decline = family("Decline");
const queued = { Overlap: true, Reject: true };
const running = { ...queued, Window: "running" };
const batch = { Interrupt: "discard", Failures: true, Sibling: true };
const pending = { Interrupt: "pending", Sibling: true };
const observe = { Observer: "read", Failures: true };
const trapped = ["Independent", "TerminalReceipt"];
const overlap = ["Exclusive", "OneClose"];
const closed = [...overlap, "NoClosedOffer", "NoClosedEffect"];
const missed = ["ConfirmedCallback"];
waiting("small-queue");
handoff("small-handoff");
decline("small-decline");
for (const design of ["today", "proposal"]) {
	const baseline = design === "today";
	waiting(`${design}-stop`, queued, baseline ? trapped : []);
	for (const Reason of ["withdraw", "expiry", "reset"])
		waiting(`${design}-${Reason}`, { Reason }, baseline ? ["Independent"] : []);
	waiting(`${design}-running`, running);
	for (const Interrupt of ["discard", "reset", "dispose"])
		handoff(
			`${design}-publish-${Interrupt}`,
			{ Interrupt },
			baseline ? (Interrupt === "discard" ? closed : overlap) : [],
		);
	handoff(`${design}-siblings`, batch, baseline ? closed : []);
	handoff(`${design}-pending`, pending, baseline ? ["OneClose"] : []);
	for (const Observer of ["read", "retry"])
		decline(
			`${design}-decline-${Observer}`,
			{ ...observe, Observer },
			baseline ? missed : [],
		);
	decline(`${design}-passive`, { ...observe, SelfAbort: false });
}
waiting("without-retire", queued, trapped);
handoff("without-transfer", batch, closed);
decline("without-callback", observe, missed);
handoff("witness-pending", pending, [], ["NoPendingSibling"]);
waiting(
	"witness-queue",
	queued,
	[],
	["NoOverlap", "NoEarlyStop", "NoLateCallback"],
);
waiting("witness-running", running, [], ["NoSettlement", "NoRejectedStop"]);
handoff(
	"witness-publish",
	batch,
	[],
	["NoSibling", "NoRejectedBatch", "NoOverlapDiscard"],
);
decline(
	"witness-decline",
	observe,
	[],
	["NoObserverFirst", "NoConfirmedRepeat", "NoSilentStop", "NoRollback"],
);
for (const [add, scenarios] of [
	[
		waiting,
		[
			["leak", ["NoRejectedPin"], queued],
			["speculate", ["NoSpeculation"], queued],
			["trustRow", ["NoEarlyReceipt"], queued],
			["early", ["KeepRunning"], running],
			["unpin", ["PinUntilAbort", "NoEarlyReceipt"], queued],
			["forget", ["TerminalReceipt"], queued],
			["skip", ["SignalFirst"]],
			["revive", ["NoLateEffect"]],
		],
	],
	[
		handoff,
		[
			["leakStage", ["AllReleased"], batch],
			["publishRejected", ["NoFailedGrant"], batch],
			["loseWatch", ["LiveSibling", "AllReleased"]],
			["skipClose", ["AllReleased"]],
			[
				"resurrect",
				["PublishedOnce", "LiveSibling", "OneClose", "NoClosedOffer"],
				batch,
			],
		],
	],
	[
		decline,
		[
			["rollbackNotify", ["WriterOnly"], observe],
			["stopNotify", ["WriterOnly"], observe],
			["readNotify", ["WriterOnly", "AtMostOne"], observe],
			["repeatNotify", ["AtMostOne"], observe],
			["double", ["SingleRelease"], observe],
			["dropReceipt", ["SameReceipt"], observe],
			["replace", ["SameReceipt"], observe],
		],
	],
])
	for (const [fault, broken, settings] of scenarios)
		add(`negative-${fault}`, settings, broken, [], fault);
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
			? [...test.rules, ...test.goals].map((rule) => `INVARIANT ${rule}`)
			: []),
		"",
	].join("\n");
}

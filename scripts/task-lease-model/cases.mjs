// Every case checks the same safety rules. Additional witnesses are negated
// reachability goals: an absent counterexample also fails the gate.
export const rules = [
	"DispatchCurrent",
	"LiveRevision",
	"KeepApproval",
	"HeldDisposition",
	"NoFalseVeto",
	"StopBound",
	"HelperBound",
	"HonestStop",
	"AckNotExit",
	"CancelPending",
	"NoCancelledRun",
	"StoppedNoReply",
	"KeepInput",
	"ReplyAndFilesCurrent",
	"SettlementFenced",
	"ProtectReplacement",
	"ProgressFenced",
	"NoReplay",
	"PreserveSettled",
	"NoUnsafeRecovery",
	"NoStrandedCard",
	"EditInPlace",
];

const defaults = {
	Input: "run",
	Availability: false,
	Rival: false,
	Restart: false,
	Stop: false,
	Edits: false,
	Outcomes: false,
	Before: false,
	Design: "today",
	Fault: "none",
};

const archive = { Availability: true };
const takeover = { Rival: true };
const restart = { Restart: true, Stop: true };
const controls = { Stop: true, Edits: true, Outcomes: true };
const all = { ...archive, ...takeover, ...restart, ...controls };
const decided = { Design: "decided" };
const full = { ...all, ...decided, Before: true };
const stopRace = { ...archive, Stop: true };
const confirmed = { Input: "confirmed" };
const stale = "DispatchCurrent";
const stuck = "NoStrandedCard";
const unsafe = "NoUnsafeRecovery";
const unbound = ["StopBound", "HelperBound"];
const oldStop = [...unbound, "CancelPending"];

function family(name, settings, ...broken) {
	return { name, settings, broken, snapshot: true };
}

function mutation(Fault, settings, ...broken) {
	return { name: Fault, settings: { ...decided, ...settings, Fault }, broken };
}

function witness(name, settings, witnesses, ...violations) {
	return { name, settings, broken: [...violations, ...witnesses], witnesses };
}

function trace(...args) {
	return { ...witness(...args), snapshot: true };
}

export const cases = [
	family("small", {}),
	family("archive", archive, stale),
	family("takeover", takeover, stale),
	trace("restart", { Restart: true }, ["StrandedAfterMiss"], stuck),
	family("controls", { ...controls, ...decided }),
	family("current", all, stale, stuck, ...oldStop),
	trace(
		"current-stop-witnesses",
		stopRace,
		["EarlyStop", "DelayedStop", "HelperRace", "MissThenRun"],
		stale,
		...oldStop,
	),
	family("proposed", { ...all, Design: "proposal" }, ...oldStop),
	family("decided", full),
	family("without-veto", { ...full, Fault: "veto" }, stale),
	family("without-recovery", { ...full, Fault: "recover" }, stuck),
	family("without-bind", { ...full, Fault: "bind" }, ...unbound),
	family("without-cancel", { ...full, Fault: "cancel" }, "CancelPending"),
	family("without-prepublish", { ...full, Fault: "prepublish" }, stale),
	...[
		["handoff", []],
		["confirmed", ["HeldDisposition"]],
	].flatMap(([Input, extra]) => [
		family(`archive-${Input}`, { ...archive, Input }, stale, ...extra),
		family(`decided-${Input}`, { ...full, Input }),
		{
			...mutation("veto", { ...takeover, Input }, stale, ...extra),
			name: `veto-${Input}`,
		},
	]),
	witness("stop-controls", { ...controls, ...archive, ...decided }, [
		"CancelSaved",
		"CancelPublished",
		"BlindMiss",
		"TooLate",
		"BeforeRegistration",
		"FreshUnhurt",
		"HandlerMiss",
		"ValidStop",
		"RenameThenRun",
	]),
	witness(
		"dispatch-controls",
		{ ...archive, ...takeover, Outcomes: true, ...decided },
		[
			"StaleAbortRejected",
			"StaleFailureRejected",
			"LateReplyRejected",
			"LateProgressRejected",
			"FreshProgressProtected",
			"VetoRestored",
			"FreshAfterRestore",
		],
	),
	trace("approval-controls", { ...confirmed, ...stopRace, ...decided }, [
		"ApprovalVetoed",
		"ApprovalCancelled",
		"ApproveOnce",
		"ApproveAgain",
		"NoImplicitApproval",
		"RefusalDismissed",
	]),
	trace("restart-stop-controls", { ...restart, ...decided }, ["RestartMiss"]),
	witness(
		"restart-controls",
		{ ...restart, ...takeover, Outcomes: true, ...decided },
		[
			"FreshAfterLoss",
			"CrashBeforePublish",
			"CrashInRuntime",
			"CrashBeforeCommit",
			"RestartAfterCommit",
			"KeepBlocked",
			"KeepWaiting",
			"StatusChanged",
			"LiveElsewhere",
			"UnknownExit",
			"RecoverWithoutStop",
			"RecoverAfterMiss",
			"ReplacementWins",
			"RecoveryWins",
			"AlreadyRecovered",
		],
	),
	mutation("earlyCheck", stopRace, ...unbound),
	mutation("restartChannel", restart, ...unbound),
	mutation("channelHelper", { Stop: true }, "HelperBound"),
	mutation(
		"runCancelled",
		{ Stop: true, ...confirmed },
		"NoCancelledRun",
		"HeldDisposition",
	),
	mutation("forgetInput", { Stop: true }, "KeepInput"),
	mutation("dropHeld", { ...archive, ...confirmed }, "HeldDisposition"),
	mutation("ignoreDecline", { ...archive, ...confirmed }, "HeldDisposition"),
	mutation("reuseApproval", { ...stopRace, ...confirmed }, "HeldDisposition"),
	mutation("skipRevision", { Edits: true }, "LiveRevision"),
	mutation("grantHandoff", { Input: "handoff" }, "KeepApproval"),
	mutation("rejectLabel", { Edits: true }, "NoFalseVeto"),
	mutation("cancelOnMiss", { Stop: true }, "NoFalseVeto"),
	mutation(
		"falseAck",
		{ Stop: true },
		"StopBound",
		"HonestStop",
		"StoppedNoReply",
	),
	mutation("ignoreStop", { Stop: true }, "StoppedNoReply"),
	mutation("trustAck", { Stop: true }, "AckNotExit"),
	mutation("pinDisplay", controls, "HelperBound", "HonestStop"),
	mutation(
		"skipSettlementFence",
		takeover,
		"ReplyAndFilesCurrent",
		"SettlementFenced",
		"ProtectReplacement",
	),
	mutation("finishWithoutLease", archive, "SettlementFenced"),
	mutation("lateProgress", { ...takeover, Outcomes: true }, "ProgressFenced"),
	mutation("replay", restart, "NoReplay"),
	mutation("duplicate", confirmed, "NoReplay"),
	mutation(
		"sweep",
		{ Restart: true, Outcomes: true },
		"PreserveSettled",
		unsafe,
	),
	mutation("trustAbsence", restart, unsafe),
	mutation("wrongRunner", { Restart: true }, unsafe),
	mutation("skipCompare", { Restart: true, ...takeover }, unsafe),
	mutation("repost", { Restart: true }, "EditInPlace"),
];

export function invariants(test) {
	return [...rules, ...(test.witnesses ?? [])];
}

export function config(test) {
	const constants = Object.entries({ ...defaults, ...test.settings }).map(
		([name, val]) =>
			`    ${name} = ${typeof val === "boolean" ? (val ? "TRUE" : "FALSE") : JSON.stringify(val)}`,
	);
	return [
		"INIT Init",
		"NEXT Next",
		"CHECK_DEADLOCK FALSE",
		"CONSTANTS",
		...constants,
		...invariants(test).map((name) => `INVARIANT ${name}`),
		"",
	].join("\n");
}

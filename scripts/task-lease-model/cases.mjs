// Every case checks the same safety rules. A witness is an additional,
// deliberately negated goal: an absent counterexample fails the gate too.
export const rules = [
	"DispatchCurrent",
	"LiveRevision",
	"KeepApproval",
	"NoFalseVeto",
	"HonestStop",
	"StopBound",
	"CancelPending",
	"StoppedNoReply",
	"ReplyAndFilesCurrent",
	"SettlementFenced",
	"ProtectReplacement",
	"NoReplay",
	"PreserveSettled",
	"NoUnsafeRecovery",
	"NoStrandedCard",
];

const stopWitnesses = ["EarlyStop", "DelayedStop"];
const witnesses = [
	...stopWitnesses,
	"StaleAbortRejected",
	"MissThenRun",
	"RenameThenRun",
	"LateReplyRejected",
	"VetoRestored",
	"FreshAfterRestore",
	"FreshAfterLoss",
	"CrashBeforePublish",
	"CrashInRuntime",
	"CrashBeforeCommit",
	"RestartAfterCommit",
	"KeepBlocked",
	"KeepWaiting",
	"LiveElsewhere",
];

const defaults = {
	Input: "run",
	Availability: false,
	Rival: false,
	Restart: false,
	Stop: false,
	Edits: false,
	Outcomes: false,
	ExactVeto: false,
	Recover: false,
	Fault: "none",
};

const archive = { Availability: true };
const takeover = { Rival: true };
const restart = { Restart: true, Stop: true };
const controls = { Stop: true, Edits: true, Outcomes: true };
const all = { ...archive, ...takeover, ...restart, ...controls };
const proposal = { ExactVeto: true, Recover: true };
const proposed = { ...all, ...proposal };
const stale = "DispatchCurrent";
const stuck = "NoStrandedCard";

function family(name, settings, ...broken) {
	return { name, settings, broken, snapshot: true };
}

function mutation(Fault, settings, ...broken) {
	return { name: Fault, settings: { ...proposal, ...settings, Fault }, broken };
}

export const cases = [
	family("decided", proposed),
	family("small", {}),
	family("archive", archive, stale),
	family("takeover", takeover, stale),
	family("restart", restart, stuck),
	family("controls", controls),
	family("current", all, stale, stuck, "StopBound", "CancelPending"),
	family("proposed", proposed),
	family("without-veto", { ...proposed, ExactVeto: false }, stale),
	family("without-recovery", { ...proposed, Recover: false }, stuck),
	...["handoff", "confirmed"].flatMap((Input) => [
		family(`archive-${Input}`, { ...archive, Input }, stale),
		family(`proposed-${Input}`, { ...proposed, Input }),
	]),
	{
		name: "current-stop-witnesses",
		settings: { ...archive, Stop: true },
		broken: [stale, ...stopWitnesses],
		witnesses: stopWitnesses,
		snapshot: true,
	},
	{ name: "witnesses", settings: proposed, broken: witnesses, witnesses },
	mutation("skipRevision", { Edits: true }, "LiveRevision"),
	mutation("grantHandoff", { Input: "handoff" }, "KeepApproval"),
	mutation("rejectLabel", { Edits: true }, "NoFalseVeto"),
	mutation("cancelOnMiss", { Stop: true }, "NoFalseVeto"),
	mutation("falseAck", { Stop: true }, "HonestStop", "StoppedNoReply"),
	mutation("ignoreStop", { Stop: true }, "StoppedNoReply"),
	mutation(
		"skipSettlementFence",
		takeover,
		"ReplyAndFilesCurrent",
		"SettlementFenced",
		"ProtectReplacement",
	),
	mutation("finishWithoutLease", archive, "SettlementFenced"),
	mutation("replay", archive, "NoReplay"),
	mutation("sweep", { ...restart, Outcomes: true }, "PreserveSettled"),
	mutation("trustAbsence", restart, "NoUnsafeRecovery"),
	mutation("skipCompare", { ...restart, ...takeover }, "NoUnsafeRecovery"),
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

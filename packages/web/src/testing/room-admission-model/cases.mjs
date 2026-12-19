import { rules } from "../room-delivery-model/cases.mjs";

export const invariants = [...rules, "Membership", "DirectNotice"];
const fixes = ["tickets", "hold"];
const loss = ["HostDrained", "DeskDrained"];
const gap = [...loss, "HostOrder", "DeskOrder"];
const cancelled = [...loss, "Membership"];
const stale = ["NoRevival", "Membership", "DeskOrder", "HostOrder"];
export const cases = [];
function add(name, family, settings = {}, broken = [], witnesses = []) {
	cases.push({
		name,
		family,
		settings,
		broken,
		witnesses,
		snapshot: !settings.fault && !witnesses.length,
	});
}
add("small", "small");
for (const design of ["intake", "proposal"]) {
	for (const [family, broken] of [
		["pending", loss],
		["after", []],
		["gated", []],
		["pair", loss],
		["before", loss],
		["restore", []],
		["between", gap],
		["mixed", gap],
		["independent", loss],
		["depart", []],
		["disconnect", []],
		["renew", []],
		["overtake", []],
		["old-work", loss],
	])
		add(
			`${design}-${family}`,
			family,
			{ design },
			design === "intake" ? broken : [],
		);
}
for (const design of ["dispatch", "intake"]) {
	for (const [family, broken] of [
		["join-leave", stale],
		["join-close", ["NoRevival", "Membership"]],
		["join-rejoin", ["NoRevival", "DeskOrder", "DeskDrained"]],
		["joined", ["Membership", "HostDrained"]],
		["render", ["Membership", "NoRevival", "HostDrained", "HostOrder"]],
		["read-member", cancelled],
		["read-empty", cancelled],
	])
		add(
			`${design}-${family}`,
			family,
			{ design },
			design === "dispatch" ? broken : [],
		);
}
for (const family of [
	"race",
	"late-gate",
	"login-stop",
	"join-leave",
	"join-rejoin",
	"join-close",
	"render",
	"read-member",
]) {
	const pause = family.startsWith("join-")
		? "read"
		: family === "late-gate"
			? "gate"
			: "login";
	add(`proposal-${family}`, family, { pause });
}
add("proposal-gate-race", "race", { pause: "gate" });
add("without-tickets", "read-member", { without: "tickets" }, cancelled);
add("without-hold", "pending", { without: "hold" }, loss);
const mutants = [
	["DelayVeto", "pending", ["VetoNow"]],
	[
		"AcceptOld",
		"restore",
		["VetoNow", "LatestWins", "DirectNotice", "GrantedAtSend", ...loss],
	],
	["BypassFinal", "pending", ["GrantedAtSend"], "intake"],
	["ReuseRender", "render", ["NoRevival", "HostOrder", "HostDrained"]],
	["RepeatHost", "pair", ["HostOrder", "HostDrained"]],
	["SwapDesk", "pair", ["DeskOrder", "DeskDrained"]],
	["LoseWaiting", "between", gap],
	["LoseNotice", "pending", ["DirectNotice"]],
	["SharedQueue", "independent", ["HostDrained"]],
	["EraseNewer", "join-rejoin", cancelled],
];
for (const [fault, family, broken, design] of mutants)
	add(
		fault,
		family,
		{ fault, design, pause: fault === "EraseNewer" ? "read" : "login" },
		broken,
	);
for (const [family, ...witnesses] of [
	["pending", "NoLiftPending", "NoDenied"],
	["gated", "NoGatedDenial"],
	["between", "NoOlderFirst", "NoNewerFirst"],
	["independent", "NoOtherFirst"],
	["renew", "NoRenewal"],
	["race", "NoLateLeave"],
	["join-close", "NoClosedGrant"],
	["join-rejoin", "NoEarlierWaiter"],
	["old-work", "NoCleanRelease"],
	["overtake", "NoOvertake"],
])
	add(
		`witness-${family}`,
		family,
		family.startsWith("join-") ? { pause: "read" } : {},
		witnesses,
		witnesses,
	);

export function config(test, check) {
	const {
		design = "proposal",
		pause = "login",
		without,
		fault,
	} = test.settings;
	const use = design === "proposal" ? fixes.filter((f) => f !== without) : [];
	return [
		"INIT Init",
		check ? "NEXT Next" : "NEXT AuditNext",
		check ? "CHECK_DEADLOCK FALSE" : "CHECK_DEADLOCK TRUE",
		"CONSTANTS",
		`  Design = "${design}"`,
		`  Family = "${test.family}"`,
		`  Pause = "${pause}"`,
		`  Fixes = {${use.map((f) => `"${f}"`).join(", ")}}`,
		...mutants.map(([key]) => `  ${key} = ${key === fault ? "TRUE" : "FALSE"}`),
		...(check
			? [
					"INVARIANTS",
					...[...invariants, ...test.witnesses].map((x) => `  ${x}`),
				]
			: []),
		"",
	].join("\n");
}

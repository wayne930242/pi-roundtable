export const rules = [
	"VetoNow",
	"LatestWins",
	"GrantedAtSend",
	"NoRevival",
	"HostOrder",
	"DeskOrder",
	"HostDrained",
	"DeskDrained",
];
const fixes = ["isolate", "fifo", "lifetime"];
const faults = [
	"DelayVeto",
	"AcceptOld",
	"BypassFinal",
	"LoseWaiting",
	"RepeatCard",
	"SwapDesk",
];
export const cases = [];

function family(name, settings, ...broken) {
	cases.push({ name, settings, broken, snapshot: true });
}
const single = { Family: "single", Order: "ba" };
const replacement = { Family: "replace" };
const rejoin = { Family: "rejoin" };
family("small", { Family: "small" });
for (const Design of ["today", "proposed"]) {
	const stalls = Design === "today" ? ["HostDrained"] : [];
	for (const Family of ["single", "dual"]) {
		for (const Order of ["ba", "ab"]) {
			for (const Allow of [true, false]) {
				family(
					`${Design}-${Family}-${Order}-${Allow ? "yes" : "no"}`,
					{ Design, Family, Order, Allow },
					...stalls,
				);
			}
		}
	}
	for (const Family of ["boundary", "replace", "drop", "rejoin"]) {
		const revived = Design === "today" && Family === "rejoin";
		family(
			`${Design}-${Family}`,
			{ Design, Family },
			...(revived ? ["NoRevival"] : []),
		);
	}
}
// Stress the proposal with answers, invalidation and a replacement before,
// inside or after the two host publications, not just at drain boundaries.
for (const Order of ["ab", "ba"])
	family(`proposed-mixed-${Order}`, { Family: "mixed", Order });
for (const [missing, settings, broken] of [
	["isolate", single, ["HostDrained"]],
	["fifo", single, ["HostOrder", "HostDrained"]],
	["lifetime", rejoin, ["NoRevival"]],
]) {
	family(
		`without-${missing}`,
		{ ...settings, Fixes: fixes.filter((f) => f !== missing) },
		...broken,
	);
}
for (const [fault, settings, ...broken] of [
	["DelayVeto", single, "VetoNow"],
	["AcceptOld", replacement, "VetoNow", "LatestWins", "GrantedAtSend"],
	["BypassFinal", { Family: "boundary" }, "GrantedAtSend"],
	[
		"LoseWaiting",
		replacement,
		"HostOrder",
		"HostDrained",
		"DeskDrained",
		"DeskOrder",
	],
	["RepeatCard", single, "HostOrder", "HostDrained"],
	["SwapDesk", { Family: "small" }, "DeskOrder", "DeskDrained"],
])
	cases.push({ name: fault, settings: { ...settings, [fault]: true }, broken });

for (const [name, settings, ...witnesses] of [
	[
		"independent",
		{ Family: "dual", Order: "ba" },
		"NoIndependentDrain",
		"NoReverseDrain",
		"NoBothDone",
	],
	["denial", { ...single, Allow: false }, "NoDeniedPeer"],
	["replacement", replacement, "NoNewerFirst", "NoOlderFirst"],
	["discard", rejoin, "NoRejoinDuringRender"],
	["disconnect", { Family: "drop" }, "NoDisconnect"],
])
	cases.push({ name, settings, witnesses, broken: witnesses });

export const invariants = (test) => [...rules, ...(test.witnesses ?? [])];

export function config(test, check = true) {
	const { Design, Family, Order, Allow, Fixes } = {
		Design: "proposed",
		Order: "b",
		Allow: true,
		Fixes: fixes,
		...test.settings,
	};
	return [
		"INIT Init",
		"NEXT Next",
		"CHECK_DEADLOCK FALSE",
		"CONSTANTS",
		`  Design = "${Design}"`,
		`  Family = "${Family}"`,
		`  Order = "${Order}"`,
		`  Allow = ${Allow ? "TRUE" : "FALSE"}`,
		`  Fixes = {${(Design === "today" ? [] : Fixes).map((s) => `"${s}"`).join(", ")}}`,
		...faults.map(
			(name) => `  ${name} = ${test.settings[name] ? "TRUE" : "FALSE"}`,
		),
		...(check
			? ["INVARIANTS", ...invariants(test).map((name) => `  ${name}`)]
			: []),
		"",
	].join("\n");
}

export const rules = ["DispatchCurrent", "NoStrandedCard"];

const defaults = {
	Input: "run",
	Availability: false,
	Rival: false,
	Restart: false,
	Stop: false,
	Edits: false,
	Outcomes: false,
};

export const cases = [
	{ name: "small", settings: {} },
	{ name: "archive", settings: { Availability: true } },
	{ name: "takeover", settings: { Rival: true } },
	{ name: "restart", settings: { Restart: true, Stop: true } },
];

export function config({ settings }) {
	const constants = Object.entries({ ...defaults, ...settings }).map(
		([name, val]) =>
			`    ${name} = ${typeof val === "boolean" ? (val ? "TRUE" : "FALSE") : JSON.stringify(val)}`,
	);
	return [
		"INIT Init",
		"NEXT Next",
		"CHECK_DEADLOCK FALSE",
		"CONSTANTS",
		...constants,
		`INVARIANT ${rules.join(" ")}`,
		"",
	].join("\n");
}

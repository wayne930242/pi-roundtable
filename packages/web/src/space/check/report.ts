import {
	CHECKS,
	type CheckAnswer,
	type CheckFailure,
	type CheckReport,
	REPORT,
} from "./types.ts";

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw =>
	value !== null && typeof value === "object" && !Array.isArray(value);
const textOf = (value: unknown): string | undefined =>
	typeof value === "string" && value.isWellFormed()
		? value
				.replace(/\p{Cc}+/gu, " ")
				.trim()
				.slice(0, REPORT.said)
		: undefined;
const count = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;
const ID = /^[a-z][a-z0-9_]{0,31}$/;
const idOf = (value: unknown) =>
	typeof value === "string" && ID.test(value) ? value : undefined;

/** The start of a PNG, as base64 writes it. */
const PNG = "iVBORw0KGgo";
const isPicture = (value: unknown): value is string =>
	typeof value === "string" &&
	value.length <= REPORT.picture &&
	value.startsWith(PNG) &&
	/^[A-Za-z0-9+/]+={0,2}$/.test(value);

function failureOf(raw: unknown): CheckFailure | undefined {
	if (!isObject(raw)) return undefined;
	const check = CHECKS.find((one) => one === raw.check);
	const page = idOf(raw.page);
	const said = textOf(raw.said);
	const width = count(raw.width);
	if (!check || !page || said === undefined || width === undefined)
		return undefined;
	const part = idOf(raw.part);
	const line = count(raw.line);
	return {
		check,
		page,
		...(part && { part }),
		width,
		look: raw.look === "night" ? "night" : "day",
		data: raw.data === "empty" ? "empty" : "sample",
		said,
		...(line !== undefined && { line }),
	};
}

/**
 * Reads what the runner wrote. It comes out of a container in which a model's code ran, so it is
 * data like any other: what is no report in every place is no answer, and never a pass.
 */
export function readAnswer(bytes: Uint8Array): CheckAnswer {
	let raw: unknown;
	try {
		raw = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return { broken: "the check answered with no report" };
	}
	if (isObject(raw) && Object.hasOwn(raw, "broken"))
		return { broken: textOf(raw.broken) || "the check did not say why" };
	const [loads, ms] = isObject(raw) ? [count(raw.loads), count(raw.ms)] : [];
	if (!isObject(raw) || !Array.isArray(raw.failures) || !loads || !ms)
		return { broken: "the check answered with no report" };
	const failures = raw.failures.map(failureOf);
	if (!failures.every((one) => one !== undefined))
		return { broken: "the check answered with no report" };
	const report: CheckReport = {
		failures: failures.slice(0, REPORT.failures),
		...(isPicture(raw.picture) && { picture: raw.picture }),
		loads,
		ms,
	};
	return report;
}

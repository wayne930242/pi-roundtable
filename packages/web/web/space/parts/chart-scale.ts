import { numberText } from "../../../src/space/answers.ts";
import { dayOf, daysBefore } from "../../../src/space/clock.ts";
import type {
	Kind,
	PartProps,
	QueryAnswer,
	QueryRow,
} from "../../../src/space/types.ts";

/** Where everything of a chart stands, in shares of its area; no part of it is measured on the page. */

type Form = PartProps["Chart"]["form"];

export interface Point {
	row: QueryRow;
	/** Its numbers: one, or for `pair` the first two of the kind. */
	values: number[];
	/** The middle of its place across, 0 to 1. */
	x: number;
	/** Which of its numbers lie over their limit. */
	over: boolean[];
	/** For bars with a goal: it is reached. */
	reached?: boolean;
}
export interface Scale {
	points: Point[];
	/** The height of a value from the foot, 0 to 1. */
	y(value: number): number;
	low: number;
	high: number;
}

/** The numbers of a row a form draws; none when one of them was never written. */
function numbersOf(form: Form, row: QueryRow, kind: Kind | undefined) {
	if (form !== "pair") return row.value === null ? undefined : [row.value];
	const two = (kind?.fields ?? [])
		.filter(({ type, retired }) => type === "number" && !retired)
		.slice(0, 2)
		.map(({ id }) => row.vals[id]);
	return two.length === 2 && two.every((one) => typeof one === "number")
		? (two as number[])
		: undefined;
}

export function scaleOf(
	{
		form,
		goal,
		limit = [],
	}: Pick<PartProps["Chart"], "form" | "goal" | "limit">,
	{ rows }: Pick<QueryAnswer, "rows">,
	kind: Kind | undefined,
	daily = false,
): Scale | undefined {
	const drawn = rows
		.flatMap((row) => {
			const values = numbersOf(form, row, kind);
			return values || daily ? [{ row, values: values ?? [] }] : [];
		})
		// The oldest stands first, whichever way the query tells them.
		.sort((a, b) => (a.row.at < b.row.at ? -1 : a.row.at > b.row.at ? 1 : 0));
	if (daily) {
		// The chart starts with the first value. Keep later gaps at their dates.
		const first = drawn.findIndex(({ values }) => values.length);
		if (first < 0) return undefined;
		drawn.splice(0, first);
	}
	if (!drawn.length) return undefined;
	const all = [
		...drawn.flatMap(({ values }) => values),
		...limit,
		...(goal === undefined ? [] : [goal]),
	];
	const least = Math.min(...all);
	const most = Math.max(...all);
	const room = (most - least || Math.abs(most) || 1) * 0.12;
	// A bar is read by its length, so it starts at nothing; a line by its course.
	const low = form === "bars" ? Math.min(0, least) : least - room;
	const high = form === "bars" ? Math.max(0, most) * 1.08 || 1 : most + room;
	return {
		low,
		high,
		y: (value) => (value - low) / (high - low),
		points: drawn.map(({ row, values }, index) => ({
			row,
			values,
			x: (index + 0.5) / drawn.length,
			over: values.map((value, at) => value > (limit[at] ?? Infinity)),
			...(goal !== undefined &&
				values[0] !== undefined && { reached: values[0] >= goal }),
		})),
	};
}

/** A number on the axis, as the answer tells its own. */
export const axisText = (
	value: number,
	{ as }: Pick<QueryAnswer, "as">,
	time: (hours: number, minutes: number) => string,
): string => numberText(value, { ...(as && { as }), digits: 1, time });

/** How the days of a chart are told: the host's zone, its day now, and two words of the page. */
export interface Days {
	zone: string;
	/** `YYYY-MM-DD`. */
	today: string;
	todayName: string;
	/** The name of the weekday of a `YYYY-MM-DD`. */
	weekday(day: string): string;
}

/** When a row is, as the host tells it, with today by its name. */
export const whenTold = (
	{ at, when }: Pick<QueryRow, "at" | "when">,
	{ zone, today, todayName }: Days,
): string =>
	dayOf(at, zone) === today
		? [todayName, ...when.split(" ").slice(1)].join(" ")
		: when;

const DAY_LABELS = 7;
/** What stands under a chart: every day of a week, else the first, the middle and the last. */
export function labelsOf(points: readonly Point[], days: Days): string[] {
	const label = ({ row }: Point) => whenTold(row, days).split(" ")[0] ?? "";
	if (points.length > DAY_LABELS)
		return [0, Math.floor(points.length / 2), points.length - 1]
			.flatMap((index) => points[index] ?? [])
			.map(label);
	// A weekday alone tells which day it is only within the week that ends today.
	const from = daysBefore(days.today, DAY_LABELS - 1);
	const dates = points.map(({ row }) => dayOf(row.at, days.zone));
	if (dates.some((day) => day < from || day > days.today))
		return points.map(label);
	return dates.map((day) =>
		day === days.today ? days.todayName : days.weekday(day),
	);
}

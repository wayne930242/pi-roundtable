import { numberText } from "../../../src/space/answers.ts";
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
): Scale | undefined {
	const drawn = rows
		.flatMap((row) => {
			const values = numbersOf(form, row, kind);
			return values ? [{ row, values }] : [];
		})
		// The oldest stands first, whichever way the query tells them.
		.sort((a, b) => (a.row.at < b.row.at ? -1 : a.row.at > b.row.at ? 1 : 0));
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
			...(goal !== undefined && { reached: (values[0] ?? 0) >= goal }),
		})),
	};
}

/** A number on the axis, as the answer tells its own. */
export const axisText = (
	value: number,
	{ as }: Pick<QueryAnswer, "as">,
	time: (hours: number, minutes: number) => string,
): string => numberText(value, { ...(as && { as }), digits: 1, time });

const DAY_LABELS = 7;
/** What stands under a chart: every day of a week, else the first, the middle and the last. */
export function labelsOf(points: readonly Point[]): string[] {
	const day = (point: Point | undefined) => point?.row.when.split(" ")[0] ?? "";
	if (points.length <= DAY_LABELS) return points.map(day);
	return [points[0], points[Math.floor(points.length / 2)], points.at(-1)].map(
		day,
	);
}

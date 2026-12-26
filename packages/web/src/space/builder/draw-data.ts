import { valueText } from "../answers.ts";
import { numbersOf } from "../rules/kinds.ts";
import type { PartProps, QueryRow } from "../types.ts";
import {
	box,
	button,
	type Drawn,
	field,
	type Pen,
	pills,
	small,
	titled,
	usual,
} from "./draw-kit.ts";
import { worded } from "./draw-samples.ts";
import { dot, line, path, rect } from "./svg.ts";

/** The parts of a drawing that show records, or take one. */

const H = 54;
export function chart(
	{ props }: { props: PartProps["Chart"] },
	{ def, state, say }: Pen,
	x: number,
	y: number,
	w: number,
): Drawn {
	const head = titled(props.title ?? state.data[props.query]?.name, x, y, w);
	const { ranges = [] } = props;
	const choice = ranges.length
		? pills(
				ranges.map((days) => say("{count} days").replace("{count}", `${days}`)),
				x,
				y + head.h + 2,
				w,
			)
		: { svg: "", h: 0 };
	const top = y + head.h + choice.h + 2;
	const query = def.queries[props.query];
	const answer = state.data[props.query]?.rows ?? [];
	const ordered =
		query?.daily && query.order !== "old" ? answer.toReversed() : answer;
	const first = query?.daily
		? ordered.findIndex((row) => row.value !== null)
		: 0;
	const rows = first < 0 ? [] : ordered.slice(first);
	const kind = def.kinds.find(
		({ id }) => id === def.queries[props.query]?.from,
	);
	const pair = kind
		? numbersOf({
				kind,
				fields: new Map(kind.fields.map((one) => [one.id, one])),
			}).slice(0, 2)
		: [];
	/** One line of the chart, or for `pair` two, the oldest first. */
	const series =
		props.form === "pair"
			? pair.map(({ id }) => rows.map(({ vals }) => Number(vals[id])))
			: [rows.map(({ value }) => Number(value))];
	const shown = query?.daily
		? [rows.map((row) => row.value)]
		: series.map((one, index) =>
				crossing(
					usualRange(one.filter(Number.isFinite)),
					props.limit?.[index] ?? props.goal,
				),
			);
	const marks = [
		...(props.goal === undefined ? [] : [props.goal]),
		...(props.limit ?? []),
	];
	const all = [...shown.flat(), ...marks].filter((value) => value !== null);
	if (!all.length)
		return { svg: head.svg + choice.svg, h: head.h + choice.h + H + 6 };
	const low = props.form === "bars" ? Math.min(0, ...all) : Math.min(...all);
	const span = Math.max(...all, low + 1) - low;
	const up = (value: number) => top + H - ((value - low) / span) * (H - 4) - 2;
	let svg = head.svg + choice.svg;
	for (const [index, values] of shown.entries()) {
		const each = w / Math.max(values.length, 1);
		const over = props.limit?.[index];
		if (props.form === "bars")
			svg += values
				.map((value, i) =>
					value === null
						? ""
						: rect(
								x + i * each + each * 0.14,
								up(value),
								each * 0.72,
								top + H - up(value),
								value >= (props.goal ?? 0) ? "gold" : "fill",
								1,
							),
				)
				.join("");
		else {
			let points: [number, number][] = [];
			for (const [i, value] of values.entries()) {
				if (value === null) continue;
				const px = x + (i + 0.5) * each,
					py = up(value);
				points.push([px, py]);
				const high = over !== undefined && value > over;
				if (high) svg += dot(px, py, 3, "red");
				if (values[i + 1] == null) {
					if (points.length > 1) svg += path(points, "ln");
					else if (!high) svg += dot(px, py, 2, "ink");
					points = [];
				}
			}
		}
	}
	svg += marks
		.map((mark) => line(x, up(mark), x + w, up(mark), "dash"))
		.join("");
	return { svg, h: head.h + choice.h + H + 6 };
}
/** Keep the table's samples if they already cross the line. A short selection or
 * a flat series can miss it: give one peak enough clearance to see the crossing. */
function crossing(values: number[], mark: number | undefined): number[] {
	if (mark === undefined || !values.length) return values;
	const peak = Math.max(...values);
	if (peak > mark && Math.min(...values) <= mark) return values;
	const rise = Math.max(1, Math.abs(mark) * 0.1);
	const at = values.indexOf(peak);
	return values.map((value, i) =>
		i === at ? mark + rise : Math.min(value, mark),
	);
}
/** Clamp extreme test samples without dropping their days from the drawing. */
function usualRange(values: number[]): number[] {
	if (values.length < 6) return values;
	const sorted = values.toSorted((a, b) => a - b);
	const [least, most] = [sorted[1] ?? 0, sorted.at(-2) ?? 0];
	return values.map((value) => Math.max(least, Math.min(value, most)));
}

export function table(
	{ props }: { props: PartProps["Table"] },
	{ def, state, say }: Pen,
	x: number,
	y: number,
	w: number,
): Drawn {
	const [first = ""] = props.queries;
	const head = titled(props.title, x, y, w);
	const filter =
		props.queries.length > 1
			? pills(
					props.queries.map((id) => state.data[id]?.name ?? id),
					x,
					y + head.h,
					w,
				)
			: { svg: "", h: 0 };
	const query = def.queries[first];
	const kind = query?.daily
		? undefined
		: def.kinds.find(({ id }) => id === query?.from);
	const rows = worded(
		kind,
		usual(state.data[first]?.rows ?? [], 3, kind?.fields),
	);
	const each = w / props.columns.length;
	const cell = (row: QueryRow, column: string): string => {
		if (column === "when") return row.when.split(" ")[0] ?? "";
		if (column === "text") return row.text;
		if (column === "kind") return kind?.name ?? "";
		const field = kind?.fields.find(({ id }) => id === column);
		return field ? valueText(field, row.vals[column]) : "";
	};
	const top = y + head.h + filter.h;
	const body = rows.map((row, i) => {
		const at = top + i * 19;
		return (
			props.columns
				.map((column, j) =>
					small(x + j * each, at + 14, cell(row, column), each - 4),
				)
				.join("") + line(x, at + 19, x + w, at + 19, "hair")
		);
	});
	return {
		svg:
			head.svg +
			filter.svg +
			(body.join("") ||
				small(x, top + 14, say("Nothing recorded yet"), w, "dim")),
		h: head.h + filter.h + Math.max(rows.length, 1) * 19 + 1,
	};
}

export function entry(
	{ props }: { props: PartProps["Entry"] },
	{ def, say }: Pen,
	x: number,
	y: number,
	w: number,
): Drawn {
	const kinds = props.kinds.flatMap(
		(id) => def.kinds.find((kind) => kind.id === id) ?? [],
	);
	const choice =
		kinds.length > 1
			? pills(
					kinds.map(({ name }) => name),
					x + 3,
					y + 25,
					w - 6,
				)
			: { svg: "", h: 0 };
	const fields = (kinds[0]?.fields ?? []).filter(({ retired }) => !retired);
	const top = y + 27 + choice.h;
	const rows = fields.slice(0, 4);
	const h = 27 + choice.h + rows.length * 24 + 28;
	return {
		svg:
			box(x, y, w, h) +
			small(x + 3, y + 17, props.title, w - 6, "b") +
			choice.svg +
			rows
				.map(({ name, unit, type }, i) => {
					const at = top + i * 24;
					return type === "check"
						? rect(x + 3, at + 4, 12, 12, "field", 2) +
								small(x + 21, at + 15, name, w - 24)
						: field(name, x + 3, at, w - 6, unit);
				})
				.join("") +
			button(say("Save it"), x + w - 1, top + rows.length * 24),
		h,
	};
}

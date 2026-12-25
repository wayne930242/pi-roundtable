import { LIMITS } from "../limits.ts";
import type { El, PartType } from "../types.ts";
import { chart, entry, table } from "./draw-data.ts";
import {
	across,
	box,
	button,
	type Draw,
	down,
	field,
	held,
	inside,
	type Pen,
	paragraph,
	pills,
	room,
	SIZE,
	small,
	titled,
	usual,
	wordsOf,
} from "./draw-kit.ts";
import { worded } from "./draw-samples.ts";
import { outlined } from "./outline.ts";
import { namesIn } from "./reply.ts";
import { line, path, rect, text } from "./svg.ts";
import { cut, widthOf } from "./widths.ts";

export type { Drawn, Pen } from "./draw-kit.ts";

/** The width of the drawing to that of the box it stands for, on a phone. */
const SCALE = 0.475;

/** How each part of the catalog looks on the drawing. */
export const DRAW: { readonly [T in PartType]: Draw<T> } = {
	Text({ props }, _pen, x, y, w) {
		const head = titled(props.title, x, y, w);
		const body = paragraph(wordsOf(props.text), x, y + head.h, w, 4);
		return { svg: head.svg + body.svg, h: head.h + body.h };
	},
	// The numbers themselves are bars: the Builder does not know them, and says so by drawing none.
	Numbers({ props }, { state }, x, y, w) {
		const { lead, rest } = props;
		const each = w / Math.max(rest.length, 1);
		return {
			svg:
				small(x, y + 11, state.data[lead]?.name ?? lead, w) +
				rect(x, y + 18, 82, 17, "ink", 4) +
				rest
					.map(
						(id, i) =>
							small(
								x + i * each,
								y + 53,
								state.data[id]?.name ?? id,
								each - 4,
							) + rect(x + i * each, y + 59, 24, 7, "ink", 2),
					)
					.join(""),
			h: rest.length ? 68 : 37,
		};
	},
	Chart: chart,
	Table: table,
	Entry: entry,
	List({ props }, { def, state }, x, y, w) {
		const head = titled(props.title, x, y, w);
		const kind = def.kinds.find(
			({ id }) => id === def.queries[props.query]?.from,
		);
		const rows = worded(kind, usual(state.data[props.query]?.rows ?? [], 3));
		const count = rows.length + (props.add ? 1 : 0);
		return {
			svg:
				head.svg +
				rows
					.map((row, i) => {
						const at = y + head.h + i * 20;
						return (
							rect(
								x,
								at + 3,
								12,
								12,
								row.vals[props.check] ? "gold" : "field",
								2,
							) +
							small(x + 19, at + 14, String(row.vals[props.text] ?? ""), w - 19)
						);
					})
					.join("") +
				(props.add
					? rect(x, y + head.h + rows.length * 20 + 2, w, 18, "field")
					: ""),
			h: head.h + count * 20 + 2,
		};
	},
	Button({ props }, _pen, x, y, w) {
		const body = paragraph(props.about, x + 3, y + 6, w - 6, 2);
		return {
			svg:
				box(x, y, w, body.h + 36) +
				body.svg +
				button(props.label, x + w - 1, y + body.h + 9),
			h: body.h + 36,
		};
	},
	Schedule: ({ props }, { schedule }, x, y, w) => ({
		svg:
			box(x, y, w, 30) +
			small(x + 3, y + 19, schedule(props.schedule), w - 36) +
			rect(x + w - 25, y + 9, 22, 12, "gold", 6),
		h: 30,
	}),
	// Fit the dashed box to the square sketch. Without one, show the part's actual proportions.
	Custom(el, pen, x, y, w) {
		const { title, height } = el.props;
		const shapes = pen.outline(el);
		const h = shapes.length ? w - 4 : Math.max(height * SCALE, 55);
		return {
			svg:
				box(x, y, w, h + 35) +
				small(x + 3, y + 18, title, w - 6, "b") +
				rect(x + 2, y + 27, w - 4, h, "rough", 6) +
				outlined(shapes, x + 6, y + 31, w - 12, h - 8),
			h: h + 35,
		};
	},
	Stack: (el, pen, x, y, w) =>
		held(
			el,
			(y) =>
				el.props.dir === "across"
					? across(
							el.children ?? [],
							Math.min(Math.max(pen.here(el.children ?? []).length, 1), 4),
							pen,
							x,
							y,
							w,
						)
					: down(el.children ?? [], pen, x, y, w),
			pen,
			y,
		),
	Grid: (el, pen, x, y, w) =>
		held(
			el,
			(y) => across(el.children ?? [], el.props.cols, pen, x, y, w),
			pen,
			y,
		),
	Section: (el, pen, x, y, w) =>
		held(
			el,
			(y) => {
				const head = titled(el.props.title, x, y, w);
				const body = down(el.children ?? [], pen, x, y + head.h + 4, w);
				return {
					svg: pen.own(el, head.svg) + body.svg,
					h: head.h + 4 + body.h,
				};
			},
			pen,
			y,
		),
	Tabs(el, pen, x, y, w) {
		const names = pills(el.props.names, x, y, w);
		const [first, ...later] = el.children ?? [];
		const body = down(first ? [first] : [], pen, x, y + names.h + 4, w);
		const h = names.h + 4 + body.h;
		const rest = pen.aged(later, inside(later, pen, x, y + h + 4, w));
		return {
			svg: pen.own(el, names.svg) + body.svg + rest.svg,
			h: h + 4 + rest.h,
		};
	},
	Fold(el, pen, x, y, w) {
		const { title, open } = el.props;
		const head =
			small(x, y + 14, title, w - 16) +
			path(
				open
					? [
							[x + w - 11, y + 8],
							[x + w - 7, y + 12],
							[x + w - 3, y + 8],
						]
					: [
							[x + w - 8, y + 6],
							[x + w - 4, y + 10],
							[x + w - 8, y + 14],
						],
				"lead",
			) +
			line(x, y + 21, x + w, y + 21, "hair");
		if (!open) {
			const rest = inside(el.children ?? [], pen, x + 3, y + 23, w - 3);
			return { svg: head + rest.svg, h: 23 + rest.h };
		}
		const body = down(el.children ?? [], pen, x, y + 28, w);
		return { svg: pen.own(el, head) + body.svg, h: 28 + body.h };
	},
	Dialog({ props, children = [] }, pen, x, y, w) {
		const rest = inside(children, pen, x, y + 24, w);
		const words = cut(props.label, 12);
		const wide = widthOf(words) * SIZE + 16;
		return {
			svg:
				rect(x, y, wide, 22, "field", 7) +
				text(x + wide / 2, y + 15, words, "", "middle") +
				rest.svg,
			h: 24 + rest.h,
		};
	},
	Divider: (_el, _pen, x, y, w) => ({
		svg: line(x, y + 3, x + w, y + 3, "hair"),
		h: 6,
	}),
	Progress({ props }, _pen, x, y, w) {
		const head = props.label
			? { svg: small(x, y + 11, props.label, w), h: 17 }
			: { svg: "", h: 0 };
		return {
			svg:
				head.svg +
				rect(x, y + head.h, w, 6, "fill") +
				rect(x, y + head.h, w * 0.6, 6, "gold"),
			h: head.h + 8,
		};
	},
	Badge({ props }, _pen, x, y, w) {
		const words = cut(wordsOf(props.text), Math.min(room(w) - 1, 12));
		const wide = widthOf(words) * SIZE + 10;
		return {
			svg:
				rect(x, y, wide, 18, "fill", 6) +
				text(x + wide / 2, y + 13, words, "b", "middle"),
			h: 19,
		};
	},
	Notice({ props }, _pen, x, y, w) {
		const head = titled(props.title, x + 3, y + 5, w - 6);
		const body = paragraph(
			wordsOf(props.text),
			x + 3,
			y + 5 + head.h,
			w - 6,
			3,
		);
		const h = head.h + body.h + 11;
		return { svg: box(x, y, w, h) + head.svg + body.svg, h };
	},
	TextField: ({ props }, _pen, x, y, w) => ({
		svg: field(props.label, x, y, w, props.hint),
		h: 22,
	}),
	NumberField: ({ props }, _pen, x, y, w) => ({
		svg: field(props.label, x, y, w, props.unit),
		h: 22,
	}),
	Choice({ props }, _pen, x, y, w) {
		const row = pills(props.choices, x, y + 17, w);
		return {
			svg: small(x, y + 11, props.label, w, "dim") + row.svg,
			h: 17 + row.h,
		};
	},
	Toggle: ({ props }, _pen, x, y, w) => ({
		svg:
			small(x, y + 14, props.label, w - 30) +
			rect(x + w - 22, y + 4, 22, 12, "fill", 6),
		h: 20,
	}),
};

/** What a part is called, by its title or else by its words or what it reads; none for what only arranges. */
export function titleOf(
	{ type, props, children }: El,
	{ state, schedule }: Pick<Pen, "state" | "schedule">,
): string | undefined {
	for (const key of ["title", "label", "about"])
		if (typeof props[key] === "string") return props[key];
	if (typeof props.schedule === "string") return schedule(props.schedule);
	const [first] = Array.isArray(props.queries) ? props.queries : [];
	for (const query of [props.lead, props.query, first])
		if (typeof query === "string") return state.data[query]?.name ?? query;
	if (children || type === "Divider") return undefined;
	const words = wordsOf(props.text);
	if (typeof props.text === "string" && /[\p{L}\p{N}]/u.test(words))
		return cut(words, LIMITS.name);
	const bound = [...namesIn(props)].find((id) => Object.hasOwn(state.data, id));
	return bound === undefined ? "\u2026" : state.data[bound]?.name;
}

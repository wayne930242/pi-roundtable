import type {
	El,
	Field,
	Id,
	Page,
	PartProps,
	PartType,
	QueryRow,
	SpaceDef,
	SpaceState,
} from "../types.ts";
import { rowsOf } from "./draw-seen.ts";
import type { Shape } from "./outline.ts";
import { rect, text } from "./svg.ts";
import { cut, widthOf } from "./widths.ts";

/** What the parts on a drawing have in common. */

export interface Drawn {
	svg: string;
	h: number;
}
export interface Pen {
	def: SpaceDef;
	page: Page;
	/** Sample answers: nothing here was ever recorded. */
	state: SpaceState;
	/** The title of a schedule. */
	schedule(id: string): string;
	/** A word of the page's own, in the host's language. */
	say(words: string): string;
	draw(id: Id, x: number, y: number, w: number): Drawn;
	/** What the box of a custom part will roughly hold, where the plan has it. */
	outline(el: El): readonly Shape[];
	/** The row that is drawn, inside what repeats. */
	row?: QueryRow | undefined;
	/** Those of them that no condition keeps off the page, in this row. */
	here(ids: readonly Id[]): Id[];
	/** The heading of a part that holds others: pale, unless that part itself is new. */
	own(el: El, svg: string): string;
	/** Pale, unless one of these elements or what is in them is new. */
	aged(ids: readonly Id[], drawn: Drawn): Drawn;
	/** What these elements and those in them are called, one after another; empty for none. */
	names(ids: readonly Id[]): string;
}
export type Draw<T extends PartType> = (
	el: El & { props: PartProps[T] },
	pen: Pen,
	x: number,
	y: number,
	w: number,
) => Drawn;

export const SIZE = 12;
/** How many characters of the small text have room in `w`. */
export const room = (w: number) => w / SIZE;
export const small = (
	x: number,
	y: number,
	words: string,
	w: number,
	look = "",
) => text(x, y, cut(words, room(w)), look);

/** The rows that a drawing shows: usual ones, and not the odd cases that a check needs. */
export const usual = (
	rows: readonly QueryRow[],
	count: number,
	fields: readonly Field[] = [],
): QueryRow[] =>
	rows
		.filter(
			({ vals }) =>
				Object.values(vals).every(
					(value) => typeof value !== "string" || widthOf(value) < 20,
				) &&
				!fields.some(
					({ id, min, max }) =>
						vals[id] !== undefined && (vals[id] === min || vals[id] === max),
				),
		)
		.slice(0, count);

/** Words that may be bound. What a sentence would quote is left open: a sample would pass for a finding. */
export function wordsOf(value: unknown): string {
	if (typeof value === "string") return value;
	if (value === null || typeof value !== "object") return "";
	const { $template } = value as { $template?: string };
	return $template === undefined ? "…" : $template.replace(/\$\{[^}]*\}/g, "…");
}

/** Text over as many lines as it needs, at most `most`. */
function lines(words: string, w: number, most: number): string[] {
	const out: string[] = [];
	let rest = words.trim();
	while (rest && out.length < most) {
		if (out.length === most - 1 || widthOf(rest) <= room(w)) {
			out.push(cut(rest, room(w)));
			break;
		}
		let end = 0;
		let used = 0;
		for (const letter of rest) {
			used += widthOf(letter);
			if (used > room(w)) break;
			end += letter.length;
		}
		// English breaks between words, Chinese anywhere.
		const space = rest.lastIndexOf(" ", end);
		if (/\w/.test(rest[end] ?? "") && space > end / 2) end = space;
		out.push(rest.slice(0, Math.max(end, 1)).trim());
		rest = rest.slice(Math.max(end, 1)).trim();
	}
	return out;
}
export const paragraph = (
	words: string,
	x: number,
	y: number,
	w: number,
	most: number,
	look = "",
): Drawn => {
	const all = lines(words, w, most);
	return {
		svg: all.map((one, i) => text(x, y + 11 + i * 16, one, look)).join(""),
		h: all.length * 16,
	};
};
export const titled = (
	title: string | undefined,
	x: number,
	y: number,
	w: number,
): Drawn =>
	title ? { svg: small(x, y + 11, title, w, "b"), h: 18 } : { svg: "", h: 0 };

/** Parts below each other. */
export function down(
	ids: readonly Id[],
	pen: Pen,
	x: number,
	y: number,
	w: number,
): Drawn {
	let svg = "";
	let h = 0;
	for (const id of pen.here(ids)) {
		const one = pen.draw(id, x, y + h, w);
		svg += one.svg;
		h += one.h + 8;
	}
	return { svg, h: Math.max(h - 8, 0) };
}
/** Parts beside each other, in rows of `cols`. */
export function across(
	ids: readonly Id[],
	cols: number,
	pen: Pen,
	x: number,
	y: number,
	w: number,
): Drawn {
	const each = (w - (cols - 1) * 8) / cols;
	const here = pen.here(ids);
	let svg = "";
	let h = 0;
	for (let from = 0; from < here.length; from += cols) {
		const row = here
			.slice(from, from + cols)
			.map((id, i) => pen.draw(id, x + i * (each + 8), y + h, each));
		svg += row.map((one) => one.svg).join("");
		h += Math.max(...row.map((one) => one.h)) + 8;
	}
	return { svg, h: Math.max(h - 8, 0) };
}
/** Children once, or for a few rows of what they repeat over. */
export function held(
	el: El,
	body: (y: number) => Drawn,
	pen: Pen,
	y: number,
): Drawn {
	const { row } = pen;
	let svg = "";
	let h = 0;
	for (const each of rowsOf(el, pen.state, row)) {
		pen.row = each;
		const one = body(y + h);
		svg += one.svg;
		h += one.h + 8;
	}
	pen.row = row;
	return { svg, h: h - 8 };
}
/** What stands behind a press, by name: he says yes to that too. */
export function inside(
	ids: readonly Id[],
	pen: Pen,
	x: number,
	y: number,
	w: number,
): Drawn {
	const { say } = pen;
	const names = pen.names(ids);
	return names
		? paragraph(
				say("Also inside: {parts}").replace("{parts}", () => names),
				x,
				y,
				w,
				MOST_NAMES,
				"dim",
			)
		: { svg: "", h: 0 };
}
/** The lines that names may take; a picture of more would be nothing but names. */
export const MOST_NAMES = 8;
export const box = (x: number, y: number, w: number, h: number) =>
	rect(x - 5, y, w + 10, h, "box", 7);
export const pills = (
	names: readonly string[],
	x: number,
	y: number,
	w: number,
): Drawn => {
	let at = x;
	let svg = "";
	for (const [index, name] of names.entries()) {
		const words = cut(name, 6);
		const wide = widthOf(words) * SIZE + 12;
		if (at + wide > x + w && index > 0) break;
		if (index === 0) svg += rect(at, y, wide, 18, "fill", 6);
		svg += text(at + wide / 2, y + 13, words, index ? "dim" : "b", "middle");
		at += wide + 2;
	}
	return { svg, h: 22 };
};
export const button = (label: string, right: number, y: number): string => {
	const words = cut(label, 9);
	const wide = widthOf(words) * SIZE + 14;
	return (
		rect(right - wide, y, wide, 22, "btn", 7) +
		text(right - wide / 2, y + 15, words, "on", "middle")
	);
};
export const field = (
	label: string,
	x: number,
	y: number,
	w: number,
	hint = "",
): string =>
	small(x, y + 15, label, w * 0.42, "dim") +
	rect(x + w * 0.45, y, w * 0.55, 20, "field") +
	small(x + w * 0.45 + 6, y + 14, hint, w * 0.55 - 12, "dim");

import type { El, Id, Page, SpaceDef, SpaceState } from "../types.ts";
import { MOST_NAMES, paragraph } from "./draw-kit.ts";
import { DRAW, type Drawn, type Pen } from "./draw-parts.ts";
import { idsIn, isFolded, isSeen, seenOn } from "./draw-seen.ts";
import { Names } from "./names.ts";
import type { Brief } from "./reply.ts";
import { fill, listed, type Say } from "./say.ts";
import { text } from "./svg.ts";

/** What stands on one page, drawn part by part, without the frame around it. */

/** Beyond this the page is cut: the first screens say what it is. */
const TALLEST = 1600;
const GAP = 11;
/** Where a page begins, and its width: the picture and the search for what it shows go by the same. */
export const [IN_X, IN_W, TOP] = [27, 170, 90];

export interface Sketched {
	def: SpaceDef;
	page: Page;
	/** Sample answers. */
	state: SpaceState;
	/** The title of a schedule. */
	schedule(id: string): string;
	say: Say;
	/** What the custom parts will roughly look like, by their ids. */
	outlines?: Readonly<Record<Id, Brief>>;
	/** The first drawing of a new Space, not a page added to a live one. */
	first?: boolean;
	/** The elements in ink, and the rest pale; without it all are. */
	inked?: ReadonlySet<Id>;
}
export interface Sketch {
	svg: string;
	/** Where it ends. */
	y: number;
	/** The place of each part that is drawn. */
	at: ReadonlyMap<Id, { y: number; h: number }>;
	/** The parts by name, from top to bottom. */
	parts: string[];
}

export const pale = (svg: string): string => svg && `<g class="old">${svg}</g>`;

/** Whether a part comes and goes with what is recorded or chosen. Whose the Space is never changes. */
const comesAndGoes = ({ visible }: El): boolean =>
	!!visible && visible.$state !== "/me/owner";

/** The empty hint and what replaces it are two states of the same drawing.
 * Filtered counts and time windows can still be zero after the first record. */
function emptyState({ visible }: El, def: SpaceDef): boolean {
	if (!visible) return false;
	const id = /^\/data\/([^/]+)\/value$/.exec(visible.$state)?.[1];
	const q = id && def.queries[id];
	if (
		!q ||
		q.pick !== "count" ||
		q.days ||
		q.all?.length ||
		q.any?.length ||
		q.onDays
	)
		return false;
	if ("eq" in visible) return visible.eq === 0;
	if ("ne" in visible) return visible.ne === 0;
	if ("gt" in visible) return visible.gt === 0;
	if ("gte" in visible) return visible.gte === 1;
	if ("lt" in visible) return visible.lt === 1;
	return visible.lte === 0;
}

export function sketch({
	def,
	page,
	state,
	schedule,
	say,
	outlines = {},
	first = false,
	inked,
}: Sketched): Sketch {
	const at = new Map<Id, { y: number; h: number }>();
	const seen = seenOn(page, state);
	const ids = new Map(Object.entries(page.els).map(([id, el]) => [el, id]));
	const names = new Names(page, { state, schedule }, say);
	const titles = (ids: readonly Id[]) =>
		ids.flatMap((id) => names.title(id) ?? []);
	const named = (ids: readonly Id[]) => listed([...new Set(titles(ids))], say);
	const pen: Pen = {
		def,
		page,
		state,
		schedule,
		say,
		draw(id, x, y, w) {
			const el = page.els[id];
			if (!el) return { svg: "", h: 0 };
			const drawn = (DRAW[el.type] as (el: El, ...rest: unknown[]) => Drawn)(
				el,
				pen,
				x,
				y,
				w,
			);
			at.set(id, { y, h: drawn.h });
			// What holds others is as old or new as they are, save its own heading.
			return el.children && !isFolded(el) ? drawn : pen.aged([id], drawn);
		},
		outline: (el) => {
			const id = ids.get(el) ?? "";
			return (Object.hasOwn(outlines, id) && outlines[id]?.outline) || [];
		},
		here: (ids) =>
			ids.filter((id) => {
				const el = page.els[id];
				return el && isSeen(el, state, pen.row);
			}),
		own: (el, svg) =>
			!inked || inked.has(ids.get(el) ?? "") ? svg : pale(svg),
		aged: (ids, drawn) =>
			!inked || idsIn(page, ids).some((id) => inked.has(id))
				? drawn
				: { ...drawn, svg: pale(drawn.svg) },
		names: (ids) => named(idsIn(page, ids).filter((id) => seen.has(id))),
	};
	let y = TOP;
	let svg = "";
	const all = idsIn(page, [...page.main, ...page.side]);
	const conditional = all.filter(
		(id) => page.els[id] && comesAndGoes(page.els[id]),
	);
	const empty = new Set(
		first
			? conditional.filter(
					(id) => page.els[id] && emptyState(page.els[id], def),
				)
			: [],
	);
	const atTimes = new Set(
		idsIn(
			page,
			conditional.filter((id) => !empty.has(id)),
		),
	);
	const hints = new Set(idsIn(page, [...empty]));
	const absent = all.filter(
		(id) => atTimes.has(id) || (!seen.has(id) && !hints.has(id)),
	);
	const missing = Names.atTimes(titles(absent), say);
	const last =
		missing && fill(say("Not always there: {parts}"), { parts: missing });
	for (const id of pen.here([...page.main, ...page.side])) {
		if (y > TALLEST) {
			const rest = text(IN_X, y + 8, "…", "dim");
			svg += inked ? pale(rest) : rest;
			y += 20;
			break;
		}
		const drawn = pen.draw(id, IN_X, y, IN_W);
		svg += drawn.svg;
		y += drawn.h + GAP;
	}
	const ending = pen.aged(
		absent,
		paragraph(last, IN_X, y, IN_W, MOST_NAMES, "dim"),
	);
	return {
		svg: svg + ending.svg,
		y: y + (ending.h && ending.h + 6),
		at,
		parts: [
			...titles(all.filter((id) => seen.has(id))),
			...(last ? [last] : []),
		],
	};
}

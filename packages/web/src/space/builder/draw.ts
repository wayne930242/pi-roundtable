import type { PlanDrawing } from "../api-types.ts";
import { sampleState } from "../sample.ts";
import type { El, Id, Page, SpaceDef } from "../types.ts";
import { freshOn } from "./changes.ts";
import { MOST_NAMES, paragraph } from "./draw-kit.ts";
import { DRAW, type Drawn, type Pen, titleOf } from "./draw-parts.ts";
import { idsIn, isFolded, isSeen, seenOn } from "./draw-seen.ts";
import type { Note } from "./reply.ts";
import { rect, text } from "./svg.ts";
import { cut, widthOf } from "./widths.ts";
import type { World } from "./world.ts";

/**
 * The drawing that he says yes to: one page of a checked definition, made here and not by a model.
 * Its words are those of the definition; its rows are samples. The markup holds shapes, numbers
 * and escaped text, so there is nothing in it that could run, load or lead anywhere.
 */

/** The picture, the page on it, and what is inside that page. */
const [WIDE, FRAME_X, FRAME_W] = [340, 14, 196];
const [IN_X, IN_W] = [FRAME_X + 13, FRAME_W - 26];
/** Beyond this the page is cut: the first screens say what it is. */
const TALLEST = 1600;
const GAP = 11;

const STYLE =
	"text{font:12px system-ui,sans-serif;fill:#23221c}.ti{font:600 17px serif}.b{font-weight:650}.dim{fill:#5b5644}.on{fill:#fff}.n{font-size:13px;fill:#5c3a00;font-weight:600}.frame{fill:#f8f1dc;stroke:#23221c;stroke-width:1.4}.fill{fill:#cdc2a0}.ink{fill:#3a372c}.box{fill:#e9dfc1}.field{fill:#fffaf0;stroke:#8d8262}.btn{fill:#7a4e00}.gold{fill:#c98f1e}.red{fill:#b3352b}.ln{fill:none;stroke:#3a372c;stroke-width:1.6}.dash{stroke:#7a4e00;stroke-dasharray:3 3}.hair{stroke:#cdc2a0}.lead{fill:none;stroke:#7a4e00;stroke-width:1.3}.dot{fill:#7a4e00}.rough{fill:none;stroke:#7a4e00;stroke-width:1.3;stroke-dasharray:5 4}.old{opacity:.42}";

export interface Drawing {
	name: string;
	def: SpaceDef;
	/** The page to draw. */
	show: Id;
	notes: Note[];
	/** The live definition: what is the same there is drawn pale. */
	base?: SpaceDef;
	world: Pick<World, "sources" | "knights" | "schedules">;
	/** A word of the page's own, in the host's language. */
	say(words: string): string;
}

export function draw({
	name,
	def,
	show,
	notes,
	base,
	world,
	say,
}: Drawing): PlanDrawing & { fresh: Id[] } {
	const page = def.pages.find(({ id }) => id === show);
	if (!page) throw new Error("the page to draw is not there");
	const fresh = freshOn(page, def, base);
	const inked = new Set(fresh.length ? fresh : Object.keys(page.els));
	const at = new Map<Id, { y: number; h: number }>();
	const state = sampleState(def, { sources: world.sources });
	const seen = seenOn(page, state);
	const titles = (ids: readonly Id[]) =>
		ids.flatMap((id) => {
			const el = page.els[id];
			return (el && titleOf(el, pen)) ?? [];
		});
	const listed = (names: readonly string[]) =>
		[...new Set(names)].reduce(
			(first, next) =>
				first
					? say("{first}, {next}").replace(/\{(first|next)\}/g, (_, which) =>
							which === "first" ? first : next,
						)
					: next,
			"",
		);
	const pen: Pen = {
		def,
		page,
		state,
		schedule: (id) =>
			world.schedules.find((one) => one.id === id)?.title ??
			say("This schedule is gone."),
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
			// What holds others is as old or new as they are.
			return el.children && !isFolded(el) ? drawn : pen.aged([id], drawn);
		},
		here: (ids) =>
			ids.filter((id) => {
				const el = page.els[id];
				return el && isSeen(el, state, pen.row);
			}),
		aged: (ids, drawn) =>
			!drawn.svg || idsIn(page, ids).some((id) => inked.has(id))
				? drawn
				: { ...drawn, svg: `<g class="old">${drawn.svg}</g>` },
		names: (ids) =>
			listed(titles(idsIn(page, ids).filter((id) => seen.has(id)))),
	};
	let y = 90;
	let inside = heading(name, def, page);
	const all = idsIn(page, [...page.main, ...page.side]);
	const unseen = all.filter((id) => !seen.has(id));
	const missing = listed(titles(unseen));
	const absent =
		missing &&
		say("Not always there: {parts}").replace("{parts}", () => missing);
	for (const id of pen.here([...page.main, ...page.side])) {
		if (y > TALLEST) {
			inside += text(IN_X, y + 8, "…", "dim");
			y += 20;
			break;
		}
		const { svg, h } = pen.draw(id, IN_X, y, IN_W);
		inside += svg;
		y += h + GAP;
	}
	const last = pen.aged(
		unseen,
		paragraph(absent, IN_X, y, IN_W, MOST_NAMES, "dim"),
	);
	inside += last.svg;
	y += last.h && last.h + 6;
	const beside = callouts(notes, at);
	const height = Math.ceil(Math.max(y + 16, beside.bottom + 14));
	return {
		svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDE} ${height}" width="${WIDE}" height="${height}"><style>${STYLE}</style>${rect(FRAME_X, 14, FRAME_W, height - 28, "frame", 14)}${inside}${beside.svg}</svg>`,
		width: WIDE,
		height,
		space: name,
		page: page.name,
		parts: [
			...titles(all.filter((id) => seen.has(id))),
			...(absent ? [absent] : []),
		],
		fresh,
	};
}

/** The Space's name, and its pages with the one drawn marked. */
function heading(name: string, { pages }: SpaceDef, page: Page): string {
	let svg = text(IN_X, 40, cut(name, 9.5), "ti");
	let x = IN_X;
	const from = pages.indexOf(page);
	// The page drawn is always among those there is room for.
	const row = pages.length > 4 && from > 2 ? pages.slice(from - 2) : pages;
	for (const one of row) {
		const words = cut(one.name, one === page ? 7 : 4);
		const w = widthOf(words) * 12 + 12;
		if (x + w > IN_X + IN_W + 6) break;
		if (one === page) svg += rect(x, 54, w, 21, "fill", 7);
		svg += text(x + w / 2, 69, words, one === page ? "b" : "dim", "middle");
		x += w + 1;
	}
	return svg;
}

/** The remarks on the right, each at the height of its part and none over another. */
function callouts(
	notes: readonly Note[],
	at: ReadonlyMap<Id, { y: number; h: number }>,
): { svg: string; bottom: number } {
	const edge = FRAME_X + FRAME_W;
	let svg = "";
	let bottom = 0;
	const known = notes.flatMap(({ el, lines }) => {
		const place = at.get(el);
		return place ? { y: place.y + Math.min(place.h / 2, 24), lines } : [];
	});
	for (const { y, lines } of known.toSorted((a, b) => a.y - b.y)) {
		const half = lines.length * 8.5;
		const middle = Math.max(y, bottom + half + 6);
		svg += `<path d="M${edge + 2} ${y.toFixed(1)}L${edge + 14} ${middle.toFixed(1)}" class="lead"/><circle cx="${edge + 2}" cy="${y.toFixed(1)}" r="2.5" class="dot"/>`;
		for (const [index, line] of lines.entries())
			svg += text(
				edge + 19,
				middle + 4 + (index - (lines.length - 1) / 2) * 17,
				line,
				"n",
			);
		bottom = middle + half;
	}
	return { svg, bottom };
}

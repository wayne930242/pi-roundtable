import type { PlanDrawing } from "../api-types.ts";
import type { Id, Page, SpaceDef, SpaceState } from "../types.ts";
import { drawingState } from "./draw-samples.ts";
import { freshOn } from "./fresh.ts";
import type { Brief, Note } from "./reply.ts";
import type { Say } from "./say.ts";
import { IN_W, IN_X, pale, sketch } from "./sketch.ts";
import { rect, text } from "./svg.ts";
import { cut, widthOf } from "./widths.ts";
import type { World } from "./world.ts";

/**
 * The drawing that he says yes to: one page of a checked definition, made here and not by a model.
 * Its words are those of the definition; its rows are samples. The markup holds shapes, numbers
 * and escaped text, so there is nothing in it that could run, load or lead anywhere.
 */

/** The picture, and the page on it. */
const [WIDE, FRAME_X, FRAME_W] = [340, 14, 196];

const STYLE =
	"text{font:12px system-ui,sans-serif;fill:#23221c}.ti{font:600 17px serif}.b{font-weight:650}.dim{fill:#5b5644}.key{font-size:10px;fill:#5b5644}.on{fill:#fff}.n{font-size:13px;fill:#5c3a00;font-weight:600}.frame{fill:#f8f1dc;stroke:#23221c;stroke-width:1.4}.fill{fill:#cdc2a0}.ink{fill:#3a372c}.box{fill:#e9dfc1}.field{fill:#fffaf0;stroke:#8d8262}.btn{fill:#7a4e00}.gold{fill:#c98f1e}.red{fill:#b3352b}.ln{fill:none;stroke:#3a372c;stroke-width:1.6}.dash{stroke:#7a4e00;stroke-dasharray:3 3}.hair{stroke:#cdc2a0}.lead{fill:none;stroke:#7a4e00;stroke-width:1.3}.dot{fill:#7a4e00}.rough{fill:none;stroke:#7a4e00;stroke-width:1.3;stroke-dasharray:5 4}.old{opacity:.42}";

export interface Drawing {
	name: string;
	def: SpaceDef;
	/** The page to draw. */
	show: Id;
	notes: Note[];
	custom?: Readonly<Record<Id, Brief>>;
	/** The live definition: what is the same there is drawn pale. */
	base?: SpaceDef;
	/** The Space has another name than live. */
	renamed?: boolean;
	world: Pick<World, "sources" | "schedules">;
	/** Sample answers, where they are there already. */
	state?: SpaceState;
	say: Say;
}

/** What a schedule is called; the page's own words for one that is gone. */
export const scheduleIn =
	({ schedules }: Pick<World, "schedules">, say: Say) =>
	(id: string): string =>
		schedules.find((one) => one.id === id)?.title ??
		say("This schedule is gone.");

export function draw({
	name,
	def,
	show,
	notes,
	custom,
	base,
	renamed = false,
	world,
	state = drawingState(def, world),
	say,
}: Drawing): PlanDrawing & { fresh: Id[] } {
	const page = def.pages.find(({ id }) => id === show);
	if (!page) throw new Error("the page to draw is not there");
	const live = base?.pages.find(({ id }) => id === show);
	const fresh = freshOn(page, def, base);
	const { svg, y, at, parts } = sketch({
		def,
		page,
		state,
		schedule: scheduleIn(world, say),
		first: !base,
		say,
		...(custom && { outlines: custom }),
		// Of a page that is live, what is not new is pale, also when that is all of it.
		...(live && { inked: new Set(fresh) }),
	});
	const inside = heading(name, def, page, base, renamed) + svg;
	const beside = callouts(notes, at);
	const height = Math.ceil(Math.max(y + 16, beside.bottom + 14));
	return {
		svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDE} ${height}" width="${WIDE}" height="${height}"><style>${STYLE}</style>${rect(FRAME_X, 14, FRAME_W, height - 28, "frame", 14)}${inside}${beside.svg}</svg>`,
		width: WIDE,
		height,
		space: name,
		page: page.name,
		parts,
		fresh,
	};
}

/** The Space's name, and its pages with the one drawn marked. */
function heading(
	name: string,
	{ pages }: SpaceDef,
	page: Page,
	base: SpaceDef | undefined,
	renamed: boolean,
): string {
	const title = text(IN_X, 40, cut(name, 9.5), "ti");
	let svg = base && !renamed ? pale(title) : title;
	let x = IN_X;
	const from = pages.indexOf(page);
	// The page drawn is always among those there is room for.
	const row = pages.length > 4 && from > 2 ? pages.slice(from - 2) : pages;
	for (const one of row) {
		const words = cut(one.name, one === page ? 7 : 4);
		const w = widthOf(words) * 12 + 12;
		if (x + w > IN_X + IN_W + 6) break;
		const tab =
			(one === page ? rect(x, 54, w, 21, "fill", 7) : "") +
			text(x + w / 2, 69, words, one === page ? "b" : "dim", "middle");
		const live = base?.pages.find(({ id }) => id === one.id);
		svg += live?.name === one.name ? pale(tab) : tab;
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

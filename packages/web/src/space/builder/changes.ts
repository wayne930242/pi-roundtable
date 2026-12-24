import type { PlanTurn } from "../api-types.ts";
import type { El, Id, Kind, Page, SpaceDef } from "../types.ts";
import { same } from "./fitness.ts";
import { namesIn } from "./reply.ts";

/**
 * What a new definition does to the one that is live, found by comparing the two and never by
 * asking the model: its press covers what he was told of here.
 */

/**
 * A kind as those who only read its records see it. Fields behind all the live ones are left out:
 * no live part can name them, and they are not among the first numbers that a chart draws.
 */
function asRead(kind: Kind, live: SpaceDef): Kind {
	const known = live.kinds.find(({ id }) => id === kind.id)?.fields ?? [];
	const last = kind.fields.findLastIndex(({ id }) =>
		known.some((field) => field.id === id),
	);
	return last < 0 ? kind : { ...kind, fields: kind.fields.slice(0, last + 1) };
}

/** An element with the queries and kinds it goes by. Two that are the same look and act the same. */
function whole(el: El, def: SpaceDef, live: SpaceDef): unknown {
	const names = namesIn(el);
	const queries = Object.entries(def.queries).filter(([id]) => names.has(id));
	const read = new Set(
		queries.flatMap(([, { from, onDays }]) => [from, onDays?.from]),
	);
	// A form, and what a custom part writes, has a place for every field.
	const { kinds = [], adds = [], changes = [] } = el.props;
	const written = new Set([kinds, adds, changes].flat());
	return {
		el,
		queries: Object.fromEntries(queries),
		kinds: Object.fromEntries(
			def.kinds.flatMap((kind) =>
				written.has(kind.id)
					? [[kind.id, kind]]
					: read.has(kind.id)
						? [[kind.id, asRead(kind, live)]]
						: [],
			),
		),
	};
}

/** The elements of a page that are new on it or look or act otherwise than live. */
export function freshOn(
	page: Page,
	def: SpaceDef,
	base: SpaceDef | undefined,
): Id[] {
	const live = base?.pages.find(({ id }) => id === page.id)?.els ?? {};
	return Object.entries(page.els).flatMap(([id, el]) => {
		const before = Object.hasOwn(live, id) ? live[id] : undefined;
		return base &&
			before &&
			same(whole(el, def, base), whole(before, base, base))
			? []
			: id;
	});
}

export interface Changes {
	/** The page to draw; undefined when the one that was named stays as it is while another changes. */
	show: Id | undefined;
	/** The ids of the pages that are new or change. */
	pages: Id[];
	also: PlanTurn["also"];
}
/** `asked`: the page that the answer wants to be drawn. */
export function changesOf(
	def: SpaceDef,
	base: SpaceDef | undefined,
	asked: Id,
): Changes {
	const named = (pages: readonly Page[]) => pages.map(({ name }) => name);
	if (!base) {
		const added = named(def.pages.filter(({ id }) => id !== asked));
		return { show: asked, pages: [], also: { pages: [], added, kinds: [] } };
	}
	const changed = def.pages.flatMap((page) => {
		const live = base.pages.find(({ id }) => id === page.id);
		const fresh = freshOn(page, def, base).length;
		const gone = Object.keys(live?.els ?? {}).filter(
			(id) => !Object.hasOwn(page.els, id),
		).length;
		return live && !fresh && same(page, live)
			? []
			: [{ page, id: page.id, live, size: fresh + gone }];
	});
	const wanted = changed.find(({ id }) => id === asked);
	const most = wanted && Math.max(...changed.map(({ size }) => size));
	const show = !changed.length
		? asked
		: wanted?.size === most
			? wanted?.id
			: changed.find(({ size }) => size === most)?.id;
	const besides = changed.filter(({ id }) => id !== show);
	return {
		show,
		pages: changed.map(({ id }) => id),
		also: {
			pages: named(besides.flatMap(({ live }) => live ?? [])),
			added: named(besides.flatMap(({ live, page }) => (live ? [] : page))),
			kinds: base.kinds.flatMap((kind) =>
				same(
					kind,
					def.kinds.find(({ id }) => id === kind.id),
				)
					? []
					: kind.name,
			),
		},
	};
}

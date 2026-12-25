import type { El, Id, Kind, Page, SpaceDef } from "../types.ts";
import { renumbered } from "./compare.ts";
import { unsaid } from "./defaults.ts";
import { same } from "./fitness.ts";
import { namesIn } from "./reply.ts";

/** Which elements of a page are new, or look or act otherwise than live. */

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
	{ id: on }: Page,
	planned: SpaceDef,
	was: SpaceDef | undefined,
): Id[] {
	const [def, base] = [unsaid(planned), was && unsaid(was)];
	const page = def.pages.find(({ id }) => id === on);
	if (!page) return [];
	const before = base?.pages.find(({ id }) => id === on);
	const live = before ? renumbered(before, page).els : {};
	return Object.entries(page.els).flatMap(([id, el]) => {
		const before = Object.hasOwn(live, id) ? live[id] : undefined;
		return base &&
			before &&
			same(whole(el, def, base), whole(before, base, base))
			? []
			: id;
	});
}

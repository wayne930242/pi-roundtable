import { readKinds } from "./rules/kinds.ts";
import { pageIds, readPages } from "./rules/pages.ts";
import { checkPast } from "./rules/past.ts";
import { Paths } from "./rules/paths.ts";
import type { World } from "./rules/props.ts";
import { type Known, readQueries } from "./rules/queries.ts";
import { plainCopy, type Raw, Reader } from "./rules/reader.ts";
import { render } from "./rules/render.ts";
import type { Checked, CheckOptions, Id, Query, SpaceDef } from "./types.ts";

/**
 * Decides whether a definition may go live. It takes anything, never throws on it, and answers
 * with a new value that holds known keys alone, or with every fault found. Nothing else may be
 * stored. `previous` is the live definition, whose records the new one still has to read.
 *
 * For the server: it loads json-render and zod, though no React.
 */
export function checkDef(
	input: unknown,
	previous: SpaceDef | undefined,
	options: CheckOptions,
): Checked {
	const r = new Reader();
	const raw = plainCopy(input, r);
	if (!raw || r.faults.length > 0) return { ok: false, faults: r.faults };
	if (raw.v !== 1) {
		if (Object.hasOwn(raw, "v"))
			r.add("bad_version", "/v", "this host reads version 1");
		else r.add("missing", "/v", "`v` is required and is 1");
		return { ok: false, faults: r.faults };
	}
	const def = readDef(r, raw, previous, options);
	if (r.faults.length === 0) render(r, def, options.sources);
	return r.faults.length > 0
		? { ok: false, faults: r.faults }
		: { ok: true, def };
}

function readDef(
	r: Reader,
	raw: Raw,
	previous: SpaceDef | undefined,
	options: CheckOptions,
): SpaceDef {
	r.only(raw, "", ["v", "kinds", "queries", "pages"]);
	const kinds = readKinds(r, raw);
	// A field that could not be read would look like one taken away.
	if (r.faults.length === 0) checkPast(r, kinds, previous, options.past ?? []);
	const byId = new Map(kinds.map((kind) => [kind.id, kind]));
	const queries = readQueries(r, raw, byId, options);
	const world: World = {
		r,
		options,
		kinds: byId,
		queries,
		pages: pageIds(raw),
		paths: new Paths(r, queries),
	};
	const pages = readPages(world, raw, previous);
	world.paths.settle();
	const good = [...queries].filter(
		(entry): entry is [Id, Known] => entry[1] !== undefined,
	);
	return {
		v: 1,
		kinds,
		queries: Object.fromEntries(
			good.map(([id, { query }]): [Id, Query] => [id, query]),
		),
		pages,
	};
}

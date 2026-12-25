import type { PlanTurn } from "../api-types.ts";
import type { Id, Page, SpaceDef } from "../types.ts";
import { renumbered } from "./compare.ts";
import { unsaid } from "./defaults.ts";
import { same } from "./fitness.ts";
import { freshOn } from "./fresh.ts";

/**
 * What a new definition does to the one that is live, found by comparing the two and never by
 * asking the model: his press covers what he was told of here, and of the page drawn in `here.ts`.
 */

export interface Changes {
	/** The page to draw; undefined when the one that was named stays as it is while another changes. */
	show: Id | undefined;
	/** The ids of the pages that are new or change. */
	pages: Id[];
	also: Omit<PlanTurn["also"], "here">;
}
/** Whether two definitions look and act the same: only parts have other ids in one of them. */
export function asLive(planned: SpaceDef, was: SpaceDef): boolean {
	const [def, live] = [unsaid(planned), unsaid(was)];
	return same(def, {
		...live,
		pages: live.pages.map((was) => {
			const page = def.pages.find(({ id }) => id === was.id);
			return page ? renumbered(was, page) : was;
		}),
	});
}

/** `asked`: the page that the answer wants to be drawn. */
export function changesOf(
	planned: SpaceDef,
	live: SpaceDef | undefined,
	asked: Id,
): Changes {
	const [def, base] = [unsaid(planned), live && unsaid(live)];
	const named = (pages: readonly Page[]) => pages.map(({ name }) => name);
	if (!base) {
		const added = named(def.pages.filter(({ id }) => id !== asked));
		return { show: asked, pages: [], also: { pages: [], added, kinds: [] } };
	}
	const changed = def.pages.flatMap((page) => {
		const was = base.pages.find(({ id }) => id === page.id);
		const live = was && renumbered(was, page);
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

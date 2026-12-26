import {
	queriesOf,
	refreshOf,
	sourcesOfQuery,
} from "../../../src/space/parts.ts";
import type {
	El,
	Id,
	Page,
	PartType,
	SpaceDef,
} from "../../../src/space/types.ts";
import { useSpace } from "../space-context.ts";
import { CopyLine, partial } from "./source-copy.tsx";

/** Reports failed or incomplete reads below a part if no control on the page does. */
export function FailedCopies({ el }: { el: Id }) {
	const space = useSpace();
	const { owner, page, sources, view } = space;
	const incomplete = Object.keys(sources).filter(
		(id) => (sources[id]?.failed && !sources[id].busy) || partial(space, id),
	);
	if (!view || !page || !incomplete.length) return null;
	const told = toldAt(view.def, page, owner);
	return incomplete
		.filter((source) => told.get(source) === el)
		.map((source) => <CopyLine key={source} source={source} />);
}

/** What these hold is not always there to be read. */
const COVERS: ReadonlySet<PartType> = new Set(["Tabs", "Fold", "Dialog"]);

/**
 * The element at which each source is told of: the first with a number of it, for the sources that
 * no control on the page asks again. What stands in a part that opens, or once for each row, is told
 * of at that part; what is not always shown is only where no other one is.
 */
function toldAt(def: SpaceDef, page: Page, owner: boolean): Map<Id, Id> {
	const first = new Map<Id, { at: Id; shown: boolean }>();
	const asked = new Set<Id>();
	const walk = (ids: readonly Id[], inside?: Id, above = true) => {
		for (const id of ids) {
			const el = page.els[id];
			if (!el) continue;
			const shown = above && (inside !== undefined || !el.visible);
			const again = inside === undefined && shown && asksAgain(el, owner);
			if (again) asked.add(again);
			for (const query of queriesOf(el))
				for (const source of sourcesOfQuery(def.queries[query]))
					if (!first.has(source) || (shown && !first.get(source)?.shown))
						first.set(source, { at: inside ?? id, shown });
			const covers = COVERS.has(el.type) || el.repeat !== undefined;
			walk(el.children ?? [], inside ?? (covers ? id : undefined), shown);
		}
	};
	walk(page.main);
	walk(page.side);
	return new Map(
		[...first].flatMap(([source, { at }]) =>
			asked.has(source) ? [] : [[source, at] as const],
		),
	);
}

/** The source that a control of this element asks again, which says itself how that went. */
function asksAgain(el: El, owner: boolean): Id | undefined {
	// A button that acts for the owner is drawn for nobody else.
	return el.type === "Button" && !owner ? undefined : refreshOf(el);
}

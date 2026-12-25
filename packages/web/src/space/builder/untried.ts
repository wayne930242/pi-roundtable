import { partsOf } from "../parts.ts";
import type { Id, PartProps, SpaceDef } from "../types.ts";
import { elementsOf, same } from "./fitness.ts";

export interface CustomPart {
	el: Id;
	/** The page it stands on. */
	page: Id;
	props: PartProps["Custom"];
}

/** Every custom part of a definition. */
export const customIn = (def: SpaceDef): CustomPart[] =>
	def.pages.flatMap((page) => {
		const here = partsOf({ pages: [page] }, "Custom");
		return Object.entries(page.els).flatMap(([el, one]) => {
			const part = here.find((other) => other === one);
			return part ? { el, page: page.id, props: part.props } : [];
		});
	});

/**
 * The custom parts that are not live just as they stand: other code, or the same code with another
 * declaration. None of them goes live before it was tried, whatever wrote them into the plan.
 */
export function untried(
	def: SpaceDef,
	live: SpaceDef | undefined,
): CustomPart[] {
	const before = live && elementsOf(live);
	return customIn(def).filter(({ el, props }) => {
		const was = before?.get(el);
		return was?.type !== "Custom" || !same(was.props, props);
	});
}

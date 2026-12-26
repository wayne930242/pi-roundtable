import type { OpenSpace } from "../access.ts";
import type { PlanTurn } from "../api-types.ts";
import { readingOf, stable } from "../part-input.ts";
import { sharedView } from "../shared-view.ts";
import type { SpaceDef } from "../types.ts";
import type { Audience } from "./audience.ts";
import type { Planned } from "./plan.ts";

/** A button's wording and what it sends both matter. A task's readings can change
 * even when the list of query ids on the button stays the same. */
export function* speakingButtons(
	{ def, name }: Pick<Planned, "def" | "name">,
	space: Pick<OpenSpace, "name"> | undefined,
	live: SpaceDef | undefined,
) {
	for (const page of def.pages) {
		const before = live?.pages.find((one) => one.id === page.id);
		for (const [id, el] of Object.entries(page.els)) {
			const press = el.on?.press;
			if (press?.do !== "ask" && press?.do !== "task") continue;
			if (
				!live ||
				stable(before?.els[id]) !== stable(el) ||
				(press.do === "task" &&
					(name !== space?.name ||
						page.name !== before?.name ||
						readingOf(def, press.reads) !== readingOf(live, press.reads)))
			)
				yield { page, id, press, before: before?.els[id] };
		}
	}
}

/** The projection omits server-only inputs such as aliases and filters. Compare
 * the complete queries and their underlying kinds too, not just what goes over
 * the wire. readingOf also follows the kind behind an onDays filter. */
function visibleInputs(def: SpaceDef) {
	const shown = sharedView(def).def;
	return stable([shown, readingOf(def, Object.keys(shown.queries).sort())]);
}

/** The same decision at drawing and swap, under the same lock as sharing.
 * A disclosure alone cannot catch a name, a cover, or a single changed word. */
export function waitsFor(
	plan: Planned,
	space: OpenSpace | undefined,
	live: SpaceDef | undefined,
	readers: Audience | undefined,
): PlanTurn["waiting"] {
	if (!speakingButtons(plan, space, live).next().done) return "button";
	if (!space) return undefined;
	if (!readers || !live) return "readers";
	if (!readers.granted) return undefined;
	if (
		plan.name !== space.name ||
		plan.cloth !== space.cloth ||
		visibleInputs(plan.def) !== visibleInputs(live) ||
		readers.compare(live, "grant")(plan.def, plan.mark).info
	)
		return "readers";
	return undefined;
}

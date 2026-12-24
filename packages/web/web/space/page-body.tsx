import "../../src/space/jitless.ts";

import {
	ActionProvider,
	Renderer,
	StateProvider,
	VisibilityProvider,
} from "@json-render/react";
import { useMemo } from "react";
import { type RenderActions, toRender } from "../../src/space/render-spec.ts";
import type { Id, SpaceDef } from "../../src/space/types.ts";
import type { OpenSpace } from "./open-space.ts";
import { LaterPart, PARTS } from "./parts/registry.tsx";
import { press } from "./press.ts";

/** The renderer keeps the handlers it was first given, so each stands for as long as the Space does. */
const handlersOf = (space: OpenSpace) => {
	const handlers: {
		[A in keyof RenderActions]: (params: RenderActions[A]) => unknown;
	} = {
		page: ({ page }) => space.turn(page),
		ask: ({ text }) => press(space, { kind: "ask", text }),
		refresh: ({ el }) => press(space, { kind: "refresh", el }),
		task: ({ el }) => press(space, { kind: "task", el }),
	};
	// SAFETY: `toRender` alone writes the presses, with the params `RenderActions` names.
	return handlers as unknown as Record<
		string,
		(params: Record<string, unknown>) => unknown
	>;
};

/** One page of a Space, drawn by json-render from the live definition. */
export function PageBody({
	space,
	def,
	page,
}: {
	space: OpenSpace;
	def: SpaceDef;
	page: Id;
}) {
	const spec = useMemo(() => {
		const { root, elements } = toRender(def, page);
		return {
			root,
			// A part is given its props alone, and some of ours have to know which element they are.
			elements: Object.fromEntries(
				Object.entries(elements).map(([el, element]) => [
					el,
					{ ...element, props: { ...element.props, el } },
				]),
			),
		};
	}, [def, page]);
	const handlers = useMemo(() => handlersOf(space), [space]);
	return (
		<StateProvider store={space.store}>
			<VisibilityProvider>
				<ActionProvider handlers={handlers}>
					<Renderer spec={spec} registry={PARTS} fallback={LaterPart} />
				</ActionProvider>
			</VisibilityProvider>
		</StateProvider>
	);
}

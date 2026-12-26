import "./jitless.ts";

import { schema } from "@json-render/react/schema";
import * as z from "zod";
import { PARTS, PRESSES, type Prop } from "./catalog.ts";
import { LIMITS } from "./limits.ts";
import type { Id, PartProps, PartType } from "./types.ts";

/**
 * The one place that knows json-render. A stored definition is ours; this turns one page of it
 * into what the renderer draws. It loads json-render and zod but no React, and the page reaches
 * it only through the lazy chunk of a Space.
 */

/** A bound value may not have arrived yet, and an answer without data holds null. */
function schemaOf(prop: Prop): z.ZodType {
	const one = (): z.ZodType => {
		switch (prop.is) {
			case "number":
				return prop.bind ? z.number().nullish() : z.number();
			case "text":
				return prop.bind ? z.string().nullish() : z.string();
			case "flag":
				return z.boolean();
			case "literal":
				return z.union([z.string(), z.number(), z.boolean()]);
			case "pick":
				return z.union(prop.of.map((value) => z.literal(value)));
			case "where":
				return z.array(
					z.strictObject({
						f: z.string(),
						op: z.string(),
						at: z.string(),
						any: z.union([z.string(), z.boolean()]).optional(),
					}),
				);
			case "list":
				return z.array(schemaOf(prop.of));
			default:
				return z.string();
		}
	};
	return prop.optional ? one().optional() : one();
}
const propsOf = (props: Readonly<Record<string, Prop>>) =>
	z.strictObject(
		Object.fromEntries(
			Object.entries(props).map(([key, prop]) => [key, schemaOf(prop)]),
		),
	);

/** The parts a registry has to draw: ours, and `Page`, which holds `main` and `side` as slots. */
export type RenderParts = PartProps & { Page: Record<never, never> };

/**
 * What a press reaches the page as. `set` is the renderer's own `setState`. A press the server
 * runs names its element and nothing else; the server reads the rest from the live definition.
 */
export interface RenderActions {
	page: { page: Id };
	ask: { text: string };
	refresh: { el: Id };
	task: { el: Id };
}

const elOnly = z.strictObject({ el: z.string() });
export const spaceCatalog = schema.createCatalog({
	components: {
		...(Object.fromEntries(
			Object.entries(PARTS).map(([type, part]) => [
				type,
				{
					props: propsOf(part.props),
					slots: part.holds ? ["default"] : [],
					events: part.presses ? ["press"] : [],
					description: part.about,
				},
			]),
		) as unknown as {
			[T in PartType]: {
				props: z.ZodType<PartProps[T]>;
				slots: string[];
				events: string[];
				description: string;
			};
		}),
		Page: {
			props: z.strictObject({}),
			slots: ["main", "side"],
			events: [],
			description: "One page: `main`, and `side` beside or below it.",
		},
	},
	actions: {
		page: {
			params: z.strictObject({ page: z.string() }),
			description: PRESSES.page.about,
		},
		ask: {
			params: z.strictObject({ text: z.string() }),
			description: PRESSES.ask.about,
		},
		refresh: { params: elOnly, description: PRESSES.refresh.about },
		task: { params: elOnly, description: PRESSES.task.about },
	},
});

export { PAGE_ROOT, toRender } from "./drawing.ts";
/** How far a page may unfold when it is drawn: every element, each `repeat` at its fullest. */
export const RENDER_LIMITS = {
	maxDepth: LIMITS.depth + 1,
	maxNodes: LIMITS.elements * (LIMITS.repeat + 2),
	maxValues: 1_000_000,
} as const;

import "./jitless.ts";

import type { ActionBinding, Spec, UIElement } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import * as z from "zod";
import { PARTS, PRESSES, type Prop } from "./catalog.ts";
import { LIMITS } from "./limits.ts";
import { inRow } from "./rules/paths.ts";
import type { El, Id, PartProps, PartType, Press, SpaceDef } from "./types.ts";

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

/** The key of the element around a page. No id of ours has a slash. */
export const PAGE_ROOT = "/page";

/** One page as the renderer draws it. Its state is a `SpaceState`; the elements keep their ids. */
export function toRender(def: SpaceDef, pageId: Id): Spec {
	const page = def.pages.find((page) => page.id === pageId);
	if (!page) throw new Error(`the definition has no page "${pageId}"`);
	return {
		root: PAGE_ROOT,
		elements: {
			[PAGE_ROOT]: {
				type: "Page",
				props: {},
				children: [],
				slots: { main: page.main, side: page.side },
			},
			...Object.fromEntries(
				Object.entries(page.els).map(([id, el]) => [id, elementOf(id, el)]),
			),
		},
	};
}

function elementOf(id: Id, el: El): UIElement {
	return {
		type: el.type,
		props: Object.fromEntries(
			Object.entries(el.props).map(([key, value]) => [key, shownAs(value)]),
		),
		children: el.children ?? [],
		...(el.visible && { visible: visibleOf(el.visible) }),
		...(el.repeat && {
			repeat: {
				statePath: el.repeat.where
					? `/shown/${id}`
					: `/data/${el.repeat.query}/rows`,
				key: "id",
			},
		}),
		...(el.on?.press && { on: { press: pressOf(id, el.on.press) } }),
	};
}

function shownAs(value: unknown): unknown {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		return value;
	const { $state, $template } = value as {
		$state?: string;
		$template?: string;
	};
	if ($template !== undefined)
		return {
			$template: $template.replace(/\$\{([^}]*)\}/g, (all, path: string) => {
				const row = inRow(path);
				// Without a slash the renderer reads from the row at hand.
				return row ? `\${${row.item}}` : all;
			}),
		};
	return $state === undefined ? value : placeOf($state);
}

const placeOf = (path: string): { $item: string } | { $state: string } => {
	const row = inRow(path);
	return row ? { $item: row.item } : { $state: path };
};

function visibleOf(visible: NonNullable<El["visible"]>): UIElement["visible"] {
	const { $state, ...compare } = visible;
	const [[op, value] = ["eq", true]] = Object.entries(compare);
	return {
		...placeOf($state),
		[op === "ne" ? "neq" : op]: value,
	} as UIElement["visible"];
}

function pressOf(el: Id, press: Press): ActionBinding {
	switch (press.do) {
		case "set":
			return {
				action: "setState",
				params: { statePath: press.at, value: press.to },
			};
		case "page":
			return { action: "page", params: { page: press.page } };
		case "ask":
			return { action: "ask", params: { text: press.text } };
		case "refresh":
		case "task":
			return { action: press.do, params: { el } };
	}
}

/** How far a page may unfold when it is drawn: every element, each `repeat` at its fullest. */
export const RENDER_LIMITS = {
	maxDepth: LIMITS.depth + 1,
	maxNodes: LIMITS.elements * (LIMITS.repeat + 2),
	maxValues: 1_000_000,
} as const;

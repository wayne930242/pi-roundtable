import type { ActionBinding, Spec, UIElement } from "@json-render/core";
import { inRow } from "./rules/paths.ts";
import type { El, Id, Press, SpaceDef } from "./types.ts";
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

// A Space made of the parts a test asks for, over ten invented places, and the ways to look at it.
import type { El, Id, SpaceDef, Vals } from "../../../../src/space/types.ts";
import { type SpaceServer, spaceServer, uuid } from "../../space-fixture.ts";
import { type SpacePageFixture, spacePage } from "../../space-page-fixture.tsx";

/** Name, sort, minutes away, and whether it is still free. */
const PLACES: [string, string, number, boolean][] = [
	["Old market", "food", 9, true],
	["Harbour", "walk", 24, true],
	["Museum", "see", 6, false],
	["Tea house", "food", 5, true],
	["Night MARKET", "food", 30, false],
	["Lighthouse", "see", 25, true],
	["Garden", "walk", 7, false],
	["Bakery", "food", 12, true],
	["Bridge", "walk", 10, true],
	["Tower", "see", 22, false],
];

export const places = {
	from: "place",
	pick: "rows",
	order: "old",
	limit: 100,
} as const;

/** One page with these elements; those of `main` stand on it, the others in one of them. */
export const spaceOf = (
	els: Record<Id, El>,
	main: Id[] = Object.keys(els),
	queries: SpaceDef["queries"] = {},
): SpaceDef => ({
	v: 1,
	kinds: [
		{
			id: "place",
			name: "Place",
			show: "{name}",
			fields: [
				{ id: "name", name: "Name", type: "text" },
				{
					id: "sort",
					name: "Sort",
					type: "choice",
					choices: ["food", "walk", "see"],
					optional: true,
				},
				{ id: "far", name: "Minutes", type: "number", optional: true },
				{ id: "free", name: "Free", type: "check", optional: true },
			],
		},
	],
	queries: {
		places,
		count: { from: "place", pick: "count" },
		walks: {
			from: "place",
			pick: "count",
			all: [{ f: "sort", op: "eq", v: "walk" }],
		},
		...queries,
	},
	pages: [
		{ id: "one", name: "First page", main, side: [], els },
		{
			id: "two",
			name: "Second page",
			main: ["elsewhere"],
			side: [],
			els: { elsewhere: { type: "Text", props: { text: "Elsewhere" } } },
		},
	],
});
export const text = (words: string): El => ({
	type: "Text",
	props: { text: words },
});

/** A server with one such Space; `rows` are the places in it, all ten unless told. */
export function serverOf(def: SpaceDef, rows = PLACES.length): SpaceServer {
	const server = spaceServer([{ def, empty: true }]);
	for (const [name, sort, far, free] of PLACES.slice(0, rows))
		addPlace(server, { name, sort, far, free });
	return server;
}
let made = 500;
export function addPlace(server: SpaceServer, vals: Vals): void {
	made += 1;
	server.space().records.push({
		id: uuid(made),
		kind: "place",
		at: new Date(Date.UTC(2026, 0, 1, 0, made)).toISOString(),
		vals,
		version: 1,
	});
}

export async function partsPage() {
	const f: SpacePageFixture = await spacePage();
	let server: SpaceServer;
	const part = (el: Id) => f.find(`[data-el="${el}"]`);
	const words = (el: Id) => part(el)?.textContent ?? "";
	const more = {
		get server() {
			return server;
		},
		part,
		words,
		in: <T extends HTMLElement = HTMLElement>(el: Id, selector: string) =>
			f.find<T>(`[data-el="${el}"] ${selector}`),
		all: (selector: string) => [
			...f.page.container.querySelectorAll<HTMLElement>(selector),
		],
		async start(over: SpaceServer | SpaceDef) {
			server = "pages" in over ? serverOf(over) : over;
			await f.open(server);
			await f.show();
		},
		/** What another device wrote arrives. */
		async arrives(change: (server: SpaceServer) => void) {
			change(server);
			const { view } = server.space();
			server.space().view = { ...view, rev: view.rev + 1 };
			const { rev } = server.space().view;
			await f.page.act(() => f.book.changed([uuid(1)]));
			await f.until(
				() => (f.book.space(uuid(1)).view?.rev ?? 0) >= rev,
				"the answer",
			);
			await f.settle(5);
		},
	};
	// Its `book` is read anew each time, so the page stands behind these and is not copied.
	return Object.setPrototypeOf(more, f) as typeof more & SpacePageFixture;
}
export type PartsPage = Awaited<ReturnType<typeof partsPage>>;

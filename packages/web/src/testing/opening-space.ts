import type { SpaceDef } from "../space/types.ts";

/** Stands in what a button that is not for him would tell. */
export const KEPT = "zz-kept";

const acts = {
	about: KEPT,
	label: KEPT,
};
/** A Space with a button of every kind: those that open something on the page, and those that act for its owner. */
export const opening: SpaceDef = {
	v: 1,
	kinds: [
		{
			id: "note",
			name: "Note",
			show: "{words}",
			fields: [{ id: "words", name: "Words", type: "text" }],
		},
	],
	queries: { notes: { from: "note", pick: "rows" } },
	pages: [
		{
			id: "now",
			name: "Now",
			main: ["more", "long", "again", "deeper", "mine", "secret", "box"],
			side: ["go", "ask", "task", "fetch", "plan"],
			els: {
				more: {
					type: "Button",
					props: { about: "There is more", label: "More" },
					on: { press: { do: "set", at: "/ui/long", to: true } },
				},
				long: {
					type: "Section",
					props: { title: "All of it" },
					children: ["list"],
					visible: { $state: "/ui/long", eq: true },
				},
				list: {
					type: "Table",
					props: { queries: ["notes"], columns: ["when", "text"] },
				},
				// It opens another button, which opens a part.
				again: {
					type: "Button",
					props: { about: "Even more", label: "Go on" },
					on: { press: { do: "set", at: "/ui/again", to: true } },
				},
				deeper: {
					type: "Button",
					props: { about: "The rest", label: "Everything" },
					on: { press: { do: "set", at: "/ui/long", to: true } },
					visible: { $state: "/ui/again", eq: true },
				},
				// What this one opens is for the owner, and so is that there is such a thing.
				mine: {
					type: "Button",
					props: acts,
					on: { press: { do: "set", at: "/ui/mine", to: true } },
				},
				secret: {
					type: "Section",
					props: { title: KEPT },
					children: ["secret_text"],
					visible: { $state: "/me/owner", eq: true },
				},
				secret_text: {
					type: "Text",
					props: { text: KEPT },
					visible: { $state: "/ui/mine", eq: true },
				},
				box: {
					type: "Dialog",
					props: { label: "Open the box", title: "The box" },
					children: ["box_text", "box_ask"],
				},
				box_text: { type: "Text", props: { text: "Inside" } },
				box_ask: {
					type: "Button",
					props: acts,
					on: { press: { do: "ask", text: KEPT } },
				},
				go: {
					type: "Button",
					props: { about: "The other page", label: "Go there" },
					on: { press: { do: "page", page: "later" } },
				},
				ask: {
					type: "Button",
					props: acts,
					on: { press: { do: "ask", text: KEPT } },
				},
				task: {
					type: "Button",
					props: acts,
					on: {
						press: {
							do: "task",
							agent: "health",
							title: KEPT,
							text: KEPT,
							reads: [],
						},
					},
				},
				fetch: {
					type: "Button",
					props: acts,
					on: { press: { do: "refresh", source: "watch" } },
				},
				plan: { type: "Schedule", props: { schedule: "daily-recovery" } },
			},
		},
		{
			id: "later",
			name: "Later",
			main: ["fold"],
			side: [],
			els: {
				fold: {
					type: "Fold",
					props: { title: "Folded" },
					children: ["fold_text"],
				},
				fold_text: { type: "Text", props: { text: "Under it" } },
			},
		},
	],
};

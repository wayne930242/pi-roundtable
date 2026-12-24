import type { CheckOptions, SpaceDef } from "../../types.ts";

export const readingHost: CheckOptions = {
	runner: true,
	sources: {
		counter: { name: "Counter", series: { pages: { name: "Pages turned" } } },
	},
	agents: ["librarian"],
	schedules: ["weekly"],
};

/** Every part, press and kind of value at least once, on two pages. */
export const reading: SpaceDef = {
	v: 1,
	kinds: [
		{
			id: "book",
			name: "Book",
			show: "{title} ({pages})",
			flag: { label: "Long", any: [{ f: "pages", op: "gte", v: 600 }] },
			fields: [
				{ id: "title", name: "Title", type: "text" },
				{ id: "done", name: "Read", type: "check", optional: true },
				{
					id: "pages",
					name: "Pages",
					type: "number",
					min: 1,
					max: 3000,
					optional: true,
				},
				{
					id: "minutes",
					name: "Time spent",
					type: "number",
					as: "minutes",
					min: 0,
					step: 5,
					optional: true,
				},
				{
					id: "mood",
					name: "Liked it",
					type: "choice",
					choices: ["no", "somewhat", "very"],
					optional: true,
				},
				{
					id: "shelf",
					name: "Shelf",
					type: "text",
					optional: true,
					retired: true,
				},
			],
		},
		{
			id: "loan",
			name: "Loan",
			show: "{who}",
			retired: true,
			fields: [{ id: "who", name: "To whom", type: "text" }],
		},
	],
	queries: {
		books: { from: "book", pick: "rows", limit: 100 },
		liked: {
			name: "Liked",
			from: "book",
			all: [{ f: "mood", op: "eq", v: "very" }],
			pick: "rows",
		},
		weeks: { from: "book", days: 30, pick: "rows", order: "old", of: "pages" },
		unread: {
			name: "Unread",
			from: "book",
			any: [{ f: "done", op: "eq", v: false }],
			pick: "count",
		},
		turned: { from: "book", pick: "sum", of: "pages" },
		newest: { from: "book", pick: "last" },
		longest: { from: "book", pick: "max", of: "minutes" },
		counted: {
			from: "source:counter.pages",
			onDays: { from: "book", all: [{ f: "title", op: "ne", v: "none" }] },
			days: 7,
			pick: "avg",
			of: "value",
		},
	},
	pages: [
		{
			id: "now",
			name: "Now",
			main: ["top", "tabs", "fold"],
			side: ["left", "filters", "sheet", "about"],
			els: {
				top: {
					type: "Section",
					props: { title: "This year" },
					children: ["nums", "way", "line", "grid"],
				},
				nums: {
					type: "Numbers",
					props: { lead: "turned", rest: ["unread"], refresh: "counter" },
				},
				way: {
					type: "Progress",
					props: {
						label: "Pages",
						value: { $state: "/data/turned/value" },
						max: 5000,
					},
				},
				line: { type: "Divider", props: {} },
				grid: {
					type: "Grid",
					props: { cols: 2 },
					repeat: {
						query: "books",
						where: [
							{ f: "title", op: "has", at: "/ui/word" },
							{ f: "pages", op: "gte", at: "/ui/least" },
							{ f: "mood", op: "eq", at: "/ui/mood", any: "any" },
						],
					},
					children: ["card"],
				},
				card: {
					type: "Stack",
					props: { dir: "down" },
					children: ["card_name", "card_mood", "card_way", "card_note"],
				},
				card_name: {
					type: "Text",
					props: {
						text: {
							// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
							$template: "${/data/books/row/title}, ${/data/books/row/when}",
						},
					},
				},
				card_mood: {
					type: "Badge",
					props: { text: { $state: "/data/books/row/mood" }, tone: "good" },
					visible: { $state: "/data/books/row/mood", ne: "no" },
				},
				card_way: {
					type: "Progress",
					props: { value: { $state: "/data/books/row/pages" }, max: 3000 },
				},
				card_note: {
					type: "Notice",
					props: { text: "A long one", tone: "warn" },
					visible: { $state: "/data/books/row/value", gte: 600 },
				},
				tabs: {
					type: "Tabs",
					props: { names: ["To read", "All"] },
					children: ["list", "table"],
				},
				list: {
					type: "List",
					props: {
						title: "To read",
						query: "books",
						text: "title",
						check: "done",
						add: true,
						where: [{ f: "pages", op: "lte", at: "/ui/least" }],
					},
				},
				table: {
					type: "Table",
					props: {
						queries: ["books", "liked"],
						columns: ["when", "title"],
						where: [{ f: "done", op: "eq", at: "/ui/read", any: false }],
					},
				},
				fold: {
					type: "Fold",
					props: { title: "Over time", open: false },
					children: ["chart"],
				},
				chart: {
					type: "Chart",
					props: { form: "pair", query: "weeks", limit: [600, 120] },
				},
				filters: {
					type: "Stack",
					props: {},
					children: ["word", "least", "mood", "only_long", "only_read"],
				},
				word: {
					type: "TextField",
					props: { label: "Word", at: "/ui/word", hint: "part of a title" },
				},
				least: {
					type: "NumberField",
					props: {
						label: "At least",
						at: "/ui/least",
						min: 0,
						max: 3000,
						unit: "pages",
					},
				},
				mood: {
					type: "Choice",
					props: { label: "Mood", at: "/ui/mood", choices: ["any", "very"] },
				},
				only_long: {
					type: "Toggle",
					props: { label: "Long ones only", at: "/ui/long" },
				},
				only_read: {
					type: "Toggle",
					props: { label: "Read ones only", at: "/ui/read" },
				},
				sheet: {
					type: "Dialog",
					props: { label: "What is this?", title: "About this page" },
					children: ["echo"],
				},
				echo: { type: "Text", props: { text: { $state: "/ui/word" } } },
				left: {
					type: "Notice",
					props: {
						// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
						text: { $template: "${/data/unread/text} still to read" },
					},
					visible: { $state: "/data/unread/value", gt: 0 },
				},
				about: {
					type: "Notice",
					props: { title: "Yours", text: "Only you may change this." },
					visible: { $state: "/me/owner", eq: true },
				},
			},
		},
		{
			id: "more",
			name: "More",
			main: ["wheel", "entry", "plan"],
			side: ["go", "clear", "fetch", "ask", "start"],
			els: {
				wheel: {
					type: "Custom",
					props: {
						title: "Wheel of moods",
						code: "a".repeat(64),
						height: 320,
						reads: ["liked", "newest", "longest", "counted"],
						adds: ["book"],
						changes: ["book"],
					},
				},
				entry: {
					type: "Entry",
					props: { title: "Add a book", kinds: ["book"] },
				},
				plan: { type: "Schedule", props: { schedule: "weekly" } },
				go: {
					type: "Button",
					props: { about: "Back to the shelf", label: "Go" },
					on: { press: { do: "page", page: "now" } },
				},
				clear: {
					type: "Button",
					props: { about: "Show every length again", label: "Clear" },
					on: { press: { do: "set", at: "/ui/long", to: false } },
					visible: { $state: "/ui/long", eq: true },
				},
				fetch: {
					type: "Button",
					props: { about: "The counter's pages", label: "Fetch" },
					on: { press: { do: "refresh", source: "counter" } },
				},
				ask: {
					type: "Button",
					props: { about: "What should I read next?", label: "Ask" },
					on: { press: { do: "ask", text: "What should I read next?" } },
				},
				start: {
					type: "Button",
					props: { about: "Sort the shelf", label: "Start" },
					on: {
						press: {
							do: "task",
							agent: "librarian",
							title: "Sort the shelf",
							text: "Put the books in a sensible order.",
							reads: ["books"],
						},
					},
				},
			},
		},
	],
};

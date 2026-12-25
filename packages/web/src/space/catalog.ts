import { LIMITS } from "./limits.ts";
import type { PartProps, PartType, Press } from "./types.ts";

/**
 * Every part and every press a Space may use, as data. The check (`definition.ts`), the
 * renderer's schemas (`render-spec.ts`) and the Builder's instructions are all made from these
 * tables, so they cannot drift apart. `about` is written for the Builder.
 */

/** What one prop holds. `list` nests; everything else is a single value. */
export type Prop = PropShape & { optional?: true; about?: string };
type PropShape =
	/** Words. `bind`: may be read from the state instead, alone or in a template. */
	| { is: "text"; max: number; bind?: true }
	| { is: "number"; min?: number; max?: number; whole?: true; bind?: true }
	| { is: "flag" }
	| { is: "pick"; of: readonly (string | number)[] }
	| { is: "literal" }
	/** A query that answers one number (`one`) or rows. */
	| { is: "query"; needs?: "one" | "rows" }
	| { is: "kind" }
	/** A field of the kind that the part's `query` reads. */
	| { is: "field"; of: "text" | "check" }
	/** `when`, `kind`, `text`, or a field of any kind in the part's `queries`. */
	| { is: "column" }
	| { is: "page" }
	| { is: "source" }
	| { is: "agent" }
	| { is: "schedule" }
	/** A place under `/ui` that this part or press writes, and the type it writes. */
	| { is: "ui"; holds: "text" | "number" | "check" | "same as `to`" }
	| { is: "hash" }
	/** Conditions on the rows of the part's own `query` or `queries`. */
	| { is: "where" }
	| { is: "list"; of: PropShape; min: number; max: number };

export interface Part<P = Record<string, unknown>> {
	about: string;
	props: { [K in keyof Required<P>]: Prop };
	/** Holds other elements, and needs at least one. */
	holds?: true;
	/** May stand in an element that repeats, or repeat its own children when it holds any. */
	repeats?: true;
	/** Has a control of its own that `on.press` answers, and needs one. */
	presses?: true;
}

const name = { is: "text", max: LIMITS.name } as const;
const title = { ...name, optional: true } as const;
const words = { is: "text", max: LIMITS.text, bind: true } as const;
const tone = {
	is: "pick",
	of: ["plain", "good", "warn", "bad"],
	optional: true,
} as const;
const choices = {
	is: "list",
	of: name,
	min: LIMITS.choices.min,
	max: LIMITS.choices.max,
} as const;

const where = {
	is: "where",
	optional: true,
	about:
		"Leaves out rows by what a field of this page holds: { f, op: eq|lte|gte|has, at: /ui/<name>, any? }. `any` is the choice that means all.",
} as const;

export const PARTS: { readonly [T in PartType]: Part<PartProps[T]> } = {
	Text: {
		about: "A paragraph, or one sentence worked out from queries.",
		props: { title, text: words },
		repeats: true,
	},
	Numbers: {
		about: "One leading number and up to four small ones beside it.",
		props: {
			lead: { is: "query", needs: "one" },
			rest: {
				is: "list",
				of: { is: "query", needs: "one" },
				min: 0,
				max: 4,
			},
			refresh: {
				is: "source",
				optional: true,
				about:
					"Offers to fetch this source again and says how old its copy is.",
			},
		},
	},
	Chart: {
		about:
			"One rows query over time. `pair` draws the first two numbers of a kind, such as a high and a low.",
		props: {
			title,
			form: { is: "pick", of: ["bars", "line", "pair"] },
			query: { is: "query", needs: "rows" },
			ranges: {
				is: "list",
				of: { is: "number", min: 1, max: LIMITS.days, whole: true },
				min: 2,
				max: 4,
				optional: true,
				about:
					"Day counts to choose from. The query's own `days` must be one of them.",
			},
			goal: {
				is: "number",
				optional: true,
				about: "Bars that reach it are marked. For `bars` only.",
			},
			limit: {
				is: "list",
				of: { is: "number" },
				min: 1,
				max: 2,
				optional: true,
				about:
					"A line across, and a mark on every point above it. Two for `pair`, one for `line`.",
			},
		},
	},
	Table: {
		about: "Records in rows. With several queries, a filter above picks one.",
		props: {
			title,
			queries: {
				is: "list",
				of: { is: "query", needs: "rows" },
				min: 1,
				max: 3,
			},
			columns: { is: "list", of: { is: "column" }, min: 1, max: 4 },
			where,
		},
	},
	Entry: {
		about:
			"A form that adds one record. With several kinds, a switch picks one. The only way to type a record in, besides a list.",
		props: {
			title: name,
			kinds: { is: "list", of: { is: "kind" }, min: 1, max: 4 },
		},
	},
	List: {
		about: "Lines to tick off. Ticking changes the record.",
		props: {
			title,
			query: { is: "query", needs: "rows" },
			text: { is: "field", of: "text" },
			check: { is: "field", of: "check" },
			add: {
				is: "flag",
				optional: true,
				about: "A line at the end for a new one.",
			},
			where,
		},
	},
	Button: {
		about: "Says what it is about and does its one press.",
		props: { about: { is: "text", max: LIMITS.text }, label: name },
		presses: true,
	},
	Schedule: {
		about:
			"One of the owner's schedules: when it runs next, how it last went, pause, run now.",
		props: { schedule: { is: "schedule" } },
	},
	Custom: {
		about:
			"Your own HTML, CSS and plain JavaScript in an isolated box, for what no other part shows.",
		props: {
			title: name,
			code: { is: "hash", about: "Never yours to write: leave it out." },
			height: {
				is: "number",
				min: LIMITS.custom.height.min,
				max: LIMITS.custom.height.max,
				whole: true,
				about: "Its height on a phone, in pixels.",
			},
			reads: {
				is: "list",
				of: { is: "query" },
				min: 0,
				max: LIMITS.custom.reads,
				about: "All that it is given to show.",
			},
			adds: {
				is: "list",
				of: { is: "kind" },
				min: 1,
				max: LIMITS.kinds,
				optional: true,
			},
			changes: {
				is: "list",
				of: { is: "kind" },
				min: 1,
				max: LIMITS.kinds,
				optional: true,
			},
		},
	},
	Stack: {
		about: "Puts parts below or beside each other.",
		props: { dir: { is: "pick", of: ["down", "across"], optional: true } },
		holds: true,
		repeats: true,
	},
	Grid: {
		about: "Two or three equal columns; fewer on a phone.",
		props: { cols: { is: "pick", of: [2, 3] } },
		holds: true,
		repeats: true,
	},
	Section: {
		about: "Parts under one heading.",
		props: { title: name },
		holds: true,
		repeats: true,
	},
	Tabs: {
		about: "Shows one child at a time; as many names as children.",
		props: { names: { is: "list", of: name, min: 2, max: 6 } },
		holds: true,
	},
	Fold: {
		about: "Parts that open and close under a heading.",
		props: { title: name, open: { is: "flag", optional: true } },
		holds: true,
	},
	Dialog: {
		about: "A button that opens its children in a sheet.",
		props: { label: name, title: name },
		holds: true,
	},
	Divider: { about: "A thin line.", props: {}, repeats: true },
	Progress: {
		about: "How far a number is on its way to `max`, 100 unless told.",
		props: {
			label: title,
			value: { is: "number", bind: true },
			max: { is: "number", bind: true, optional: true },
		},
		repeats: true,
	},
	Badge: {
		about: "One or two words that stand out.",
		props: { text: words, tone },
		repeats: true,
	},
	Notice: {
		about: "A remark that should not be missed.",
		props: { title, text: words, tone },
		repeats: true,
	},
	TextField: {
		about: "Words for a filter or view of this page; not a record.",
		props: { label: name, at: { is: "ui", holds: "text" }, hint: title },
	},
	NumberField: {
		about: "A number for a filter or view of this page; not a record.",
		props: {
			label: name,
			at: { is: "ui", holds: "number" },
			min: { is: "number", optional: true },
			max: { is: "number", optional: true },
			step: { is: "number", min: 0.0001, optional: true },
			unit: title,
		},
	},
	Choice: {
		about: "One of a few words, for a filter or view of this page.",
		props: { label: name, at: { is: "ui", holds: "text" }, choices },
	},
	Toggle: {
		about: "On or off, for a filter or view of this page.",
		props: { label: name, at: { is: "ui", holds: "check" } },
	},
};

type PressKeys<D extends Press["do"]> = Exclude<
	keyof Extract<Press, { do: D }>,
	"do"
>;
export const PRESSES: {
	readonly [D in Press["do"]]: {
		about: string;
		props: { [K in PressKeys<D>]: Prop };
	};
} = {
	set: {
		about: "Writes a fixed value under `/ui`, for a filter or view.",
		props: { at: { is: "ui", holds: "same as `to`" }, to: { is: "literal" } },
	},
	page: { about: "Goes to another page.", props: { page: { is: "page" } } },
	refresh: {
		about: "Fetches a source's numbers again.",
		props: { source: { is: "source" } },
	},
	ask: {
		about: "Sends this text to the owner's coordinator as his own message.",
		props: { text: { is: "text", max: LIMITS.text } },
	},
	task: {
		about:
			"Starts a task for one of the owner's agents, which may read the named queries.",
		props: {
			agent: { is: "agent" },
			title: name,
			text: { is: "text", max: LIMITS.text },
			reads: { is: "list", of: { is: "query" }, min: 0, max: 6 },
		},
	},
};

/** What `/data/<query>/row/` offers besides the fields; a field cannot take these names. */
export const ROW_KEYS = ["text", "value", "when"] as const;
/** A column's own names, and names every object already answers to. */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
	...ROW_KEYS,
	"kind",
	"row",
	"constructor",
]);
/** The one field of a source's series. */
export const SERIES_FIELD = "value";

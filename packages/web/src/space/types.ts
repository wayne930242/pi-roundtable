/**
 * What a Space is made of. This file and `limits.ts` import nothing, so the server, the page and
 * the frame of a custom part share them freely. `definition.ts` decides which values are valid.
 */

/** `^[a-z][a-z0-9_]{0,31}$`, except the names in `RESERVED_IDS`. */
export type Id = string;
export type Literal = string | number | boolean;

export interface SpaceDef {
	v: 1;
	kinds: Kind[];
	queries: Record<Id, Query>;
	pages: Page[];
}

/** A type of record. */
export interface Kind {
	id: Id;
	name: string;
	fields: Field[];
	/** How one record reads, such as `{systolic}/{diastolic}`; field ids only. */
	show: string;
	/** Marks the records of which any condition holds. */
	flag?: { label: string; any: Cond[] };
	/** Its records are kept and no longer seen. */
	retired?: true;
}

export type FieldType = "number" | "text" | "choice" | "check";
/** `minutes` shows a number of minutes as hours and minutes. */
export type NumberLook = "plain" | "minutes";

export interface Field {
	id: Id;
	name: string;
	type: FieldType;
	/** `unit`, `as`, `min`, `max` and `step` belong to a number, `choices` to a choice. */
	unit?: string;
	as?: NumberLook;
	min?: number;
	max?: number;
	step?: number;
	choices?: string[];
	optional?: true;
	retired?: true;
}

export type CondOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte";
/**
 * `f` is a field; the one field of a source's series is `value`. Order is for numbers alone. A
 * value that was never written meets no condition, except that a check never ticked is false.
 */
export interface Cond {
	f: Id;
	op: CondOp;
	v: Literal;
}

export type SourceRef = `source:${string}.${string}`;
export type QueryPick =
	| "rows"
	| "last"
	| "count"
	| "sum"
	| "avg"
	| "min"
	| "max";

export interface Query {
	/** What its answer is called on the page, such as "Average this month". Without it: the name of its series, field or kind. */
	name?: string;
	from: Id | SourceRef;
	all?: Cond[];
	any?: Cond[];
	/** Counts only the days on which the other one holds. */
	onDays?: { from: Id | SourceRef; all: Cond[] };
	/** Counted back from today in the host's zone. */
	days?: number;
	pick: QueryPick;
	/** For `rows` of a kind with `days`: one read-only row per local day. `limit` counts days.
	 * Missing days are null, except sum/count are zero from the first matching record onward. */
	daily?: Exclude<QueryPick, "rows">;
	/** The number read: required for `sum`, `avg`, `min` and `max`; for `rows` and `last` the first number of the kind unless named. */
	of?: Id;
	/** `order` and `limit` are for `rows`; the newest come first unless told. */
	order?: "new" | "old";
	limit?: number;
}

export interface Page {
	id: Id;
	name: string;
	/** Beside each other on a wide screen, `side` below `main` on a phone. */
	main: Id[];
	side: Id[];
	/** An element's id is its own in the whole Space, not in the page alone: a press names nothing else. */
	els: Record<Id, El>;
}

export interface El {
	type: PartType;
	/** `PartProps[type]`, where a prop that may be bound takes a `Bound` in place of its value. */
	props: Record<string, unknown>;
	children?: Id[];
	visible?: VisibleWhen;
	/** Draws the children once for each row. Not nested. */
	repeat?: { query: Id; where?: Where[] };
	on?: { press?: Press };
}

/**
 * Where a value on the page is read:
 * `/data/<query>/value|text|when`, `/ui/<name>`, and inside a `repeat` over that query
 * `/data/<query>/row/value|text|when|<field>`.
 */
export type StatePath = `/${string}`;
/** `$template` holds paths as `${/data/<query>/text}`. */
export type Bound = { $state: StatePath } | { $template: string };

/**
 * Leaves out rows the page already has, by what the person typed or chose; nothing is sent. The
 * field `f` has to stand in `op` to the value at `at`. `has`: the words are part of the text, in
 * any case. An empty, unset or `any` value leaves nothing out, so `any` names the choice for
 * "all", or for a Toggle the side on which it does not filter.
 */
export interface Where {
	f: Id;
	op: "eq" | "lte" | "gte" | "has";
	at: UiPath;
	any?: string | boolean;
}

/** One comparison. Besides the paths above, `/me/owner` is true for the owner and false for a person it is shared with. */
export type VisibleWhen = { $state: StatePath } & (
	| { eq: Literal }
	| { ne: Literal }
	| { gt: number }
	| { gte: number }
	| { lt: number }
	| { lte: number }
);

export type Press =
	| { do: "set"; at: UiPath; to: Literal }
	| { do: "page"; page: Id }
	| { do: "refresh"; source: Id }
	| { do: "ask"; text: string }
	| { do: "task"; agent: string; title: string; text: string; reads: Id[] };

export type UiPath = `/ui/${string}`;
export type Tone = "plain" | "good" | "warn" | "bad";

/** The props of each part as its component gets them, with every bound value read. A bound value may be missing. */
export interface PartProps {
	Text: { title?: string; text?: string | null };
	Numbers: { lead: Id; rest: Id[]; refresh?: Id };
	/** `ranges` offers other day counts; the query's own `days` is one of them and is shown first. */
	Chart: {
		title?: string;
		form: "bars" | "line" | "pair";
		query: Id;
		ranges?: number[];
		goal?: number;
		/** One line across, or for `pair` one for each of the two numbers. */
		limit?: number[];
	};
	/** A column is `when`, `kind`, `text` or a field. More than one query gives a filter. */
	Table: {
		title?: string;
		queries: Id[];
		columns: string[];
		where?: Where[];
	};
	Entry: { title: string; kinds: Id[] };
	/** `text` and `check` are fields of the query's kind; `add` offers a line for a new one. */
	List: {
		title?: string;
		query: Id;
		text: Id;
		check: Id;
		add?: boolean;
		where?: Where[];
	};
	Button: { about: string; label: string };
	Schedule: { schedule: string };
	Custom: {
		title: string;
		/** The sha256 of its code. */
		code: string;
		height: number;
		reads: Id[];
		adds?: Id[];
		changes?: Id[];
	};
	Stack: { dir?: "down" | "across" };
	Grid: { cols: 2 | 3 };
	Section: { title: string };
	/** The first child is shown under the first name, and so on. */
	Tabs: { names: string[] };
	Fold: { title: string; open?: boolean };
	/** Draws a button with `label`; pressing it opens the children under `title`. */
	Dialog: { label: string; title: string };
	Divider: Record<never, never>;
	Progress: { label?: string; value?: number | null; max?: number | null };
	Badge: { text?: string | null; tone?: Tone };
	Notice: { title?: string; text?: string | null; tone?: Tone };
	/** The fields hold a filter or a view of the page, never a record. */
	TextField: { label: string; at: UiPath; hint?: string };
	NumberField: {
		label: string;
		at: UiPath;
		min?: number;
		max?: number;
		step?: number;
		unit?: string;
	};
	Choice: { label: string; at: UiPath; choices: string[] };
	Toggle: { label: string; at: UiPath };
}
export type PartType = keyof PartProps;

/** The typed values of one record. A missing one was never written. */
export type Vals = Record<Id, Literal>;

export interface QueryRow {
	/** A record's id, or the day of a source or daily query. */
	id: string;
	/** Null for a source or daily query. */
	kind: Id | null;
	/** ISO time; for a source or daily query its day, `YYYY-MM-DD`. */
	at: string;
	/** `at` in words, in the host's zone. */
	when: string;
	/** The record as its kind's `show` writes it, or the number as it reads; no unit. */
	text: string;
	/** The number `Query.of` names. */
	value: number | null;
	vals: Vals;
	/** The kind's flag holds. */
	flag?: true;
	/** Who wrote it, when that was not the owner. */
	by?: string;
	/** Null for a source or daily query, which nobody changes here. */
	version: number | null;
}

/** What the state holds at `/data/<query>`. */
export interface QueryAnswer {
	name: string;
	unit?: string;
	as?: NumberLook;
	/** Today's value for a daily query. Null when there is nothing to work out. */
	value: number | null;
	/** Ready to stand in a sentence, without the unit; a dash when there is nothing. */
	text: string;
	/** The time of the newest record it rests on. */
	at: string | null;
	/** `at` in words; empty without one. */
	when: string;
	/** Empty unless `pick` is `rows`. */
	rows: QueryRow[];
}

/** The state a page is drawn from. Only `/ui` may be written by the page. */
export interface SpaceState {
	data: Record<Id, QueryAnswer>;
	me: { owner: boolean };
	ui: Record<Id, Literal>;
	/** The rows left of each element whose `repeat` has a `where`, by the element's id: `shownOf` in `filter.ts`. */
	shown: Record<Id, QueryRow[]>;
}

export interface SeriesInfo {
	name: string;
	unit?: string;
	as?: NumberLook;
}
export interface SourceInfo {
	name: string;
	series: Record<Id, SeriesInfo>;
}

/** Daily numbers the host reads elsewhere, such as from a watch. */
export interface SpaceSource extends SourceInfo {
	id: Id;
	/**
	 * Maximum days per read, a whole number from 3 to 366. A refresh reads the last three days
	 * first, then fills gaps newest first, pausing 30 seconds between calls. It goes back as far
	 * as the owner's live queries need, at least 14 days. Omit to read up to 366 days at once.
	 */
	days?: number;
	/**
	 * One number a day. Read-only; called for the owner alone, never with a page's words.
	 *
	 * A day or series left out has no number. The host asks again daily, or weekly for batched
	 * days more than a week old. It rechecks provisional numbers after the three open days.
	 * If a series cannot be read, throw even if the others could be. The host keeps the last
	 * good copy and narrows a failed batch on the next refresh. A day refused twice on its own
	 * is marked unavailable and tried again a week later.
	 *
	 * It must heed `signal`: when that is aborted, after 20 seconds or as the host stops, it ends its
	 * own work and settles. Nobody waits for its answer any more, and until it settles the source is
	 * not asked again, for two minutes at most.
	 */
	read(ask: {
		ownerId: string;
		series: Id[];
		/** Days, `YYYY-MM-DD`, both included. */
		from: string;
		to: string;
		signal: AbortSignal;
	}): Promise<Record<Id, { day: string; value: number }[]>>;
}

export interface CheckOptions {
	/** The host has an isolated browser to test custom parts in. Without one only parts already live pass. */
	runner: boolean;
	/** What the host has. A name outside a given list is a fault; without the list it is not looked up. */
	sources?: Record<Id, SourceInfo>;
	agents?: readonly string[];
	schedules?: readonly string[];
	/** Every older version, so that an id from one of them does not come back with another type. */
	past?: readonly SpaceDef[];
}

export interface Fault {
	code: FaultCode;
	/** A JSON pointer into the definition, such as `/pages/0/els/bp/props/lead`. */
	path: string;
	/** One English sentence: what is wrong and what would be right. */
	say: string;
}
export type Checked =
	| { ok: true; def: SpaceDef }
	| { ok: false; faults: Fault[] };

/** Stable: the Builder's repairs and the tests go by them. */
export type FaultCode =
	// The value as a whole
	| "not_a_definition"
	| "too_large"
	| "nested_too_deep"
	| "bad_version"
	// Any place
	| "missing"
	| "unknown_key"
	| "wrong_type"
	| "too_few"
	| "too_many"
	| "too_long"
	| "empty"
	| "bad_text"
	| "out_of_range"
	| "bad_id"
	| "reserved_id"
	| "duplicate"
	// Kinds and queries
	| "bad_show"
	| "field_key"
	| "bad_condition"
	| "unknown_kind"
	| "unknown_field"
	| "unknown_source"
	| "retired"
	| "needs_number"
	| "rows_only"
	// Pages and parts
	| "unknown_part"
	| "unknown_page"
	| "unknown_element"
	| "unknown_query"
	| "unknown_agent"
	| "unknown_schedule"
	| "unknown_path"
	| "unknown_press"
	| "wrong_query"
	| "placed_twice"
	| "not_placed"
	| "cycle"
	| "too_deep"
	| "no_children"
	| "no_press"
	| "bad_repeat"
	| "tab_count"
	| "bad_chart"
	| "bad_path"
	| "path_type"
	| "not_bindable"
	| "read_only"
	| "custom_off"
	// What the renderer could do and a Space may not
	| "loop"
	| "address"
	| "pattern"
	| "style"
	| "computed"
	| "directive"
	| "two_way"
	| "unknown_expression"
	// Old records under a new definition
	| "kind_gone"
	| "field_gone"
	| "field_type"
	| "field_required"
	| "field_narrowed"
	| "field_unit"
	| "id_reused"
	// The renderer refused what the check let through
	| "render";

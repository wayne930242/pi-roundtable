/** How large a Space may be. The check, the Builder's instructions and the page read these numbers from here. */
export const LIMITS = {
	/** The whole definition as JSON, in UTF-8 bytes. */
	defBytes: 128 * 1024,
	/** How deep the JSON itself may nest; a tree of elements is written flat. */
	jsonDepth: 16,
	/** Kinds, and fields of a kind, count those not retired: nothing is ever removed. */
	kinds: 12,
	fields: 8,
	choices: { min: 2, max: 12 },
	queries: 40,
	/** Conditions of a query, and of a `where`. */
	conds: 6,
	/** `Query.days`, counted back from today. */
	days: 366,
	/** `Query.limit`. */
	rows: 400,
	pages: 8,
	elements: 80,
	/** An element of `main` or `side` is at depth 1. */
	depth: 6,
	/** The `limit` of a query that an element repeats over. */
	repeat: 100,
	name: 40,
	text: 600,
	/** Ids the host gives: an agent, a schedule. */
	hostId: 64,
	/** The size of any number in a definition. */
	number: 1e12,
	/** Records of one Space, and one record as JSON. */
	records: 20_000,
	/** Entries of one person it is shared with, in a day of the host's zone; removed ones count. */
	sharedDay: 200,
	/** Not ended, including unused and lapsed invitations. */
	guests: 20,
	recordBytes: 8 * 1024,
	custom: {
		parts: 3,
		codeBytes: 48 * 1024,
		height: { min: 80, max: 900 },
		reads: 6,
	},
	/** Spaces of one owner that are not archived. */
	spaces: 30,
	/** What an owner says to the Builder at once. */
	talk: 2000,
	/** Faults one check reports. */
	faults: 100,
} as const;

/** How often a process looks for what was left undone in the Spaces of its team. A test shortens it. */
export const SWEEP = { ms: 15_000 };

// What undo and its taking back may answer, told from what happened and not from the texts: every row
// has a name of its own here, so it is known which one the knight changed and which one the person.

interface Row {
	id: number;
	text: string;
}
/** One change of some rows, and the rows that only changed their place. */
interface Change {
	rows: Row[];
	moved?: number[];
}
/** What the knight did: the text he turns, and what it is to become. */
interface Told {
	base: Row[];
	goal: Change;
}
/** What is right after one history: the texts that may come out, and whether a clash is right. */
interface Right {
	clash: boolean;
	texts: Row[][];
	/** Any order of these rows may come out as well. */
	order?: boolean;
}

const EMPTY = "- [ ] ";
const TICKED = "- [x] ";
const flipped = (text: string) =>
	text.startsWith(EMPTY)
		? text.replace(EMPTY, TICKED)
		: text.replace(TICKED, EMPTY);
const words = (text: string) => text.replace(TICKED, EMPTY);
const read = (rows: readonly Row[]) => JSON.stringify(rows.map((r) => r.text));
const has = (rows: readonly Row[], one: number | undefined) =>
	rows.some(({ id }) => id === one);

let ids = 1000;
/**
 * Every single change: a row written anew, a box ticked or emptied; and one row or two that stand
 * together put in, taken out or moved.
 */
function changes(
	rows: readonly Row[],
	{ anew, put }: { anew: string; put: readonly string[] },
): Change[] {
	const fresh = put.map((text) => {
		ids += 1;
		return { id: ids, text };
	});
	const all: Change[] = rows.flatMap((row, at) =>
		[anew, flipped(row.text)]
			.filter((text) => text !== row.text)
			.map((text) => ({ rows: rows.with(at, { id: row.id, text }) })),
	);
	for (const size of [1, 2]) {
		for (let at = 0; at <= rows.length; at += 1)
			all.push({ rows: rows.toSpliced(at, 0, ...fresh.slice(0, size)) });
		for (let at = 0; at + size <= rows.length; at += 1) {
			const some = rows.slice(at, at + size);
			const rest = rows.toSpliced(at, size);
			all.push({ rows: rest });
			for (let to = 0; to <= rest.length; to += 1)
				if (to !== at)
					all.push({
						rows: rest.toSpliced(to, 0, ...some),
						moved: some.map(({ id }) => id),
					});
		}
	}
	return all;
}

/** The names of the rows that a change put in, took out, wrote anew or moved. */
function touched(from: readonly Row[], { rows, moved = [] }: Change) {
	const text = new Map(from.map((row) => [row.id, row.text]));
	return new Set([
		...moved,
		...from.filter(({ id }) => !has(rows, id)).map(({ id }) => id),
		...rows.filter((row) => text.get(row.id) !== row.text).map(({ id }) => id),
	]);
}
/** The same rows with every box empty. */
const bare = (rows: readonly Row[]) =>
	rows.map(({ id, text }) => ({ id, text: words(text) }));
/** What some rows say in any of these texts, their boxes aside. */
const said = (which: ReadonlySet<number>, ...texts: (readonly Row[])[]) =>
	new Set(
		texts
			.flat()
			.filter(({ id }) => which.has(id))
			.map(({ text }) => words(text)),
	);

const sorted = (body: string) => body.split("\n").sort().join("\n");

const moved = (now: Change, id: number | undefined) =>
	id !== undefined && !!now.moved?.includes(id);

/** The rows of the goal that are to come to a place, and those they stand between there. */
function coming({ base, goal }: Told) {
	const block = goal.rows.filter(
		({ id }) => !has(base, id) || goal.moved?.includes(id),
	);
	const at = goal.rows.findIndex(({ id }) => id === block[0]?.id);
	return {
		block,
		above: goal.rows[at - 1]?.id,
		below: goal.rows[at + block.length]?.id,
	};
}

/**
 * Whether the person touched what the knight changed: his row, a row that reads the same, or the place
 * of either. One of two neighbours still tells a place, unless another row came between them or the
 * other one was moved; a tick on a neighbour is no change of it. Of two changes the texts do not tell
 * which one a new row beside the knight's comes from, so then either neighbour counts.
 */
function near(told: Told, now: Change, twice: boolean): boolean {
	const sides = (a: boolean, b: boolean) => (twice ? a || b : a && b);
	const { base, goal } = told;
	const its = touched(base, goal);
	const his = touched(base, now);
	const knight = said(its, base, goal.rows);
	const person = said(his, base, now.rows);
	if ([...his].some((id) => its.has(id))) return true;
	if ([...person].some((text) => knight.has(text))) return true;
	const came = (id: number) => !has(base, id) || now.moved?.includes(id);
	const old = now.rows.filter(({ id }) => !came(id));
	// Among the knight's rows, or those that read the same.
	const among = now.rows.some(({ id }, at) => {
		if (!came(id)) return false;
		const is = (row: Row | undefined) => row && knight.has(words(row.text));
		return (
			is(now.rows.slice(0, at).findLast((row) => old.includes(row))) &&
			is(now.rows.slice(at).find((row) => old.includes(row)))
		);
	});
	const went = said(
		touched(bare(base), { ...now, rows: bare(now.rows) }),
		base,
		now.rows,
	);
	const lost = (id: number | undefined) => {
		const row = base.find((one) => one.id === id);
		return row !== undefined && went.has(words(row.text));
	};
	// A row of the knight's with another on either side of it than before.
	const between = base.some(({ id }, at) => {
		const here = now.rows.findIndex((row) => row.id === id);
		const other = (row: Row | undefined, old: Row | undefined) =>
			(row !== undefined && came(row.id)) || lost(old?.id);
		return (
			its.has(id) &&
			sides(
				other(now.rows[here - 1], base[at - 1]),
				other(now.rows[here + 1], base[at + 1]),
			)
		);
	});
	if (between) return true;
	const { block, above, below } = coming(told);
	if (among || !block.length) return among;
	if (moved(now, above) || moved(now, below)) return true;
	if (sides(lost(above), lost(below))) return true;
	const place = (id: number | undefined) =>
		now.rows.findIndex((row) => row.id === id);
	const top = place(above);
	const bottom = below === undefined ? now.rows.length : place(below);
	return now.rows.some(
		({ id }, at) =>
			came(id) &&
			(lost(above) ? at === bottom - 1 : at > top) &&
			(lost(below) ? at === top + 1 : at < bottom),
	);
}

/** What is right where `base` is to become the goal again and the person has changed it to `now`. */
function right(told: Told, now: Change, twice: boolean): Right {
	const { base, goal } = told;
	// Where rows changed their place, a second change can leave open which of them stayed.
	const open = twice && !!now.moved?.length;
	const clash = open || near(told, now, twice);
	const is = (rows: readonly Row[], one: number) =>
		rows.find(({ id }) => id === one);
	const its = [...touched(base, goal)].filter((id) => has(base, id));
	const gone = its.filter((id) => !has(now.rows, id));
	const anew = its.filter(
		(id) => has(goal.rows, id) && !goal.moved?.includes(id),
	);
	// Words that both changed are nobody's to choose between.
	const both = its.some((id) => {
		const row = is(now.rows, id);
		return row !== undefined && row.text !== is(base, id)?.text;
	});
	if (both || anew.some((id) => gone.includes(id))) return { clash, texts: [] };
	const { block, above, below } = coming(told);
	const comes = block.filter(({ id }) => !gone.includes(id));
	const rest = now.rows
		.filter(({ id }) => anew.includes(id) || !its.includes(id))
		.map((row) => (anew.includes(row.id) && is(goal.rows, row.id)) || row);
	if (!comes.length) return { clash, texts: [rest] };
	// Of two neighbours that the person took apart, the line went with the one above.
	const text = (id: number | undefined) =>
		id !== undefined && is(base, id)?.text;
	// Beside a row that reads like its own end, it stands on either side of that one.
	const either =
		text(above) === block.at(-1)?.text || text(below) === block[0]?.text;
	const apart = !either && (moved(now, above) || moved(now, below));
	const texts = [...rest, undefined].flatMap((_, to) =>
		rest[to - 1]?.id === above || (!apart && rest[to]?.id === below)
			? [rest.toSpliced(to, 0, ...comes)]
			: [],
	);
	// Where he put it himself it may stay.
	if (now.moved?.some((id) => goal.moved?.includes(id))) texts.push(now.rows);
	return { clash, texts };
}

interface Case {
	now: string;
	/** The person changed nothing near what the knight changed, so there is an answer. */
	elsewhere: boolean;
	/** Whether an answer to it is right: the text that came out, or the words offered at a clash. */
	judge(answer: { body?: string; earlier?: string }): boolean;
}

/** What one more change of the person can make of a change. */
function more(one: Change): Change[] {
	const { rows, moved = [] } = one;
	const next = changes(rows, { anew: "Also", put: ["Also", "Too"] });
	return next.map((change) => ({
		rows: change.rows,
		moved: [...moved, ...(change.moved ?? [])],
	}));
}

/**
 * Every text the person can have made of the knight's by one change, or by two, with the judge of the answer.
 * The page has only the texts, and some read as more than one history: rows that read the same, two
 * rows that changed places, or a change already taken back beside one more change of the person. Then
 * what is right after any of them is right.
 */
function cases(
	told: readonly Told[],
	{ text, twice }: { text: (rows: string[]) => string; twice: boolean },
) {
	const his = { anew: "Mine", put: ["Mine", "Ours"] };
	const since = (rows: readonly Row[]) => {
		const first = [{ rows: [...rows] }, ...changes(rows, his)];
		return twice ? first.flatMap((one) => [one, ...more(one)]) : first;
	};
	const found = new Map<string, Right[]>();
	const add = (rows: readonly Row[], one: Right) =>
		found.set(read(rows), [...(found.get(read(rows)) ?? []), one]);
	for (const one of told)
		for (const now of since(one.base)) add(now.rows, right(one, now, twice));
	for (const { goal } of told) {
		add(goal.rows, { clash: false, texts: [goal.rows] });
		// Rows that both moved also read as two moves of the person with the knight's still there.
		for (const { rows, moved } of since(goal.rows))
			add(rows, { clash: true, texts: [rows], order: !!(goal.moved && moved) });
	}
	const written = (rows: readonly Row[]) => text(rows.map((row) => row.text));
	/** The words of the goal that the knight had changed. */
	const old = told.map(({ base, goal }) => {
		const its = touched(base, goal);
		return goal.rows.filter(({ id }) => its.has(id)).map((row) => row.text);
	});
	const goals = new Set(told.map(({ goal }) => read(goal.rows)));
	return [...found].map(([name, all]): Case => {
		const clash = !goals.has(name) && all.some((one) => one.clash);
		return {
			now: text(JSON.parse(name)),
			elsewhere: !clash,
			judge({ body, earlier = "" }) {
				if (body !== undefined)
					return all.some(({ texts, order }) =>
						texts.some(
							(rows) =>
								written(rows) === body ||
								(order && sorted(written(rows)) === sorted(body)),
						),
					);
				const offered = earlier.split("\n").filter(Boolean);
				return (
					clash &&
					old.some(
						(lines) =>
							lines.toSorted().join("\n") === offered.toSorted().join("\n"),
					)
				);
			},
		};
	});
}

/** The knight's changes of some rows, those that read the same together, to be undone or put back. */
function deeds(
	way: "undo" | "redo",
	old: readonly Row[],
	knight: { anew: string; put: string[] },
): Told[][] {
	const all = new Map<string, Told[]>();
	for (const change of changes(old, knight)) {
		const name = read(change.rows);
		if (name === read(old)) continue;
		const told: Told =
			way === "undo"
				? { base: change.rows, goal: { ...change, rows: [...old] } }
				: { base: [...old], goal: change };
		all.set(name, [...(all.get(name) ?? []), told]);
	}
	return [...all.values()];
}

const SHAPES = {
	paragraphs: (rows: string[]) => rows.join("\n\n"),
	"paragraphs and a last line break": (rows: string[]) =>
		`${rows.join("\n\n")}\n`,
	lines: (rows: string[]) => rows.join("\n"),
};
/** Rows, and the ones the knight puts among them. */
const NOTES: [string[], string[]][] = [
	[
		["A", "B", "C", "D"],
		["K", "L"],
	],
	[
		["- [ ] Milk", "- [ ] Milk"],
		["- [ ] Milk", "- [ ] Milk"],
	],
	[
		["Tea", "Milk", "Tea"],
		["Tea", "K"],
	],
	[
		["- [ ] Egg", "---", "- [x] Ink"],
		["---", "K"],
	],
	[
		["A", "```", "code", "```"],
		["K", "```"],
	],
	[["# Food", "- Milk", "- Eggs", "# Tools", "- Nails"], ["- Glue"]],
];
/** Those that the person changes twice, line by line. */
const TWICE: [string[], string[]][] = [
	[["A", "B", "C"], ["K"]],
	[["# Food", "- [ ] Milk", "# Tools", "- [ ] Nails"], ["- [ ] Eggs"]],
];

/** Each change a knight can make of a note, with what the person can have made of it since. */
export function tables(way: "undo" | "redo") {
	const once = Object.values(SHAPES).flatMap((text) =>
		NOTES.map((note) => ({ note, text, twice: false })),
	);
	const all = TWICE.map((note) => ({ note, text: SHAPES.lines, twice: true }));
	return [...once, ...all].flatMap(({ note: [rows, put], text, twice }) =>
		deeds(
			way,
			rows.map((one, id) => ({ id, text: one })),
			{ anew: "New", put },
		).flatMap((told) =>
			told.slice(0, 1).map(({ base, goal }) => {
				const [from = "", to = ""] = [base, goal.rows].map((all) =>
					text(all.map((row) => row.text)),
				);
				return { base: from, goal: to, all: cases(told, { text, twice }) };
			}),
		),
	);
}

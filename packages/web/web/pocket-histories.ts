// What undo and its taking back may answer, told from what happened and not from the texts: every row
// has a name of its own here, so it is known which one the knight changed and which one the person.

interface Row {
	id: number;
	text: string;
}
/** One change of some rows, and the row that only changed its place. */
interface Change {
	rows: Row[];
	moved?: number;
}
/** What is right after one history: some texts, or none and a word why not. */
interface Right {
	clash: boolean;
	texts: Row[][];
}

const rowsOf = (texts: readonly string[]): Row[] =>
	texts.map((text, id) => ({ id, text }));
const EMPTY = "- [ ] ";
const TICKED = "- [x] ";
const words = ({ text }: Row) => text.replace(TICKED, EMPTY);
const read = (rows: readonly Row[]) => JSON.stringify(rows.map((r) => r.text));
const ticks = (rows: readonly Row[]) =>
	rows.filter(({ text }) => text.startsWith(TICKED)).length;

let ids = 1000;
/** Every single change: a row written anew, put in, taken out, moved, or its box ticked. */
function changes(
	rows: readonly Row[],
	{ anew, put = anew }: { anew: string; put?: string },
	ticking = true,
): Change[] {
	ids += 1;
	const fresh = { id: ids, text: put };
	return [
		...rows.map(({ id }, at) => ({ rows: rows.with(at, { id, text: anew }) })),
		...[...rows, fresh].map((_, at) => ({
			rows: rows.toSpliced(at, 0, fresh),
		})),
		...rows.map((_, at) => ({ rows: rows.toSpliced(at, 1) })),
		...rows.flatMap((row, at) =>
			rows.flatMap((_, to) =>
				to === at
					? []
					: [
							{
								rows: rows.toSpliced(at, 1).toSpliced(to, 0, row),
								moved: row.id,
							},
						],
			),
		),
		...rows.flatMap(({ id, text }, at) =>
			ticking && text.startsWith(EMPTY)
				? [{ rows: rows.with(at, { id, text: text.replace(EMPTY, TICKED) }) }]
				: [],
		),
	];
}

/** `row` put in `rows` beside one of those it stands between in `goal`; anywhere when both are gone. */
function placed(rows: readonly Row[], row: Row, goal: readonly Row[]): Row[][] {
	const at = goal.findIndex(({ id }) => id === row.id);
	const [above, below] = [goal[at - 1]?.id, goal[at + 1]?.id];
	const all = [...rows, row].map((_, to) => ({
		rows: rows.toSpliced(to, 0, row),
		beside: rows[to - 1]?.id === above || rows[to]?.id === below,
	}));
	const near = all.filter(({ beside }) => beside);
	return (near.length ? near : all).map((one) => one.rows);
}

/** What is right where `base` is to become `goal` again and the person has changed `base` to `now`. */
function right(
	base: readonly Row[],
	goal: Change,
	now: readonly Row[],
	his: ReadonlySet<number | undefined>,
): Right {
	const same = { clash: false, texts: [[...now]] };
	const rest = (one: number) => now.filter(({ id }) => id !== one);
	const mine = (one: number) => now.find(({ id }) => id === one);
	const goes = base.find(({ id }) => goal.rows.every((row) => row.id !== id));
	const comes = goal.rows.find(({ id }) => base.every((row) => row.id !== id));
	const anew = goal.rows.find(({ id, text }) =>
		base.some((row) => row.id === id && row.text !== text),
	);
	const changed = goes ?? anew;
	if (changed) {
		const row = mine(changed.id);
		const was = base.find(({ id }) => id === changed.id);
		if (!row && goes) return same;
		// He wrote on the paragraph the knight changed, or took it out.
		if (!row || !was || words(row) !== words(was))
			return { clash: true, texts: [] };
		return {
			clash: false,
			texts: [
				goes ? rest(goes.id) : now.map((one) => (one === row ? changed : one)),
			],
		};
	}
	if (comes) return { clash: false, texts: placed(now, comes, goal.rows) };
	const row = goal.moved === undefined ? undefined : mine(goal.moved);
	if (!row) return same;
	const back = placed(rest(row.id), row, goal.rows);
	// Where he put it himself it may stay.
	return { clash: false, texts: his.has(row.id) ? [...back, [...now]] : back };
}

/** What the knight did: the text he turns, and what it is to become. */
interface Told {
	base: Row[];
	goal: Change;
}
interface Case {
	now: string;
	/** Whether an answer to it is right. */
	judge(kind: string, body: string): boolean;
}

/**
 * Every text the person can have made of the knight's by one change, with the judge of the answer.
 * The page has only the texts, and some read as more than one history. Then what is right after any
 * of them is right, which allows two answers in these cases:
 * - Rows that read the same: nobody can tell which one the knight put there or the person changed.
 * - Two rows that changed places: either is the one that was moved.
 * - A row in the place of the knight's: his was written anew, or it had been taken back already, the
 *   word on that got lost, and the person then put in a row of his own.
 * - Once it had been taken back, one change more can read as two changes of the knight's text, such as
 *   his row and the one beside it made into one. Two count only where one does not explain the text.
 * Of answers that are right otherwise, one that keeps more of the ticks is.
 */
function cases(
	told: readonly Told[],
	text: (rows: string[]) => string,
): Case[] {
	const his = { anew: "Mine" };
	const once = told.map(({ base, goal }) => ({
		base,
		goal,
		all: [{ rows: base } as Change, ...changes(base, his)],
	}));
	const found = new Map<string, Right[]>();
	const add = (rows: readonly Row[], one: Right) =>
		found.set(read(rows), [...(found.get(read(rows)) ?? []), one]);
	for (const { base, goal, all } of once)
		for (const { rows, moved } of all)
			add(rows, right(base, goal, rows, new Set([moved])));
	const direct = new Set(found.keys());
	for (const { goal } of told)
		for (const { rows } of [goal, ...changes(goal.rows, his)])
			add(rows, { clash: false, texts: [rows] });

	/** What two changes of the knight's text explain; most answers never ask. */
	let twice: Map<string, Right[]> | undefined;
	const byTwo = () => {
		const all = new Map<string, Right[]>();
		for (const { base, goal, all: ones } of once)
			for (const one of ones)
				for (const two of changes(one.rows, his)) {
					const name = read(two.rows);
					if (direct.has(name) || !found.has(name)) continue;
					const moved = new Set([one.moved, two.moved]);
					all.set(name, [
						...(all.get(name) ?? []),
						right(base, goal, two.rows, moved),
					]);
				}
		return all;
	};
	const allows = (all: readonly Right[], kind: string, body: string) => {
		if (kind === "clash") return all.some(({ clash }) => clash);
		const texts = all.flatMap((one) => one.texts);
		const most = Math.max(...texts.map(ticks));
		return texts
			.filter((rows) => ticks(rows) === most)
			.some((rows) => text(rows.map((row) => row.text)) === body);
	};
	return [...found].map(([name, all]) => {
		const now = text(JSON.parse(name));
		return {
			now,
			judge(kind, body) {
				if (kind === "clash" ? body !== now : kind !== "done") return false;
				if (allows(all, kind, body)) return true;
				twice ??= byTwo();
				return allows(twice.get(name) ?? [], kind, body);
			},
		};
	});
}

/** The knight's changes of some rows, those that read the same together, to be undone or put back. */
function deeds(
	way: "undo" | "redo",
	old: readonly Row[],
	put: string,
): Told[][] {
	const all = new Map<string, Told[]>();
	for (const change of changes(old, { anew: "K", put }, false)) {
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
/** Rows, and the one the knight puts among them. */
const NOTES: [string[], string][] = [
	[["A", "B", "C", "D"], "K"],
	[["- [ ] Milk", "- [ ] Milk"], "- [ ] Milk"],
	[["Tea", "Milk", "Tea"], "Tea"],
];

/** Each change a knight can make of a note, with what the person can have made of it since. */
export function tables(way: "undo" | "redo") {
	return Object.values(SHAPES).flatMap((text) =>
		NOTES.flatMap(([rows, word]) =>
			deeds(way, rowsOf(rows), word).flatMap((told) =>
				told.slice(0, 1).map(({ base, goal }) => {
					const [from, to] = [base, goal.rows].map((all) =>
						text(all.map((row) => row.text)),
					);
					const [before, after] = way === "undo" ? [to, from] : [from, to];
					return { before, after, all: cases(told, text) };
				}),
			),
		),
	);
}

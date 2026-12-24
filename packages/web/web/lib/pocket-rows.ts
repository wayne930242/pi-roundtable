import { CHECK, fenced } from "../../src/pocket/preview.ts";
import { type Hunk, runsOf } from "./pocket-merge.ts";

// One change of a text, turned round while the person went on with the text. It is written only where
// each of its rows and the place of each is known without doubt; anything else is a clash, which
// writes nothing. A blank line is no row: it belongs to the two rows it stands between.
//
// A known limit: a short row of the knight's that the person moved and wrote on can share no word with
// what it was, as one sign put into a line of three without spaces leaves no pair of signs. It then
// counts as taken out, and the undo as done.

/** A body with every box empty, but for those in a fenced block, which are words like any other. */
export function unticked(body: string): string {
	const lines = body.split("\n");
	const inFence = fenced(lines);
	return lines
		.map((line, at) => (inFence[at] ? line : line.replace(CHECK, "$1[ ]$3")))
		.join("\n");
}

/** The text of a row, its box and spaces aside. */
const textIn = (line: string) =>
	line.replace(CHECK, "$1$3").replace(/\s+/g, "");

/** A line that says something. */
interface Row {
	raw: string;
	/** The blank lines above it, each with its line break. */
	above: string;
}
interface Text {
	rows: Row[];
	/** The blank lines below the last row, or all of a text without rows. */
	end: string;
}

function textOf(body: string): Text {
	const rows: Row[] = [];
	let above = "";
	for (const raw of body.split("\n"))
		if (raw.trim()) {
			rows.push({ raw, above });
			above = "";
		} else above += `${raw}\n`;
	// The last line has no break after it.
	const end = rows.length ? above && `\n${above.slice(0, -1)}` : body;
	return { rows, end };
}

/** The steps that one press may still take; past them there is no answer. */
export interface Work {
	left: number;
}
export const newWork = (): Work => ({ left: 10_000_000 });
/** `runsOf` compares no more pairs of lines than this, and takes more for one change. */
const MOST = 1_000_000;

function spend(work: Work, steps: number): boolean {
	if (steps > work.left) return false;
	work.left -= steps;
	return true;
}

const raws = ({ rows }: Text, from = 0, to = rows.length) =>
	rows.slice(from, to).map(({ raw }) => raw);

/** What changed between two texts, row for row where as many came as went; nothing for too long a text. */
function changed(a: Text, b: Text, work: Work): Hunk[] | undefined {
	const runs = runsOf(raws(a), raws(b));
	const old = (runs.at(-1)?.to ?? 0) - (runs[0]?.from ?? 0);
	const made = old + b.rows.length - a.rows.length;
	if (old * made > MOST) return undefined;
	if (!spend(work, a.rows.length + b.rows.length + 2 * old * made))
		return undefined;
	return runs
		.flatMap((run) => boxesOf(raws(a, run.from, run.to), run))
		.flatMap((run) =>
			run.lines.length === run.to - run.from
				? run.lines.map((line, n) => ({
						from: run.from + n,
						to: run.from + n + 1,
						lines: [line],
					}))
				: [run],
		);
}

/** A change of these rows, apart from the ones in it that only had their box changed. */
function boxesOf(rows: readonly string[], { from, lines }: Hunk): Hunk[] {
	const found: Hunk[] = [];
	let at = 0;
	let next = 0;
	const known = (until: number) => {
		for (; at < until; at += 1, next += 1)
			if (rows[at] !== lines[next])
				found.push({
					from: from + at,
					to: from + at + 1,
					lines: lines.slice(next, next + 1),
				});
	};
	for (const run of runsOf(rows.map(textIn), lines.map(textIn))) {
		known(run.from);
		const end = next + run.lines.length;
		found.push({
			from: from + at,
			to: from + run.to,
			lines: lines.slice(next, end),
		});
		at = run.to;
		next = end;
	}
	known(rows.length);
	return found;
}

/** A change, with the rows it may as well be laid over: beside rows that read the same nobody can tell. */
interface Slide extends Hunk {
	low: number;
	high: number;
}

function slides(text: Text, hunks: readonly Hunk[]): Slide[] {
	return hunks.map((hunk, n) => {
		const { from, to, lines } = hunk;
		let [low, high] = [from, to];
		if (from < to && lines.length) return { ...hunk, low, high };
		const run = lines.length ? lines : raws(text, from, to);
		const top = hunks[n - 1]?.to ?? 0;
		const bottom = hunks[n + 1]?.from ?? text.rows.length;
		const row = (at: number, step: number) =>
			run[((step % run.length) + run.length) % run.length] ===
			text.rows[at]?.raw;
		while (low > top && row(low - 1, low - 1 - from)) low -= 1;
		while (high < bottom && row(high, high - to)) high += 1;
		return { ...hunk, low, high };
	});
}

/** Where the person changed something. */
function marks(text: Text, hunks: readonly Slide[]) {
	const rows = new Set<number>();
	/** Between which rows he put others in, by the lower one. */
	const gaps = new Set<number>();
	/** The rows without those that only had their box changed, which still tell a place. */
	const words = new Set<number>();
	/** Those of them that stand somewhere else now, with what went together with them. */
	const moved = new Set<number>();
	const made = new Set(hunks.flatMap(({ lines }) => lines.map(textIn)));
	for (const { from, to, low, high, lines } of hunks) {
		const even = lines.length === to - from;
		const old = raws(text, low, high).map(textIn);
		const box = even && old.every((one, at) => one === textIn(lines[at] ?? ""));
		const away = old.some((one) => made.has(one));
		for (let at = low; at < high; at += 1) {
			rows.add(at);
			if (box) continue;
			words.add(at);
			if (away) moved.add(at);
		}
		if (lines.length && !even)
			for (let at = low; at <= high; at += 1) gaps.add(at);
	}
	return { rows, gaps, words, moved };
}

type Marks = ReturnType<typeof marks>;

/** Whether a change can be made: nobody touched its rows, and one side of them still tells the place. */
function free(
	{ low, high }: Slide,
	{ rows, gaps, words, moved }: Marks,
): boolean {
	for (let at = low; at < high; at += 1) if (rows.has(at)) return false;
	const [first, last] = low === high ? [low, high] : [low + 1, high - 1];
	for (let at = first; at <= last; at += 1) if (gaps.has(at)) return false;
	// Rows that come back may have had their place with a row beside them that stands elsewhere now.
	if (low === high && (moved.has(low - 1) || moved.has(high))) return false;
	return !(words.has(low - 1) && words.has(high));
}

/** The rows that stay while both sides of them changed: another that reads the same may be the one. */
const loose = (text: Text, { rows, gaps, words }: Marks): Set<string> =>
	new Set(
		raws(text)
			.filter(
				(_, at) =>
					!rows.has(at) &&
					(words.has(at - 1) || gaps.has(at)) &&
					(words.has(at + 1) || gaps.has(at + 1)),
			)
			.map(textIn),
	);

const same = (a: Hunk, b: Hunk) =>
	a.from === b.from &&
	a.to === b.to &&
	a.lines.length === b.lines.length &&
	a.lines.every((line, at) => line === b.lines[at]);

/** What a row says. */
interface Said {
	text: string;
	words: Set<string>;
}
const HAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;

function saidBy(line: string): Said {
	const plain = line.replace(CHECK, "$1$3").toLowerCase();
	const words = new Set(plain.replace(HAN, " ").match(/[\p{L}\p{M}\p{N}]+/gu));
	// These are written without spaces, so two signs that follow each other stand for a word.
	for (const run of plain.match(HAN) ?? []) {
		const signs = [...run];
		if (signs.length === 1) words.add(run);
		for (let at = 1; at < signs.length; at += 1)
			words.add(`${signs[at - 1]}${signs[at]}`);
	}
	return { text: textIn(line), words };
}

/** Whether most words of one of them are in the other. */
function alike({ words: a }: Said, { words: b }: Said): boolean {
	const [few, many] = a.size < b.size ? [a, b] : [b, a];
	let both = 0;
	for (const word of few) if (many.has(word)) both += 1;
	return both * 2 > few.size;
}

/** A row of the text that comes out, and which one it is in each of the three. */
interface Item {
	raw: string;
	now?: number;
	base?: number;
	goal?: number;
}

/**
 * `now`, which the person made of `base`, with the change from `base` to `goal` in it; nothing where
 * that is not known to be right.
 */
export function turnText(
	base: string,
	now: string,
	goal: string,
	work = newWork(),
): string | undefined {
	if (now === goal || now === base) return goal;
	const [was, is, will] = [textOf(base), textOf(now), textOf(goal)];
	const its = changed(was, will, work);
	const his = changed(was, is, work);
	if (!its || !his) return undefined;

	// Each row of the person's text and of the goal, by the row of the base that it is.
	const nows = placesOf(was, his);
	const goals = placesOf(was, its);
	const over = slides(was, his);
	const touched = marks(was, over);
	const unsure = loose(was, touched);
	const others = over.map((hunk) => ({
		hunk,
		old: raws(was, hunk.from, hunk.to).map(saidBy),
		made: hunk.lines.map(saidBy),
		/** The person's change is one of the knight's, turned round already. */
		stands: its.some((one) => same(one, hunk)),
	}));

	/** Whether a row the person put in, took out or changed all around may be one the knight changed. */
	const doubted = (hunk: Hunk, stands: boolean): boolean => {
		const { from, to, lines } = hunk;
		const knights = raws(was, from, to).map(saidBy);
		const back = lines.map(saidBy);
		const rows = [...knights, ...back];
		if (rows.some(({ text }) => unsure.has(text))) return true;
		// A row that stands untouched is that row; one that is not here may be another in other words. The
		// row it comes back for is here, and is it as well where they are alike.
		const even = lines.length === to - from;
		const alone = back.filter((row, n) => {
			const here = even ? knights[n] : undefined;
			return !here || !alike(here, row);
		});
		const away = new Set(stands ? rows : alone);
		return others.some((other) => {
			if (same(other.hunk, hunk)) return false;
			const { old, made } = other;
			// One row for one is known to be that row, written on.
			const own = old.length === made.length ? old[0] : undefined;
			return rows.some((row) => {
				if (!spend(work, (old.length + made.length) * (row.words.size + 1)))
					return true;
				if ([...old, ...made].some(({ text }) => text === row.text))
					return true;
				if (!away.has(row)) return false;
				return (
					(made.some((one) => alike(one, row)) && !(own && alike(own, row))) ||
					(other.stands && old.some((one) => alike(one, row)))
				);
			});
		});
	};

	/**
	 * Whether a row that the person changed may stand elsewhere in other words, or one that went with it:
	 * it is like a row he put there, and like none in its own place.
	 */
	const strayed = (at: number): boolean =>
		others.some((one) => {
			if (at < one.hunk.low || at >= one.hunk.high) return false;
			return one.old.some((row) => {
				const like = ({ made }: { made: readonly Said[] }) =>
					made.some((other) => alike(other, row));
				if (!spend(work, is.rows.length * (row.words.size + 1))) return true;
				return !like(one) && others.some(like);
			});
		});

	const items = is.rows.map(({ raw }, at): Item => ({ raw, now: at }));
	for (const [at, to] of nows) {
		const item = items[to];
		if (item) Object.assign(item, { base: at, goal: goals.get(at) });
	}
	const list = [...items];
	// From the last to the first, so that the places of the others stay.
	let shift = will.rows.length - was.rows.length;
	for (const hunk of slides(was, its).reverse()) {
		const { from, to, lines } = hunk;
		shift -= lines.length - (to - from);
		const start = from + shift;
		const stands = over.some((one) => same(one, hunk));
		if (!(stands || free(hunk, touched)) || doubted(hunk, stands))
			return undefined;
		if (stands) continue;
		// Rows that come back may have had their place with a row beside them that stands elsewhere now.
		if (hunk.low === hunk.high && (strayed(from - 1) || strayed(from)))
			return undefined;
		// Under the row above, unless it is that one the person changed.
		const above = touched.words.has(from - 1) ? undefined : nows.get(from - 1);
		let at = nows.get(from) ?? list.length;
		if (from === to && above !== undefined) at = above + 1;
		else if (to === 0) at = 0;
		const made = lines.map((raw, n): Item => {
			const old = lines.length === to - from ? items[at + n] : undefined;
			return { ...old, raw, goal: start + n };
		});
		list.splice(at, to - from, ...made);
	}

	const rows = list.map(
		(item, n) => gap(list[n - 1] ?? START, item, { was, is, will }) + item.raw,
	);
	return rows.join("\n") + (is.end === was.end ? will.end : is.end);
}

/**
 * The rows of a text that these changes, one after the other, took away or changed, as they were
 * before the first; none where they only put rows in. Between two changes others may have written.
 */
export function rowsBefore(
	changes: readonly { before: string; after: string }[],
): string {
	const first = textOf(changes[0]?.before ?? "");
	const work = newWork();
	const cut = new Set<number>();
	/** The rows of the first text that are left, by where they stand. */
	let left = new Map(first.rows.map((_, at) => [at, at]));
	let last = first;
	for (const { before, after } of changes) {
		const [from, to] = [textOf(before), textOf(after)];
		const since = changed(last, from, work);
		const its = changed(from, to, work);
		// All of a text that is too long to tell.
		if (!since || !its) return some(first, new Set(first.rows.keys()));
		left = moveTo(placesOf(last, since), left);
		for (const hunk of its)
			for (let at = hunk.from; at < hunk.to; at += 1) {
				const one = left.get(at);
				if (one !== undefined) cut.add(one);
			}
		left = moveTo(placesOf(from, its), left);
		last = to;
	}
	return some(first, cut);
}

/** What is held by a row, by where that row went; dropped with a row that is gone. */
const moveTo = (
	places: ReadonlyMap<number, number>,
	held: ReadonlyMap<number, number>,
) =>
	new Map(
		[...held].flatMap(([at, one]): [number, number][] => {
			const to = places.get(at);
			return to === undefined ? [] : [[to, one]];
		}),
	);

/** Where the rows of a text stand once it is changed; none for a row that is gone. */
function placesOf({ rows }: Text, hunks: readonly Hunk[]) {
	const places = new Map<number, number>();
	let next = 0;
	let shift = 0;
	for (const { from, to, lines } of hunks) {
		for (; next < from; next += 1) places.set(next, next + shift);
		if (lines.length === to - from) places.set(from, from + shift);
		next = to;
		shift += lines.length - (to - from);
	}
	for (; next < rows.length; next += 1) places.set(next, next + shift);
	return places;
}

/** Some rows of a text, with the blank lines between those that stand together. */
const some = ({ rows }: Text, which: ReadonlySet<number>): string =>
	[...which]
		.sort((a, b) => a - b)
		.map((at, n) => {
			const { above = "", raw = "" } = rows[at] ?? {};
			return n && which.has(at - 1) ? above + raw : raw;
		})
		.join("\n");

/** What stands above the first row. */
const START: Item = { raw: "", now: -1, base: -1, goal: -1 };

/** The blank lines between two rows: the person's, unless only the knight changed them. */
function gap(
	x: Item,
	y: Item,
	{ was, is, will }: { was: Text; is: Text; will: Text },
): string {
	const next = (one: "now" | "base" | "goal") =>
		x[one] !== undefined && y[one] === x[one] + 1;
	const above = ({ rows }: Text, at: number | undefined) =>
		rows[at ?? -1]?.above;
	const ours = above(is, y.now);
	const theirs = above(will, y.goal);
	if (next("now")) {
		const same = next("base") && next("goal") && above(was, y.base) === ours;
		return (same ? theirs : ours) ?? "";
	}
	if (next("goal")) return theirs ?? "";
	if (x === START) return is.rows[0]?.above ?? "";
	// They never stood together: as far apart as one of them stood from another row.
	const below = (text: Text, at: number | undefined) =>
		at === undefined ? undefined : above(text, at + 1);
	return (
		(y.now ? ours : undefined) ??
		(y.goal ? theirs : undefined) ??
		below(is, x.now) ??
		below(will, x.goal) ??
		"\n"
	);
}

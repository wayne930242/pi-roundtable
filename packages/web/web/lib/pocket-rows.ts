import { CHECK, fenced } from "../../src/pocket/preview.ts";
import { type Hunk, runsOf } from "./pocket-merge.ts";

// One change of a text, turned round while the person went on with the text. It is written only where
// each of its rows and the place of each is known without doubt; anything else is a clash, which
// writes nothing. A blank line is no row: it belongs to the two rows it stands between.

/** A body with every box empty, but for those in a fenced block, which are words like any other. */
export function unticked(body: string): string {
	const lines = body.split("\n");
	const inFence = fenced(lines);
	return lines
		.map((line, at) => (inFence[at] ? line : line.replace(CHECK, "$1[ ]$3")))
		.join("\n");
}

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
	if (!spend(work, a.rows.length + b.rows.length + old * made))
		return undefined;
	return runs.flatMap((run) =>
		run.lines.length === run.to - run.from
			? run.lines.map((line, n) => ({
					from: run.from + n,
					to: run.from + n + 1,
					lines: [line],
				}))
			: [run],
	);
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

/** Where the person changed something: which rows, and between which he put others in, by the lower one. */
function marks(hunks: readonly Slide[]) {
	const rows = new Set<number>();
	const gaps = new Set<number>();
	for (const { from, to, low, high, lines } of hunks) {
		for (let at = low; at < high; at += 1) rows.add(at);
		if (lines.length && lines.length !== to - from)
			for (let at = low; at <= high; at += 1) gaps.add(at);
	}
	return { rows, gaps };
}

type Marks = ReturnType<typeof marks>;

/** Whether a change can be made: nobody touched its rows, and one side of them still tells the place. */
function free({ low, high }: Slide, { rows, gaps }: Marks, size: number) {
	for (let at = low; at < high; at += 1) if (rows.has(at)) return false;
	const [first, last] = low === high ? [low, high] : [low + 1, high - 1];
	for (let at = first; at <= last; at += 1) if (gaps.has(at)) return false;
	// Whatever came beyond them, the first row and the last are known by their own words.
	return low === 0 || high === size || !(rows.has(low - 1) && rows.has(high));
}

/** The rows that stay while both sides of them changed: another that reads the same may be the one. */
const loose = (text: Text, { rows, gaps }: Marks): Set<string> =>
	new Set(
		raws(text)
			.filter(
				(_, at) =>
					!rows.has(at) &&
					(rows.has(at - 1) || gaps.has(at)) &&
					(rows.has(at + 1) || gaps.has(at + 1)),
			)
			.map((raw) => saidBy(raw).text),
	);

const same = (a: Hunk, b: Hunk) =>
	a.from === b.from &&
	a.to === b.to &&
	a.lines.length === b.lines.length &&
	a.lines.every((line, at) => line === b.lines[at]);

/** What a row says, its box and spaces aside. */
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
	return { text: line.replace(CHECK, "$1$3").replace(/\s+/g, ""), words };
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
 * `now`, which the person made of `base`, with the change from `base` to `goal` in it. Without a
 * `body` that is not known to be right, and `earlier` is what `goal` has where it is in doubt.
 */
export function turnText(
	base: string,
	now: string,
	goal: string,
	work = newWork(),
): { body?: string; earlier?: string } {
	if (now === goal || now === base) return { body: goal };
	const [was, is, will] = [textOf(base), textOf(now), textOf(goal)];
	const its = changed(was, will, work);
	const his = changed(was, is, work);
	if (!its) return { earlier: some(will, new Set(will.rows.keys())) };

	// Each row of the person's text and of the goal, by the row of the base that it is.
	const nows = placesOf(was, his ?? []);
	const goals = placesOf(was, its);
	const over = slides(was, his ?? []);
	const touched = marks(over);
	const unsure = loose(was, touched);
	const others = over.map((hunk) => ({
		hunk,
		old: raws(was, hunk.from, hunk.to).map(saidBy),
		made: hunk.lines.map(saidBy),
	}));

	/** Whether a row the person put in, took out or changed all around may be one the knight changed. */
	const doubted = (hunk: Hunk): boolean => {
		const rows = [...raws(was, hunk.from, hunk.to), ...hunk.lines].map(saidBy);
		if (rows.some(({ text }) => unsure.has(text))) return true;
		return others.some((other) => {
			if (same(other.hunk, hunk)) return false;
			const { old, made } = other;
			// One row for one is known to be that row, written on.
			const own = old.length === made.length ? old[0] : undefined;
			return rows.some((row) => {
				if (!spend(work, (old.length + made.length) * (row.words.size + 1)))
					return true;
				return (
					[...old, ...made].some(({ text }) => text === row.text) ||
					made.some((one) => alike(one, row) && !(own && alike(one, own)))
				);
			});
		});
	};

	const items = is.rows.map(({ raw }, at): Item => ({ raw, now: at }));
	for (const [at, to] of nows) {
		const item = items[to];
		if (item) Object.assign(item, { base: at, goal: goals.get(at) });
	}
	const list = [...items];
	const torn = new Set<number>();
	const lost = new Set<string>();
	const came = new Map<number, string>();
	let clash = false;
	// From the last to the first, so that the places of the others stay.
	let shift = will.rows.length - was.rows.length;
	for (const hunk of slides(was, its).reverse()) {
		const { from, to, lines } = hunk;
		shift -= lines.length - (to - from);
		const start = from + shift;
		for (const [n, line] of lines.entries()) came.set(start + n, line);
		const stands = over.some((one) => same(one, hunk));
		const can = his && (stands || free(hunk, touched, was.rows.length));
		if (!can || doubted(hunk)) {
			clash = true;
			for (const n of lines.keys()) torn.add(start + n);
			for (const raw of raws(was, from, to)) lost.add(raw);
			continue;
		}
		if (stands) continue;
		// Under the row above, unless it is that one the person changed.
		const above = touched.rows.has(from - 1) ? undefined : nows.get(from - 1);
		let at = nows.get(from) ?? list.length;
		if (from === to && above !== undefined) at = above + 1;
		else if (to === 0) at = 0;
		const made = lines.map((raw, n): Item => {
			const old = lines.length === to - from ? items[at + n] : undefined;
			return { ...old, raw, goal: start + n };
		});
		list.splice(at, to - from, ...made);
	}
	// A row that is only to move is in doubt at both its places.
	for (const [at, raw] of came) if (lost.has(raw)) torn.add(at);
	if (clash) return { earlier: some(will, torn) };

	const rows = list.map(
		(item, n) => gap(list[n - 1] ?? START, item, { was, is, will }) + item.raw,
	);
	return {
		body: rows.join("\n") + (is.end === was.end ? will.end : is.end),
	};
}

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

import { CHECK, fenced } from "../../src/pocket/preview.ts";
import { type Hunk, runsOf } from "./pocket-merge.ts";

// One change of a text, turned round while the person went on with the text. `mergeText` compares
// places; here every row is followed to where it stands now, so that the change is taken from the rows
// it was made of, and all else stays as the person has it. A blank line is no row: it belongs to the
// two rows it stands between.

/** A line that says something. */
interface Row {
	raw: string;
	/** The line with an empty box, for a tick is no change of its words. */
	line: string;
	/** What stands in its box; nothing for a line without one. */
	mark: string | undefined;
	/** The blank lines above it, each with its line break. */
	above: string;
}
interface Text {
	rows: Row[];
	/** The blank lines below the last row, or all of a text without rows. */
	end: string;
}

const box = (line: string, mark: string) =>
	line.replace(CHECK, (_all, lead, _mark, gap) =>
		[lead, `[${mark}]`, gap].join(""),
	);

function ticked(body: string): Omit<Row, "above">[] {
	const lines = body.split("\n");
	const inFence = fenced(lines);
	return lines.map((raw, at) => {
		const mark = inFence[at] ? undefined : CHECK.exec(raw)?.[2];
		return { raw, mark, line: mark === undefined ? raw : box(raw, " ") };
	});
}

/** A body with every box empty. */
export const unticked = (body: string): string =>
	ticked(body)
		.map(({ line }) => line)
		.join("\n");

function textOf(body: string): Text {
	const rows: Row[] = [];
	let blank: string[] = [];
	for (const line of ticked(body)) {
		if (line.raw.trim()) {
			rows.push({ ...line, above: blank.map((one) => `${one}\n`).join("") });
			blank = [];
		} else blank.push(line.raw);
	}
	return {
		rows,
		end: rows.length ? blank.map((one) => `\n${one}`).join("") : body,
	};
}

/**
 * What became of a row in another text: it stands among the same rows, it stands elsewhere, it was
 * written anew, or it is gone. `lost`: the text does not say which of the last two.
 */
interface Fate {
	how: "kept" | "moved" | "reworded" | "gone" | "lost";
	/** Where it stands there. */
	at?: number;
	/** The rows that may be what became of a lost one. */
	among?: number[];
}
/** The rows from `from` to `to` that are gone or written anew, and those that came in their place. */
interface Run {
	from: number;
	to: number;
	old: number[];
	made: number[];
}
interface Fit {
	fates: Fate[];
	/** The rows of the other text that are none of this one's. */
	fresh: Set<number>;
	runs: Run[];
}

/** A line of marks alone, such as a fence or a rule. Two of them are not known as one that was moved. */
const BARE = /^[\s`~*_=|:+>#[\]-]*$/;
const span = (from: number, to: number) =>
	Array.from({ length: to - from }, (_, n) => from + n);
const linesOf = ({ rows }: Text) => rows.map(({ line }) => line);

function fit(a: string[], b: string[], hunks: Hunk[] = runsOf(a, b)): Fit {
	const fates: Fate[] = a.map(() => ({ how: "gone" }));
	const fresh = new Set(b.keys());
	const stands = (how: "kept" | "moved", at: number, to: number) => {
		fates[at] = { how, at: to };
		fresh.delete(to);
	};
	let next = 0;
	let shift = 0;
	const places = hunks.map(({ from, to, lines }) => {
		for (; next < from; next += 1) stands("kept", next, next + shift);
		next = to;
		const start = from + shift;
		shift += lines.length - (to - from);
		return { from, to, start, end: start + lines.length };
	});
	for (; next < a.length; next += 1) stands("kept", next, next + shift);

	const gone = (at: number) => fates[at]?.how === "gone";
	const same = new Map<string, number[]>();
	for (const at of fresh) {
		const line = b[at] ?? "";
		const all = same.get(line);
		if (all) all.push(at);
		else same.set(line, [at]);
	}
	for (const at of a.keys()) {
		if (!gone(at)) continue;
		let best = 0;
		let to = 0;
		for (const one of same.get(a[at] ?? "") ?? []) {
			let long = 0;
			while (
				gone(at + long) &&
				fresh.has(one + long) &&
				a[at + long] === b[one + long]
			)
				long += 1;
			if (long > best) [best, to] = [long, one];
		}
		const bare = a.slice(at, at + best).every((line) => BARE.test(line));
		for (let n = 0; n < best; n += 1)
			if (bare) fates[at + n] = { how: "lost" };
			else stands("moved", at + n, to + n);
	}

	const runs = places.map(({ from, to, start, end }) => {
		const old = span(from, to).filter((at) => fates[at]?.at === undefined);
		const made = span(start, end).filter((at) => fresh.has(at));
		for (const [n, at] of old.entries())
			if (old.length === made.length)
				fates[at] = { how: "reworded", at: made[n] };
			else if (made.length) fates[at] = { how: "lost", among: made };
		return { from, to, old, made };
	});
	return { fates, fresh, runs };
}

/**
 * Beside rows that read the same, one that was put in can be any of them. Each hunk that only takes
 * rows out is laid where that costs the person least.
 */
function slid(
	hunks: readonly Hunk[],
	lines: readonly string[],
	cost: (at: number) => number,
): Hunk[] {
	const all: Hunk[] = [];
	for (const [n, hunk] of hunks.entries()) {
		const size = hunk.to - hunk.from;
		const price = (from: number) =>
			span(from, from + size).reduce((sum, at) => sum + cost(at), 0);
		let { from } = hunk;
		if (!hunk.lines.length) {
			let low = from;
			let high = from;
			const [top, bottom] = [all.at(-1)?.to ?? 0, hunks[n + 1]?.from];
			while (low > top && lines[low - 1] === lines[low - 1 + size]) low -= 1;
			while (
				high + size < (bottom ?? lines.length) &&
				lines[high] === lines[high + size]
			)
				high += 1;
			for (const at of span(low, high + 1))
				if (price(at) < price(from)) from = at;
		}
		all.push({ ...hunk, from, to: from + size });
	}
	return all;
}

/** A row of the text that comes out, and which one it is in each of the three. */
interface Item {
	raw: string;
	now?: number;
	base?: number;
	goal?: number;
	/** The person moved it, so it does not say where another belongs. */
	loose?: boolean;
}

/**
 * `now`, which the person made of `base`, with the change from `base` to `goal` in it. Without a
 * `body` he wrote on a paragraph that is to change, and `earlier` is what `goal` has there.
 *
 * A row that is to go is taken out where it stands now, and is no matter once it is gone. One that is
 * to come is put beside its neighbours, unless he put it there again himself. One that is to read
 * otherwise has to stand as it was. One that is to move stays where he moved it since.
 */
export function turnText(
	base: string,
	now: string,
	goal: string,
): { body?: string; earlier?: string } {
	const [was, is, will] = [textOf(base), textOf(now), textOf(goal)];
	const lines = linesOf(was);
	const his = fit(lines, linesOf(is));
	const items = is.rows.map(({ raw }, at): Item => ({ raw, now: at }));
	const list = [...items];
	/** The item that each row of the goal is, once it has its place. */
	const placed: (Item | undefined)[] = [];
	const waiting = new Map<number, Item>();
	/** The rows of the goal that cannot take the place of what he wrote. */
	const torn = new Set<number>();
	let refused = false;

	const itemOf = (at: number): Item | undefined =>
		items[his.fates[at]?.at ?? -1];
	/** The item of a row that still reads as it did. */
	const standing = (at: number) =>
		his.fates[at]?.how === "reworded" ? undefined : itemOf(at);
	const boxed = (at: number) =>
		is.rows[his.fates[at]?.at ?? -1]?.mark !== was.rows[at]?.mark;
	for (const [at, { how }] of his.fates.entries()) {
		const item = itemOf(at);
		if (item) Object.assign(item, { base: at, loose: how === "moved" });
	}
	const its = fit(
		lines,
		linesOf(will),
		slid(runsOf(lines, linesOf(will)), lines, (at) =>
			standing(at) ? (boxed(at) ? 2 : 1) : 0,
		),
	);

	// The rows both texts have, with their ticks.
	for (const [at, { how, at: to }] of its.fates.entries()) {
		if (to === undefined || how === "reworded") continue;
		const fate = his.fates[at];
		const item = itemOf(at);
		const [mark, other] = [was.rows[at]?.mark, will.rows[to]?.mark];
		if (mark !== undefined && other !== undefined && mark !== other) {
			const left = (one: number) => is.rows[one]?.mark === mark;
			if (item && standing(at)) {
				if (!boxed(at)) item.raw = box(item.raw, other);
			} else if (
				(fate?.at === undefined ? (fate?.among ?? []) : [fate.at]).some(left)
			)
				torn.add(to);
		}
		if (!item) continue;
		item.goal = to;
		if (how === "moved" && !item.loose) waiting.set(to, item);
		else placed[to] = item;
	}

	// The rows that go, and those that come.
	const used = new Set<number>();
	const reads = (at: number, to: number) =>
		his.fresh.has(at) &&
		!used.has(at) &&
		is.rows[at]?.line === will.rows[to]?.line;
	const back = fit(linesOf(will), linesOf(is)).fates;
	/** The rows he put in again himself: in their place, or all of them together elsewhere. */
	const again = ({ from, to, old, made }: Run, gone: boolean) => {
		const kept = ({ how }: Fate) => how === "kept";
		let at = (his.fates.slice(0, from).findLast(kept)?.at ?? -1) + 1;
		const end = his.fates.slice(to).find(kept)?.at ?? is.rows.length;
		const here = made.map((one) => {
			const found = span(at, end).find((row) => reads(row, one));
			if (found !== undefined) at = found + 1;
			// With the knight's row gone, one that stands as it did in the goal is not another moved there.
			const instead = gone && old.length > 0 && back[one]?.how === "kept";
			return found ?? (instead ? back[one]?.at : undefined);
		});
		const bare = made.every((one) => BARE.test(will.rows[one]?.raw ?? ""));
		if (!gone || bare || !here.includes(undefined)) return here;
		const start = is.rows.findIndex((_, row) =>
			made.every((one, n) => reads(row + n, one)),
		);
		if (start < 0) return here;
		for (const n of made.keys())
			Object.assign(items[start + n] ?? {}, { loose: true });
		return made.map((_, n) => start + n);
	};
	const alone = (run: Run): Run[] =>
		run.old.length === run.made.length
			? run.old.map((at, n) => ({
					...run,
					old: [at],
					made: run.made.slice(n, n + 1),
				}))
			: [run];
	for (const run of its.runs.flatMap(alone)) {
		const { old, made } = run;
		const out = old.flatMap((at) => standing(at) ?? []);
		const there = again(run, !out.length);
		const kept = made.length
			? out.length === old.length || !there.includes(undefined)
			: !old.some((at) => /reworded|lost/.test(his.fates[at]?.how ?? ""));
		if (!kept) {
			refused = true;
			for (const to of made) torn.add(to);
			continue;
		}
		const [first] = out;
		for (const [n, to] of made.entries()) {
			const found = there[n];
			const mine = found === undefined ? undefined : items[found];
			if (found !== undefined) used.add(found);
			const raw = will.rows[to]?.raw ?? "";
			if (mine) {
				mine.goal ??= to;
				placed[to] = mine;
			} else if (first) {
				// One for one, it also has the place of the other among the blank lines.
				const { now, base, loose } = first;
				const place = old.length === made.length ? { now, base } : {};
				const item: Item = { ...place, loose, raw, goal: to };
				list.splice(list.indexOf(first), 0, item);
				placed[to] = item;
			} else waiting.set(to, { raw, goal: to });
		}
		// Once his words are there again, a row that reads the same as one that is gone is not the knight's.
		const others = (line: string | undefined) =>
			made.length > 0 &&
			!there.includes(undefined) &&
			lines.some((one, at) => one === line && !standing(at));
		for (const item of out)
			if (!others(lines[item.base ?? -1])) list.splice(list.indexOf(item), 1);
	}
	if (refused || torn.size) return { earlier: some(will, torn) };

	/** The nearest row above or below in the goal that says where one belongs. */
	const beside = (to: number, step: 1 | -1) => {
		for (let at = to + step; at >= 0 && at < will.rows.length; at += step) {
			const item = placed[at];
			if (item && !item.loose) return { item, far: Math.abs(at - to) };
		}
		return undefined;
	};
	for (const [to, item] of [...waiting].sort(([a], [b]) => a - b)) {
		const [above, below] = [beside(to, -1), beside(to, 1)];
		const at = list.indexOf(item);
		const next = (step: 1 | -1) => {
			const there = placed[to + step];
			return there !== undefined && list[at + step] === there;
		};
		const top = above ? list.indexOf(above.item) : -1;
		const bottom = below ? list.indexOf(below.item) : list.length;
		placed[to] = item;
		if (at >= 0 && (next(-1) || next(1))) continue;
		if (at > top && at < bottom) continue;
		if (at >= 0) list.splice(at, 1);
		const under = above && !(below && below.far < above.far);
		list.splice(
			under
				? list.indexOf(above.item) + 1
				: below
					? list.indexOf(below.item)
					: list.length,
			0,
			item,
		);
	}

	const rows = list.map(
		(item, n) => gap(list[n - 1] ?? START, item, { was, is, will }) + item.raw,
	);
	return {
		body: rows.join("\n") + (is.end === was.end ? will.end : is.end),
	};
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

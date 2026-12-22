import type { PocketNote } from "../../src/api-types.ts";

/** What a person writes on a note; the rest of it is the server's. */
export type Words = Pick<PocketNote, "title" | "body" | "color" | "pinned">;

/** `base[from, to)` became `lines`. */
interface Hunk {
	from: number;
	to: number;
	lines: string[];
}

/** Above this many pairs of lines the changed middle counts as one change. */
const MOST = 1_000_000;

function hunks(base: readonly string[], next: readonly string[]): Hunk[] {
	const shorter = Math.min(base.length, next.length);
	let head = 0;
	while (head < shorter && base[head] === next[head]) head += 1;
	let tail = 0;
	while (tail < shorter - head && base.at(-1 - tail) === next.at(-1 - tail))
		tail += 1;
	const a = base.slice(head, base.length - tail);
	const b = next.slice(head, next.length - tail);
	const whole = { from: head, to: base.length - tail, lines: b };
	if (!a.length && !b.length) return [];
	if (!a.length || !b.length || a.length * b.length > MOST)
		return paired(whole);
	// The longest run of lines both have, counted from the end.
	const width = b.length + 1;
	const common = new Uint32Array((a.length + 1) * width);
	const at = (i: number, j: number) => common[i * width + j] ?? 0;
	for (let i = a.length - 1; i >= 0; i -= 1)
		for (let j = b.length - 1; j >= 0; j -= 1)
			common[i * width + j] =
				a[i] === b[j]
					? at(i + 1, j + 1) + 1
					: Math.max(at(i + 1, j), at(i, j + 1));
	const found: Hunk[] = [];
	let open: Hunk | undefined;
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			open = undefined;
			i += 1;
			j += 1;
			continue;
		}
		if (!open) {
			open = { from: head + i, to: head + i, lines: [] };
			found.push(open);
		}
		if (j < b.length && (i === a.length || at(i, j + 1) >= at(i + 1, j))) {
			open.lines.push(b[j] ?? "");
			j += 1;
		} else {
			i += 1;
			open.to = head + i;
		}
	}
	return found.flatMap(paired);
}

/** As many lines for as many: each paragraph was changed on its own. */
const paired = (hunk: Hunk): Hunk[] =>
	hunk.lines.length === hunk.to - hunk.from
		? hunk.lines.map((line, n) => ({
				from: hunk.from + n,
				to: hunk.from + n + 1,
				lines: [line],
			}))
		: [hunk];

const put = (hunk: Hunk) => hunk.from === hunk.to;
const inside = (at: number, hunk: Hunk) => hunk.from < at && at < hunk.to;

function overlap(a: Hunk, b: Hunk): boolean {
	if (put(a)) return put(b) ? a.from === b.from : inside(a.from, b);
	return put(b) ? inside(b.from, a) : a.from < b.to && b.from < a.to;
}

const starts = (long: readonly string[], short: readonly string[]) =>
	short.every((line, at) => line === long[at]);
/** Lines put in at one place by both; those that carry on from the other's are not put in twice. */
const both = (a: Hunk, b: Hunk) =>
	starts(b.lines, a.lines) ? b.lines : [...b.lines, ...a.lines];

/** Two edits of one text as one, or nothing where both changed the same paragraph. */
export function mergeText(
	base: string,
	ours: string,
	theirs: string,
): string | undefined {
	if (ours === theirs || theirs === base) return ours;
	if (ours === base) return theirs;
	const lines = base.split("\n");
	const mine = hunks(lines, ours.split("\n"));
	const other = hunks(lines, theirs.split("\n"));
	const merged: string[] = [];
	let at = 0;
	while (mine.length || other.length) {
		const [a] = mine;
		const [b] = other;
		let next: Hunk;
		if (a && b && overlap(a, b)) {
			const same =
				a.from === b.from &&
				a.to === b.to &&
				a.lines.join("\n") === b.lines.join("\n");
			// Lines both put in at one place stand one after the other: neither took anything away.
			if (!same && !(put(a) && put(b))) return undefined;
			next = same || starts(a.lines, b.lines) ? a : { ...a, lines: both(a, b) };
			mine.shift();
			other.shift();
		} else if (
			a &&
			(!b || a.from < b.from || (a.from === b.from && a.to <= b.to))
		) {
			next = a;
			mine.shift();
		} else if (b) {
			next = b;
			other.shift();
		} else break;
		merged.push(...lines.slice(at, next.from), ...next.lines);
		at = next.to;
	}
	return [...merged, ...lines.slice(at)].join("\n");
}

const pick = <T>(base: T, ours: T, theirs: T): T =>
	ours === base ? theirs : ours;

/** The words of a note with what both sides changed, or nothing where a text was changed twice. */
export function mergeWords(
	base: Words,
	ours: Words,
	theirs: Words,
): Words | undefined {
	const body = mergeText(base.body, ours.body, theirs.body);
	if (
		body === undefined ||
		(ours.title !== base.title &&
			theirs.title !== base.title &&
			ours.title !== theirs.title)
	)
		return undefined;
	return {
		title: pick(base.title, ours.title, theirs.title),
		body,
		color: pick(base.color, ours.color, theirs.color),
		pinned: pick(base.pinned, ours.pinned, theirs.pinned),
	};
}

/** Where a caret at `at` in `old` stands in `next`: among the same words, wherever they went. */
export function moveCaret(old: string, next: string, at: number): number {
	const lines = old.split("\n");
	const now = next.split("\n");
	let line = 0;
	let column = at;
	while (line < lines.length - 1 && column > (lines[line]?.length ?? 0)) {
		column -= (lines[line]?.length ?? 0) + 1;
		line += 1;
	}
	let to = line;
	for (const hunk of hunks(lines, now)) {
		if (hunk.from > line || (!put(hunk) && hunk.to > line)) {
			if (hunk.from > line) break;
			// The caret's own line was changed.
			const start = to - (line - hunk.from);
			const same = Math.min(line - hunk.from, hunk.lines.length - 1);
			if (same < 0) return ends(now, start - 1);
			column = along(lines[line] ?? "", hunk.lines[same] ?? "", column);
			to = start + same;
			break;
		}
		to += hunk.lines.length - (hunk.to - hunk.from);
	}
	return ends(now, to - 1) + (to > 0 ? 1 : 0) + column;
}
/** The end of a line, counted from the start of the text. */
const ends = (lines: readonly string[], line: number) =>
	lines.slice(0, line + 1).join("\n").length;
/** The same place in a line that was changed before or after it. */
function along(old: string, next: string, at: number): number {
	const shorter = Math.min(old.length, next.length);
	let head = 0;
	while (head < shorter && old[head] === next[head]) head += 1;
	if (at <= head && at < old.length) return at;
	let tail = 0;
	while (tail < shorter - head && old.at(-1 - tail) === next.at(-1 - tail))
		tail += 1;
	return next.length - Math.min(old.length - at, tail);
}

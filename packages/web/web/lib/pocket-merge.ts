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

const alike = (a: Hunk, b: Hunk) =>
	a.from === b.from &&
	a.to === b.to &&
	a.lines.join("\n") === b.lines.join("\n");
/** Both changed the same lines, and not alike. Lines both put in at one place stand one after the other: neither took anything away. */
const torn = (a: Hunk, b: Hunk) =>
	overlap(a, b) && !alike(a, b) && !(put(a) && put(b));

/** What changed between two texts: the lines that went and those that came, which stand at line `at` of the new one. */
export function changesBetween(
	base: string,
	next: string,
): { at: number; cut: string[]; put: string[] }[] {
	const lines = base.split("\n");
	let shift = 0;
	return hunks(lines, next.split("\n")).map(({ from, to, lines: now }) => {
		const at = from + shift;
		shift += now.length - (to - from);
		return { at, cut: lines.slice(from, to), put: now };
	});
}

/** The lines of `theirs` that stand where `ours` changed the same ones of `base`. */
export function clashing(base: string, ours: string, theirs: string): number[] {
	const lines = base.split("\n");
	const mine = hunks(lines, ours.split("\n"));
	let shift = 0;
	return hunks(lines, theirs.split("\n")).flatMap((hunk) => {
		const at = hunk.from + shift;
		shift += hunk.lines.length - (hunk.to - hunk.from);
		return mine.some((one) => torn(one, hunk))
			? hunk.lines.map((_line, n) => at + n)
			: [];
	});
}

/**
 * Whether anything of what `other` changed of `base` may stand in `one`. Beside lines that were put
 * in, any change may hold them; beside others, one that has a line of theirs does.
 */
export function touched(base: string, one: string, other: string): boolean {
	const lines = base.split("\n");
	const mine = hunks(lines, one.split("\n"));
	return hunks(lines, other.split("\n")).some((theirs) =>
		mine.some((hunk) => {
			if (hunk.from > theirs.to || theirs.from > hunk.to) return false;
			return (
				put(theirs) ||
				overlap(hunk, theirs) ||
				hunk.lines.some((line) => theirs.lines.includes(line))
			);
		}),
	);
}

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
			if (torn(a, b)) return undefined;
			next =
				alike(a, b) || starts(a.lines, b.lines)
					? a
					: { ...a, lines: both(a, b) };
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

/** Where each line of `old`, and the end after its last one, stands in `next`; none for a line that is gone. */
export function linesAfter(old: string, next: string): (number | undefined)[] {
	const lines = old.split("\n");
	const to: (number | undefined)[] = [];
	let shift = 0;
	for (const { from, to: until, lines: now } of hunks(
		lines,
		next.split("\n"),
	)) {
		while (to.length < from) to.push(to.length + shift);
		// What is put in at the very end stands where the end was.
		if (from === lines.length) break;
		while (to.length < until)
			to.push(to.length - from < now.length ? to.length + shift : undefined);
		shift += now.length - (until - from);
	}
	while (to.length <= lines.length) to.push(to.length + shift);
	return to;
}

/** Where a caret at `at` in `old` stands in `next`: among the same words, wherever they went. */
export function moveCaret(old: string, next: string, at: number): number {
	const before = old.slice(0, at).split("\n");
	const line = before.length - 1;
	const now = next.split("\n");
	const start = (one: number) =>
		now.slice(0, one).reduce((sum, text) => sum + text.length + 1, 0);
	const places = linesAfter(old, next);
	const to = places[line];
	if (to !== undefined)
		return (
			start(to) +
			along(
				old.split("\n")[line] ?? "",
				now[to] ?? "",
				before[line]?.length ?? 0,
			)
		);
	// Its line is gone: the end of the one above.
	const above = places.slice(0, line).findLast((one) => one !== undefined);
	return above === undefined ? 0 : start(above) + (now[above]?.length ?? 0);
}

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

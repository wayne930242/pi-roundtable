import type {
	PocketAct,
	PocketActChange,
	PocketSettled,
	PocketSettleInput,
} from "../../src/api-types.ts";
import { CHECK, fenced } from "../../src/pocket/preview.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import type { PocketBook } from "./pocket-book.ts";
import { sameWords, wordsOf } from "./pocket-held.ts";
import {
	clashing,
	linesAfter,
	mergeWords,
	touched,
	type Words,
} from "./pocket-merge.ts";
import type { Paper } from "./pocket-paper.ts";
import { OutOfReach } from "./pocket-server.ts";

// Taking back what a knight did with a note, and putting it there again. Both are edits of the
// person, made through the notebook like any other, so they go by the words that stand in it now,
// those that were not sent yet included.

/** How it went. `choose`: the note waits for a choice between two texts, which comes first. */
export type Outcome =
	| { kind: "done" }
	| { kind: "choose" }
	| { kind: "clash"; earlier: Earlier };
/** What stood where the person wrote something else since; none of it for a paragraph the knight added. */
export interface Earlier {
	title?: string;
	body?: string;
}

/** An answer of the server, or the word that it could not be asked. */
const asked = <T>(answer: Promise<T>): Promise<T> =>
	answer.catch((error: unknown) => {
		throw error instanceof ApiFailure ? error : new OutOfReach();
	});

const texts = new WeakMap<PocketBook, Map<string, Promise<PocketActChange>>>();

/** What an act changed, as it was and as the knight left it. It never changes, so it is asked for once. */
export function changeOf(
	book: PocketBook,
	id: string,
): Promise<PocketActChange> {
	const held = texts.get(book) ?? new Map<string, Promise<PocketActChange>>();
	texts.set(book, held);
	const change =
		held.get(id) ??
		asked(book.server.ask<PocketActChange>(`pocket/acts/${id}`));
	held.set(id, change);
	change.catch(() => held.delete(id));
	return change;
}

type Way = "undo" | "redo";
type Note = Words & Pick<Paper, "archived">;
/** What was done here with some acts of a note. */
interface Done {
	way: Way;
	/** What the person had said of each act before. */
	settled: ReadonlyMap<string, PocketAct["settled"]>;
	/** The note before it and after it. */
	was: Note;
	left: Note;
}
/**
 * The acts that were undone or put back here while the server has not kept the person's word on it.
 * The same press again finds it done: by the text alone, a line the person wrote where the knight's
 * was taken away reads like the knight's line written anew.
 */
const unkept = new WeakMap<PocketBook, Map<string, Done>>();
function unkeptOf(book: PocketBook): Map<string, Done> {
	const found = unkept.get(book) ?? new Map<string, Done>();
	unkept.set(book, found);
	return found;
}

function remember(book: PocketBook, note: string, done: Done): void {
	const all = unkeptOf(book);
	for (const id of done.settled.keys()) all.set(id, done);
	const stop = book.subscribe(() => {
		const held = [...done.settled.keys()].filter((id) => all.get(id) === done);
		// Of two texts the person may choose the one it was not done in.
		const torn = book.paper(note)?.state === "clash";
		if (torn) for (const id of held) all.delete(id);
		if (torn || !held.length) stop();
	});
}

/** Forgets what was done here with acts that the server has another word on by now, such as another page's. */
export function heard(book: PocketBook, acts: readonly PocketAct[]): void {
	const all = unkeptOf(book);
	for (const { id, settled } of acts) {
		const done = all.get(id);
		if (done && done.settled.get(id) !== settled) all.delete(id);
	}
}

/** Whether what was done stands in the note as it is now: nobody has turned it round again. */
function stands({ was, left }: Done, now: Note): boolean {
	const kept = (["title", "color", "pinned", "archived"] as const).every(
		(field) => was[field] === left[field] || now[field] !== was[field],
	);
	const shifts = shiftsOf(was.body, left.body);
	return (
		kept &&
		(was.body === left.body ||
			now.body === left.body ||
			(shifts.length > 0 && turned(shifts, now.body, now.body)))
	);
}

/** Keeps the person's word on some acts; the acts as they are after it. */
export async function settle(
	book: PocketBook,
	ids: string[],
	as: PocketSettleInput["as"],
): Promise<PocketAct[]> {
	const { acts } = await asked(
		book.server.ask<PocketSettled>("pocket/acts/settle", {
			method: "POST",
			body: { ids, as } satisfies PocketSettleInput,
		}),
	);
	for (const id of ids) unkeptOf(book).delete(id);
	return acts;
}

/** Takes back what the acts did with their note, the oldest act first. Nothing changes unless all of it can. */
export const undo = (book: PocketBook, acts: readonly PocketAct[]) =>
	turn(book, acts, "undo");
/** Puts back what `undo` took. */
export const redo = (book: PocketBook, acts: readonly PocketAct[]) =>
	turn(book, acts, "redo");

async function turn(
	book: PocketBook,
	all: readonly PocketAct[],
	way: Way,
): Promise<Outcome> {
	const [one] = all;
	if (!one) return { kind: "done" };
	const { note } = one;
	const done = unkeptOf(book);
	heard(book, all);
	// Another page may have turned it round since; reading the note also sends what still waits here.
	if (all.some(({ id }) => done.has(id))) await asked(book.refresh([note]));
	const here = book.paper(note);
	const acts = all.filter(({ id }) => {
		const before = done.get(id);
		return !(here && before?.way === way && stands(before, here));
	});
	if (!acts.length) return { kind: "done" };
	// A note the knight made goes and comes as a whole, with what was done to it in the same turn.
	const made = all.some(({ kind }) => kind === "create");
	const edits = await Promise.all(
		acts
			.filter(({ kind }) => kind === "edit" && !made)
			.map(({ id }) => changeOf(book, id)),
	);
	await seen(book, note, Math.max(...acts.map((act) => act.toVersion)));

	const paper = book.paper(note);
	if (!paper) throw new Error(t("The note is not here."));
	if (paper.state === "clash") return { kind: "choose" };
	let now: Words = paper;
	for (const { before, after } of way === "undo" ? edits.reverse() : edits) {
		const [from, to] = way === "undo" ? [after, before] : [before, after];
		let base = { ...wordsOf(now), ...from };
		let goal = { ...wordsOf(now), ...to };
		const { body } = now;
		const shifts = shiftsOf(base.body, goal.body);
		const reworded = boxLeft(base.body, goal.body, body);
		let next = mergeTicked(base, now, goal);
		if (
			!next &&
			isBack(body, goal.body, base.body) &&
			turned(shifts, body, body)
		) {
			base = { ...base, body };
			goal = { ...goal, body };
			next = mergeTicked(base, now, goal);
		}
		if (!next || !turned(shifts, body, next.body))
			return { kind: "clash", earlier: lost(base, now, goal) };
		if (next.body === body && reworded !== undefined)
			return { kind: "clash", earlier: { body: reworded } };
		now = next;
	}
	const archived = filing(acts, way);
	if (!sameWords(now, paper)) book.edit(note, wordsOf(now));
	book.flush(note);
	if (archived !== undefined && archived !== paper.archived)
		if (archived) book.archive(note);
		else book.restore(note);
	remember(book, note, {
		way,
		settled: new Map(acts.map(({ id, settled }) => [id, settled])),
		was: { ...wordsOf(paper), archived: paper.archived },
		left: { ...wordsOf(now), archived: archived ?? paper.archived },
	});
	return { kind: "done" };
}

/** Counts the lines of a text. */
function counted(text: string): (line: string) => number {
	const all = new Map<string, number>();
	for (const line of text.split("\n")) all.set(line, (all.get(line) ?? 0) + 1);
	return (line) => all.get(line) ?? 0;
}

/** A line of which one text has `by` more than another, and `to` in all. */
interface Shift {
	line: string;
	by: number;
	to: number;
}
/** The lines that come and go from one text to another, whatever stands in their boxes. */
function shiftsOf(from: string, to: string): Shift[] {
	const [a, b] = [unticked(from), unticked(to)];
	const [was, is] = [counted(a), counted(b)];
	return [...new Set(`${a}\n${b}`.split("\n"))]
		.filter((line) => line.trim() && was(line) !== is(line))
		.map((line) => ({ line, by: is(line) - was(line), to: is(line) }));
}
/**
 * Whether the lines have come and gone in `next`, as far as they had not in `now`. Two changes can be
 * merged where one of them comes to nothing: a line of the knight's that the person moved stays.
 */
function turned(shifts: readonly Shift[], now: string, next: string): boolean {
	const [was, is] = [counted(unticked(now)), counted(unticked(next))];
	return shifts.every(({ line, by, to }) =>
		by < 0
			? is(line) <= Math.max(was(line) + by, to)
			: is(line) >= Math.min(was(line) + by, to),
	);
}

/** Whether the lines that `from` changed read as `to` has them already, whatever stands beside them. */
function isBack(now: string, to: string, from: string): boolean {
	const [goal, other] = [unticked(to), unticked(from)];
	return goal !== other && !touched(goal, unticked(now), other);
}

/** Where the note goes; nothing when the acts filed it nowhere. */
function filing(acts: readonly PocketAct[], way: Way): boolean | undefined {
	const filed = acts.filter(({ kind }) => kind !== "edit" && kind !== "show");
	const act = way === "undo" ? filed[0] : filed.at(-1);
	if (!act) return undefined;
	return way === "undo" ? act.kind !== "archive" : act.kind === "archive";
}

/** Waits until the notebook has the knight's version and no word is being composed in the note. */
async function seen(book: PocketBook, note: string, version: number) {
	for (;;) {
		if (book.composing(note)) await changed(book);
		else if ((book.paper(note)?.version ?? 0) >= version) return;
		else {
			await asked(book.refresh([note]));
			// An answer on its way holds back what was read.
			if (!book.paper(note)) return;
			if ((book.paper(note)?.version ?? 0) < version) await changed(book);
		}
	}
}
const changed = (book: PocketBook) =>
	new Promise<void>((resolve) => {
		const stop = book.subscribe(() => {
			stop();
			resolve();
		});
	});

// ── Ticks ──

const box = (line: string, mark: string) =>
	line.replace(CHECK, (_all, lead, _mark, gap) =>
		[lead, `[${mark}]`, gap].join(""),
	);

interface Ticked {
	/** The text with every box empty. */
	flat: string;
	lines: string[];
	/** What stands in the box of each line; nothing for a line without one. */
	marks: (string | undefined)[];
}

function ticked(body: string): Ticked {
	const raw = body.split("\n");
	const inFence = fenced(raw);
	const marks = raw.map((line, at) =>
		inFence[at] ? undefined : CHECK.exec(line)?.[2],
	);
	const lines = raw.map((line, at) =>
		marks[at] === undefined ? line : box(line, " "),
	);
	return { flat: lines.join("\n"), lines, marks };
}

/** A body with every box empty, for a tick is no change of its words. */
export const unticked = (body: string): string => ticked(body).flat;

/** The line of `old` that each line of `next` was, where its words are the same. */
function origins(old: Ticked, next: Ticked): (number | undefined)[] {
	const from: (number | undefined)[] = [];
	const to = linesAfter(old.flat, next.flat);
	old.lines.forEach((line, at) => {
		const place = to[at];
		if (place !== undefined && next.lines[place] === line) from[place] = at;
	});
	return from;
}

/** The line of `to` whose box stands in `now` as `from` has it, on an item the person has reworded. */
function boxLeft(from: string, to: string, now: string): string | undefined {
	const [a, b, n] = [ticked(from), ticked(to), ticked(now)];
	const goal = linesAfter(a.flat, b.flat);
	const here = linesAfter(a.flat, n.flat);
	const at = a.lines.findIndex((line, one) => {
		const i = goal[one] ?? -1;
		const j = here[one] ?? n.lines.indexOf(line);
		return (
			a.marks[one] !== undefined &&
			b.lines[i] === line &&
			b.marks[i] !== a.marks[one] &&
			n.marks[j] === a.marks[one]
		);
	});
	const place = goal[at];
	return place === undefined ? undefined : to.split("\n")[place];
}

/**
 * `mergeWords`, for which a box that was ticked is no change of its line: each line that stays has
 * the person's tick, and else the one `theirs` gives it.
 */
export function mergeTicked(
	base: Words,
	ours: Words,
	theirs: Words,
): Words | undefined {
	const b = ticked(base.body);
	const o = ticked(ours.body);
	const their = ticked(theirs.body);
	const merged = mergeWords(
		{ ...base, body: b.flat },
		{ ...ours, body: o.flat },
		{ ...theirs, body: their.flat },
	);
	if (!merged) return undefined;
	const m = ticked(merged.body);
	const mine = origins(o, m);
	const other = origins(their, m);
	const before = origins(b, o);
	const body = m.lines
		.map((line, at) => {
			if (m.marks[at] === undefined) return line;
			const [i, j] = [mine[at], other[at]];
			const own = i === undefined ? undefined : o.marks[i];
			const given = j === undefined ? undefined : their.marks[j];
			const was = i === undefined ? undefined : before[i];
			const kept = was !== undefined && b.marks[was] === own;
			return box(line, (kept ? given : own) ?? own ?? given ?? " ");
		})
		.join("\n");
	return { ...merged, body };
}

/** The words of `theirs` that cannot take the place of what the person wrote there. */
function lost(base: Words, ours: Words, theirs: Words): Earlier {
	const lines = theirs.body.split("\n");
	const torn = clashing(
		unticked(base.body),
		unticked(ours.body),
		unticked(theirs.body),
	);
	return {
		...(ours.title !== base.title &&
			theirs.title !== base.title &&
			ours.title !== theirs.title && { title: theirs.title }),
		...(torn.length && { body: torn.map((at) => lines[at]).join("\n") }),
	};
}

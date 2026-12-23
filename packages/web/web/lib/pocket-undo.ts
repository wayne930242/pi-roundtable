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
/**
 * The acts that were undone or put back here while the server has not kept the person's word on it.
 * The same press again finds it done: by the text alone, a line the person wrote where the knight's
 * was taken away reads like the knight's line written anew.
 */
const unkept = new WeakMap<PocketBook, Map<string, Way>>();
function unkeptOf(book: PocketBook): Map<string, Way> {
	const found = unkept.get(book) ?? new Map<string, Way>();
	unkept.set(book, found);
	return found;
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
	const done = unkeptOf(book);
	const acts = all.filter(({ id }) => done.get(id) !== way);
	const [one] = all;
	if (!one) return { kind: "done" };
	const { note } = one;
	if (!acts.length) {
		// What was done may still wait here to be sent.
		book.flush(note);
		return { kind: "done" };
	}
	// A note the knight made goes as a whole, with what was done to it in the same turn.
	const made = way === "undo" && all.some(({ kind }) => kind === "create");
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
		const stands =
			to?.body !== undefined && isBack(now.body, to.body, from?.body);
		const body = stands && { body: now.body };
		const base = { ...wordsOf(now), ...from, ...body };
		const goal = { ...wordsOf(now), ...to, ...body };
		const next = mergeTicked(base, now, goal);
		if (!next) return { kind: "clash", earlier: lost(base, now, goal) };
		now = next;
	}
	const archived = filing(acts, way);
	if (!sameWords(now, paper)) book.edit(note, wordsOf(now));
	book.flush(note);
	if (archived !== undefined && archived !== paper.archived)
		if (archived) book.archive(note);
		else book.restore(note);
	for (const { id } of acts) done.set(id, way);
	return { kind: "done" };
}

/** Whether the lines that `from` changed read as `to` has them already, whatever stands beside them. */
function isBack(now: string, to: string, from = to): boolean {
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

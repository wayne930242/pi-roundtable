import type {
	PocketAct,
	PocketActChange,
	PocketSettled,
	PocketSettleInput,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { rowsBefore } from "./pocket-before.ts";
import type { PocketBook } from "./pocket-book.ts";
import { sameWords, wordsOf } from "./pocket-held.ts";
import { mergeWords, type Words } from "./pocket-merge.ts";
import type { Paper } from "./pocket-paper.ts";
import { newWork, turnText, unticked, type Work } from "./pocket-rows.ts";
import { OutOfReach } from "./pocket-server.ts";

export { unticked };

// Taking back what a knight did with a note, and putting it there again. Both are edits of the
// person, made through the notebook like any other, so they go by the words that stand in it now,
// those that were not sent yet included.

/** How it went. `choose`: the note waits for a choice between two texts, which comes first. */
export type Outcome =
	| { kind: "done" }
	| { kind: "choose" }
	| { kind: "clash"; earlier: Earlier };
/** What the knight had changed, as it was before; no body where he only added paragraphs. */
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
	let last = book.paper(note);
	let saved = last?.state === "saved";
	const stop = book.subscribe(() => {
		const held = [...done.settled.keys()].filter((id) => all.get(id) === done);
		const now = book.paper(note);
		const newer = now?.version !== last?.version;
		const other = now?.body !== last?.body;
		// Of two texts the person may choose the one it was not done in, and once the server has what was
		// done, a version of it with another text is of a page that may have turned it round.
		const over = now?.state === "clash" || (saved && newer && other);
		// What was written here comes back from the server as it is.
		if (newer && !other) saved = true;
		last = now;
		if (over) for (const id of held) all.delete(id);
		if (over || !held.length) stop();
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

/**
 * Whether what was done stands in the note as it is now: nobody has turned it round again. Nothing
 * where the text does not say.
 */
function stands(
	{ was, left }: Done,
	now: Note,
	work: Work,
): boolean | undefined {
	const kept = (["title", "color", "pinned", "archived"] as const).every(
		(field) => was[field] === left[field] || now[field] !== was[field],
	);
	if (!kept || was.body === left.body || now.body === left.body) return kept;
	// What can be turned round from here was done, and what can be done again was not.
	const back = turnText(left.body, now.body, was.body, work);
	if (back !== undefined) return back !== now.body;
	const again = turnText(was.body, now.body, left.body, work);
	return again === undefined ? undefined : again === now.body;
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

/**
 * A clash: of all that the acts changed, the oldest first, nothing was written, so all the rows of it are
 * offered as they were before; the title where it is what stands in the way.
 */
async function clash(
	book: PocketBook,
	acts: readonly PocketAct[],
	titled = false,
): Promise<Outcome> {
	const all = await editsOf(book, acts);
	const title = all.find(({ before }) => before?.title !== undefined)?.before
		?.title;
	const body = rowsBefore(
		all.flatMap(({ before, after }) =>
			before?.body === undefined || after?.body === undefined
				? []
				: [{ before: before.body, after: after.body }],
		),
	);
	return {
		kind: "clash",
		earlier: {
			...(titled && title !== undefined && { title }),
			...(body && { body }),
		},
	};
}
const editsOf = (book: PocketBook, acts: readonly PocketAct[]) =>
	Promise.all(
		acts
			.filter(({ kind }) => kind === "edit")
			.map(({ id }) => changeOf(book, id)),
	);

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
	const work = newWork();
	const acts: PocketAct[] = [];
	const known = new Map<Done, ReturnType<typeof stands>>();
	for (const act of all) {
		const before = done.get(act.id);
		let stood: ReturnType<typeof stands> = false;
		if (here && before?.way === way) {
			stood = known.get(before) ?? stands(before, here, work);
			known.set(before, stood);
		}
		if (stood === undefined) return clash(book, all);
		if (!stood) acts.push(act);
	}
	if (!acts.length) return { kind: "done" };
	// A note the knight made goes and comes as a whole, with what was done to it in the same turn.
	const made = all.some(({ kind }) => kind === "create");
	const edits = made ? [] : await editsOf(book, acts);
	await seen(book, note, Math.max(...acts.map((act) => act.toVersion)));

	const paper = book.paper(note);
	if (!paper) throw new Error(t("The note is not here."));
	if (paper.state === "clash") return { kind: "choose" };
	let now: Words = paper;
	for (const { before, after } of way === "undo" ? edits.toReversed() : edits) {
		const [from, to] = way === "undo" ? [after, before] : [before, after];
		const base = { ...wordsOf(now), ...from };
		const goal = { ...wordsOf(now), ...to };
		const body = turnText(base.body, now.body, goal.body, work);
		const rest = mergeWords(
			{ ...base, body: "" },
			{ ...now, body: "" },
			{ ...goal, body: "" },
		);
		if (!rest || body === undefined) return clash(book, all, !rest);
		now = { ...rest, body };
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

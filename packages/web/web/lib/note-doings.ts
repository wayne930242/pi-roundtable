import { translate as t } from "./messages.ts";
import type { ActDesk } from "./note-acts.ts";
import { cardOf, type NoteDesk, pileOf } from "./note-desk.ts";
import { nameOf } from "./note-rows.ts";
import {
	didOf,
	hasPaper,
	isSettled,
	type NoteDeed,
	type NoteSet,
	undoable,
	undoneOf,
} from "./pocket-acts.ts";
import { problemOf } from "./pocket-knight.ts";
import { OutOfReach } from "./pocket-server.ts";
import { redo, undo } from "./pocket-undo.ts";
import { navigate } from "./router.ts";
import { toast } from "./toast.ts";

// What the buttons of a card do. Each leaves the keyboard on what comes next.

const idsOf = (acts: readonly { id: string }[]) => acts.map(({ id }) => id);
const failed = (error: unknown) =>
	toast(problemOf(error), error instanceof OutOfReach ? "info" : "danger");

/** One press at a time on a card; what could not be done says why and may be pressed again. */
async function once(desk: ActDesk, card: string, job: () => Promise<void>) {
	if (desk.view(card).busy) return;
	desk.set(card, { busy: true });
	try {
		await job();
	} catch (error) {
		failed(error);
	} finally {
		desk.set(card, { busy: false });
	}
}

export const undoCard = (desk: ActDesk, deed: NoteDeed): Promise<void> => {
	const card = cardOf(deed);
	return once(desk, card, async () => {
		const acts = undoable(deed.acts);
		const outcome = await undo(desk.book, acts);
		if (outcome.kind === "choose")
			return desk.set(card, { open: true, diff: false }, "button");
		if (outcome.kind === "clash")
			return desk.set(
				card,
				{ open: true, diff: false, earlier: outcome.earlier },
				".note-earlier",
			);
		const told = desk.settle(idsOf(acts), "undone");
		desk.set(
			card,
			{ open: false, diff: false, earlier: undefined, said: t("Undone") },
			"[data-again]",
		);
		try {
			await told;
		} catch (error) {
			// The note is back as it was; only the word on it is missing, so the button is there again.
			desk.set(card, { open: true, said: "" }, "[data-undo]");
			throw error;
		}
	});
};

export const redoCard = (desk: ActDesk, deed: NoteDeed): Promise<void> => {
	const card = cardOf(deed);
	return once(desk, card, async () => {
		const acts = undoneOf(deed.acts);
		const outcome = await redo(desk.book, acts);
		if (outcome.kind === "choose")
			return desk.set(card, { open: true }, "button");
		if (outcome.kind === "clash") return toast(desk.rewritten);
		const open = hasPaper(didOf(deed.acts, false));
		const told = desk.settle(idsOf(acts), "kept");
		desk.set(card, { open, said: t("The change is back") }, "[data-undo]");
		await told;
	});
};

/**
 * Opens a card that is one line, once the texts it needs are here; a note of a pile shows what
 * changed. When they cannot be read it opens as the note is, and says so.
 */
export const unfoldCard = (
	desk: NoteDesk,
	deed: NoteDeed,
	piled: boolean,
): Promise<void> => {
	const { acts } = deed;
	const card = cardOf(deed);
	return once(desk, card, async () => {
		const diff = piled && didOf(acts, false) === "edit" && !isSettled(acts);
		const texts = diff
			? idsOf(acts.filter(({ kind }) => kind === "edit"))
			: desk.untold(deed);
		try {
			if (texts.length) await desk.texts(texts);
		} finally {
			desk.set(
				card,
				{ open: true, diff: diff && desk.changesOf(acts).length > 0 },
				".note-pen, [data-undo], [data-again]",
			);
		}
	});
};

/** Folds a card, which is all that is asked of the person; it folds on their other devices too. */
export function foldCard(desk: ActDesk, deed: NoteDeed): void {
	desk.set(
		cardOf(deed),
		{ open: false, diff: false, earlier: undefined },
		".note-open",
	);
	keep(desk, deed.acts);
}
function keep(desk: ActDesk, acts: NoteDeed["acts"]) {
	const open = acts.filter(({ settled }) => settled === null);
	// Out of reach it is folded here all the same.
	desk.settle(idsOf(open), "kept").catch(() => undefined);
}

/** Opens one of the changes in the open note's list, once what it changed is here. */
export const unfoldDeed = (desk: ActDesk, deed: NoteDeed): Promise<void> => {
	const card = cardOf(deed);
	return once(desk, card, async () => {
		await desk.texts(idsOf(deed.acts));
		desk.set(card, { open: true }, ".note-open");
	});
};

/** Turns between the note as it is and what changed of it. */
export const turnOver = (desk: ActDesk, deed: NoteDeed): Promise<void> => {
	const card = cardOf(deed);
	return once(desk, card, async () => {
		const diff = !desk.view(card).diff;
		if (diff)
			await desk.texts(idsOf(deed.acts.filter(({ kind }) => kind === "edit")));
		desk.set(card, { diff }, "[data-diff]");
	});
};

/** Makes a note of its own of the words that could not be put back. */
export function keepEarlier(desk: ActDesk, deed: NoteDeed): void {
	const { earlier } = desk.view(cardOf(deed));
	const paper = desk.book.paper(deed.note);
	if (!earlier || !paper) return;
	const id = desk.book.add(earlier.body ?? "", {
		title: earlier.title ?? t("{name} (as it was)", { name: nameOf(paper) }),
		color: paper.color,
	});
	foldCard(desk, deed);
	toast(t("What stood there is a note now"), "info", {
		label: t("Open the note"),
		run: () => navigate("pocket", id),
	});
}

// ── The notes of one turn as a pile ──

export function foldPile(desk: ActDesk, turn: NoteSet): void {
	desk.set(pileOf(turn), { open: false, list: false }, ".note-open");
	keep(
		desk,
		turn.cards.flatMap(({ acts }) => acts),
	);
}

/** Undoes what can be undone, and says how many the person has written on since. */
export const undoPile = (desk: ActDesk, turn: NoteSet): Promise<void> => {
	const pile = pileOf(turn);
	return once(desk, pile, async () => {
		const left = turn.cards.filter(({ acts }) => undoable(acts).length > 0);
		const done: NoteDeed[] = [];
		const stuck: NoteDeed[] = [];
		let problem: { error: unknown } | undefined;
		for (const deed of left)
			try {
				const { kind } = await undo(desk.book, undoable(deed.acts));
				(kind === "done" ? done : stuck).push(deed);
			} catch (error) {
				// The rest can be undone with the next press.
				problem = { error };
				break;
			}
		for (const deed of done)
			desk.set(cardOf(deed), { open: false, diff: false, earlier: undefined });
		const told = desk.settle(
			idsOf(done.flatMap(({ acts }) => undoable(acts))),
			"undone",
		);
		const whole = !stuck.length && !problem;
		desk.set(
			pile,
			{
				open: !whole,
				list: !whole,
				stuck: new Set(stuck.map(({ note }) => note)),
				said: stuck.length ? leftAlone(done.length, stuck.length) : t("Undone"),
			},
			problem ? "[data-undo]" : "[data-again]",
		);
		await told;
		if (problem) throw problem.error;
	});
};
export const leftAlone = (done: number, stuck: number): string =>
	t(
		"Undone: {done}. Left alone, for you have written on them since: {stuck}.",
		{ done, stuck },
	);

export const redoPile = (desk: ActDesk, turn: NoteSet): Promise<void> => {
	const pile = pileOf(turn);
	return once(desk, pile, async () => {
		const back: string[] = [];
		let problem: { error: unknown } | undefined;
		let stuck = 0;
		for (const { acts } of turn.cards) {
			const undone = undoneOf(acts);
			if (!undone.length) continue;
			try {
				const { kind } = await redo(desk.book, undone);
				if (kind === "done") back.push(...idsOf(undone));
				else stuck += 1;
			} catch (error) {
				problem = { error };
				break;
			}
		}
		const told = desk.settle(back, "kept");
		desk.set(
			pile,
			{ open: true, stuck: new Set(), said: t("The change is back") },
			".note-pile",
		);
		await told;
		if (stuck) toast(desk.rewritten);
		if (problem) throw problem.error;
	});
};

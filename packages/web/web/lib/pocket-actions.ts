import type { PocketTask, TaskStatusCardView } from "../../src/api-types.ts";
import type { MenuItem } from "./action-menu.ts";
import { translate as t } from "./messages.ts";
import type { PocketBook } from "./pocket-book.ts";
import type { Paper } from "./pocket-paper.ts";
import type { TaskView } from "./task-view.ts";
import { strongest, turnState } from "./task-words.ts";
import { toast } from "./toast.ts";

/** The colours a paper comes in. */
export const PAPERS = ["vellum", "sage", "sky", "rose", "stone"] as const;
export type PaperColor = (typeof PAPERS)[number];

export function paperName(color: PaperColor): string {
	switch (color) {
		case "vellum":
			return t("Cream paper");
		case "sage":
			return t("Green paper");
		case "sky":
			return t("Blue paper");
		case "rose":
			return t("Rose paper");
		case "stone":
			return t("Gray paper");
	}
}

/** Makes a note of what stands in the box. Each takes the next colour, so a wall of short thoughts is told apart. */
export function noteJot(book: PocketBook): string | undefined {
	const { jot } = book;
	const { text } = jot;
	if (!text.trim()) return undefined;
	// A page beside this one may have used the thought. Never send a replacement the person has not seen.
	jot.back();
	if (jot.text !== text) return undefined;
	const { id, old } = jot;
	const color =
		PAPERS.filter((one) => one !== "rose")[book.papers().length % 4] ??
		"vellum";
	const note =
		id && book.paper(id) ? id : book.add(text, { color }, { id, old });
	jot.clear();
	return note;
}

/** The orders of the wall, for a menu that marks the present one. */
export const orderItems = (book: PocketBook): MenuItem[] =>
	(
		[
			["edited", t("Last edited")],
			["created", t("Last created")],
			["title", t("Title")],
		] as const
	).map(([order, label]) => ({
		id: order,
		label,
		checked: order === book.order,
		run: () => book.sort(order),
	}));

/** Archives a note, which one press brings back. */
export function putAway(book: PocketBook, id: string): void {
	book.archive(id);
	toast(t("Archived"), "info", {
		label: t("Undo"),
		run: () => book.restore(id),
	});
}

/** What a hold, a right click or the Menu key offers on a paper: all that a swipe and the editor do. */
export function paperMenu(
	book: PocketBook,
	{ id, pinned, color, archived }: Paper,
	makeTask: () => void,
): MenuItem[] {
	if (archived)
		return [
			{
				id: "restore",
				label: t("Restore"),
				icon: "refresh",
				run: () => book.restore(id),
			},
		];
	return [
		{
			id: "pin",
			label: pinned ? t("Unpin") : t("Pin"),
			icon: "pin",
			run: () => save(book, id, { pinned: !pinned }),
		},
		{ id: "task", label: t("Make it a task"), icon: "list", run: makeTask },
		{
			id: "archive",
			label: t("Archive"),
			icon: "archive",
			run: () => putAway(book, id),
		},
		...PAPERS.map((one) => ({
			id: one,
			label: paperName(one),
			checked: one === color,
			run: () => save(book, id, { color: one }),
		})),
	];
}

/** A choice, unlike typing, is saved at once. */
export function save(
	book: PocketBook,
	id: string,
	words: Partial<Pick<Paper, "pinned" | "color">>,
): void {
	book.edit(id, words);
	book.flush(id);
}

/** The cards of the task as it is given now; one of a knight who had it before says nothing of it. */
const ownCards = (
	{ id }: PocketTask,
	cards: readonly TaskStatusCardView[],
): TaskStatusCardView[] =>
	cards.filter((card) => card.taskId === id && card.status !== "reassigned");

/** The conversation of a note's task that waits for the person, or stopped by an error. */
export function askingCard(
	task: PocketTask,
	cards: readonly TaskStatusCardView[],
): TaskStatusCardView | undefined {
	const state = taskState(task, cards);
	return state === "waiting" || state === "failed"
		? ownCards(task, cards).findLast((card) => turnState(card.status) === state)
		: undefined;
}

/** Where a note's task stands, by the live cards of its conversations: without one no knight has begun. */
export function taskState(
	task: PocketTask,
	cards: readonly TaskStatusCardView[],
): TaskView["state"] {
	if (task.status !== "open") return task.status;
	const own = ownCards(task, cards);
	const now = strongest(own.map(({ status }) => turnState(status)));
	if (now !== "paused") return now;
	if (own.length) return "paused";
	return task.assignee ? "ready" : "unassigned";
}

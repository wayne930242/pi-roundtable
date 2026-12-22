import type { PocketSuggestion } from "../../src/api-types.ts";
import { messageOf } from "./api.ts";
import { useSelector } from "./app-store.ts";
import { translate as t } from "./messages.ts";
import type { PocketBook } from "./pocket-book.ts";
import { mergeText } from "./pocket-merge.ts";
import { OutOfReach } from "./pocket-server.ts";
import { toast } from "./toast.ts";

// What a person does with the knight beside a note. All of it is the server's to decide, so each
// says when it could not be asked; the words of the note need none of this and go on being kept.

/** The name a knight is shown by; the one it is known by while its room is not listed. */
export const useKnightName = (knight: string | null): string =>
	useSelector(
		({ rooms }) =>
			Object.values(rooms).find(
				({ view }) => view?.kind === "agent" && view.name === knight,
			)?.view?.displayName ??
			knight ??
			"",
		knight ?? "",
	);

export const problemOf = (failure: unknown): string =>
	failure instanceof OutOfReach
		? t("This needs a connection. What you write is still kept.")
		: messageOf(failure);

/** Whether `agent` is beside the note now; false when another knight was there first. */
export async function invite(
	book: PocketBook,
	id: string,
	agent: string,
): Promise<boolean> {
	const { stale } = await book.ask(id, "PUT", "knight", () => ({ agent }));
	return !stale;
}

export async function sendAway(book: PocketBook, id: string): Promise<void> {
	await book.ask(id, "DELETE", "knight");
}

const say = (failure: unknown) =>
	toast(
		problemOf(failure),
		failure instanceof OutOfReach ? "info" : "danger",
	);

/** Puts a suggestion in the note, as one change of it that one press takes back. */
export async function take(
	book: PocketBook,
	id: string,
	one: PocketSuggestion,
): Promise<void> {
	let { at } = one;
	try {
		const { note, stale } = await book.ask(
			id,
			"POST",
			`suggestions/${one.id}/take`,
			({ version, suggestions }) => {
				at = suggestions.find((each) => each.id === one.id)?.at ?? at;
				return { version };
			},
		);
		if (stale)
			return toast(
				t("The text has changed, so this suggestion was not used."),
			);
		toast(t("Suggestion used"), "info", {
			label: t("Undo"),
			run: () => putBack(book, id, note.body, { ...one, at }),
		});
	} catch (failure) {
		say(failure);
	}
}

/** Gives the paragraph its old words again, in the text as it reads by now. */
function putBack(
	book: PocketBook,
	id: string,
	taken: string,
	{ at, before }: PocketSuggestion,
): void {
	const now = book.paper(id);
	if (!now) return;
	const lines = taken.split("\n");
	lines[at] = before;
	const body = mergeText(taken, now.body, lines.join("\n"));
	if (body === undefined)
		return toast(
			t("This paragraph was changed again, so it stays as it is."),
		);
	book.edit(id, { body });
	book.flush(id);
}

/** Turns a suggestion down: it is gone at once, and is back if the server never heard of it. */
export async function decline(
	book: PocketBook,
	id: string,
	{ id: suggestion }: PocketSuggestion,
): Promise<void> {
	book.answer(id, suggestion);
	try {
		await book.ask(id, "POST", `suggestions/${suggestion}/skip`);
	} catch (failure) {
		book.answer(id, suggestion, true);
		say(failure);
	}
}

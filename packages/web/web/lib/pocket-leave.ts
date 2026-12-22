import { translate as t } from "./messages.ts";
import { noteJot } from "./pocket-actions.ts";
import type { PocketBook } from "./pocket-book.ts";
import { signal } from "./signal.ts";
import { toast } from "./toast.ts";

// A logout drops the copies this device keeps of notes. What the server does not have yet is sent
// first, and what cannot be sent goes only when the person says so. What stands in the box is a note
// from then on, for no draft outlasts the login.

/** How long a logout waits for the notes to be sent. */
const SEND_MS = 4000;
/** A shorter wait is not worth a word. */
const SOON_MS = 400;

interface Question {
	/** How many notes would be lost. */
	count: number;
	answer(leave: boolean): void;
}
let question: Question | undefined;
const { emit, use } = signal();
/** What `PocketLeave` asks now. */
export const useLeaveQuestion = (): Question | undefined => use(() => question);

const ask = (count: number) =>
	new Promise<boolean>((resolve) => {
		question = {
			count,
			answer(leave) {
				question = undefined;
				emit();
				resolve(leave);
			},
		};
		emit();
	});

/** The login ended by itself: there is nothing left to ask about it. */
export const dropQuestion = (): void => question?.answer(false);

let asked: Promise<boolean> | undefined;
/** Whether the login may end: nothing of the notebook would be lost, or the person lets it go. */
export function mayLeave(book: PocketBook): Promise<boolean> {
	asked ??= leave(book).finally(() => {
		asked = undefined;
	});
	return asked;
}

async function leave(book: PocketBook): Promise<boolean> {
	book.jot.gather();
	noteJot(book);
	if (!book.unsent()) return true;
	const word = setTimeout(() => toast(t("Sending your notes first…")), SOON_MS);
	const end = Date.now() + SEND_MS;
	book.flush();
	while (book.sending && Date.now() < end)
		await new Promise((next) => setTimeout(next, 50));
	clearTimeout(word);
	const count = book.unsent();
	return count === 0 || ask(count);
}

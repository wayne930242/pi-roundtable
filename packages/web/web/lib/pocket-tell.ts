import { ApiFailure } from "./api.ts";
import { store } from "./app-store.ts";
import type { PocketServer } from "./pocket-server.ts";

/** What this page says of a note to the server: that the connection `page` has it open, or no longer. */
export interface Word {
	open: boolean;
	page: string;
	/** The note's, as the page has it. */
	version: number;
	/** The server did not take it. */
	missed?(): void;
}

/** How long until a closing that was not heard is said again; twice as long each time, up to `MOST_MS`. */
const AGAIN_MS = 1000;
const MOST_MS = 15_000;

/** What is being said of a note, and the word that comes after. */
interface Line {
	next?: Word | undefined;
	/** Ends a wait: there is something newer to say. */
	hurry?: (() => void) | undefined;
}
const lines = new WeakMap<PocketServer, Map<string, Line>>();

/** Whether the server got the word, though it may have refused it. */
const heard = (failure: unknown) =>
	failure instanceof ApiFailure &&
	failure.status !== undefined &&
	failure.status < 500 &&
	failure.status !== 408 &&
	failure.status !== 429;

const connected = (page: string) => {
	const now = store.getState();
	return now.connection === "open" && now.page === page;
};

/**
 * Says of a note whether this page has it open, one word at a time, so the last one stands also when
 * the note was closed and opened again. A closing is said until the server has heard it, for a knight
 * may read the note until then; the connection it is about takes it along when it goes.
 */
export async function tell(
	server: PocketServer,
	id: string,
	word: Word,
): Promise<void> {
	const notes = lines.get(server) ?? new Map<string, Line>();
	lines.set(server, notes);
	const busy = notes.get(id);
	if (busy) {
		busy.next = word;
		busy.hurry?.();
		return;
	}
	const line: Line = { next: word };
	notes.set(id, line);
	let wait = AGAIN_MS;
	while (line.next) {
		const now: Word = line.next;
		const { open, page, version } = now;
		line.next = undefined;
		try {
			await server.ask(`pocket/${id}/look`, {
				method: "POST",
				body: { version, open, page },
			});
		} catch (failure) {
			now.missed?.();
			if (open || heard(failure) || line.next) continue;
			const { promise, resolve } = Promise.withResolvers<void>();
			const timer = setTimeout(resolve, wait);
			line.hurry = resolve;
			await promise;
			clearTimeout(timer);
			line.hurry = undefined;
			wait = Math.min(2 * wait, MOST_MS);
			if (connected(page)) line.next ??= now;
		}
	}
	notes.delete(id);
}

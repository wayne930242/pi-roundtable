import type { Book } from "./access.ts";

/** Who of this process hears that something of a book changed. A hint only: the reader reads again. */
export function statusListeners() {
	const listeners = new Set<(book: Book) => Promise<void>>();
	return {
		publish: (book: Book) =>
			Promise.allSettled([...listeners].map((notify) => notify(book))),
		/** `manager` checks the reader again before each hint. */
		async listen(manager: () => Promise<Book>, listener: () => void) {
			const { owner, team } = await manager();
			const notify = async (book: Book) => {
				if (book.owner !== owner || book.team !== team) return;
				const current = await manager();
				if (
					current.owner !== owner ||
					current.team !== team ||
					!listeners.has(notify)
				)
					return;
				// Reconcile from statusCards on reconnect even when a hint was missed.
				void Promise.resolve(listener()).catch(() => {});
			};
			listeners.add(notify);
			return () => {
				listeners.delete(notify);
			};
		},
	};
}

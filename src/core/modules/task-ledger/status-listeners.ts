import type { Actor, Book } from "./access.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";

type Notify = (book: Book) => Promise<void>;

/** Hints of a change in one owner's book. Each is sent only while the login that asked still manages it. */
export function statusListener(
	listeners: Set<Notify>,
	current: () => Promise<Actor>,
): TaskLedgerView["onStatusChange"] {
	const manager = async () => {
		const actor = await current();
		if (!actor.manager) throw new TaskLedgerError("denied");
		return actor;
	};
	return async (listener) => {
		const { owner, team } = await manager();
		const notify: Notify = async (book) => {
			if (book.owner !== owner || book.team !== team) return;
			const now = await manager();
			if (now.owner !== owner || now.team !== team || !listeners.has(notify))
				return;
			// Reconcile from statusCards on reconnect even when a hint was missed.
			void Promise.resolve(listener()).catch(() => {});
		};
		listeners.add(notify);
		return () => listeners.delete(notify);
	};
}

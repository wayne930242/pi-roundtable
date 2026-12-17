import { createHash } from "node:crypto";
import type { TransactionSQL } from "bun";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor, Book } from "./access.ts";
import {
	TaskLedgerError,
	type TaskLedgerView,
	type TaskSummary,
} from "./ledger.ts";
import { listTasks, type TaskPosition } from "./reads.ts";

const MAX_CURSORS = 4096;
const LIFETIME = 15 * 60_000;

interface Position<T> {
	boundary: T;
	context: string;
	expires: number;
}

interface Filters {
	query: string;
	status: TaskSummary["status"] | null;
	previews: boolean;
}

type Page = Awaited<ReturnType<NonNullable<TaskLedgerView["listPage"]>>>;

/** One bounded cache per host. A cursor holds a position, never results or permission
 * to read them. Eviction, expiry and a host restart all require a fresh search. */
export class PageCursors<T> {
	readonly #positions = new Map<string, Position<T>>();

	open(
		actor: Book,
		speaker: string | undefined,
		identity: IdentityRef | undefined,
		filters: object,
		limit: number,
		cursor: string | undefined,
	) {
		if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
			throw new TaskLedgerError("invalid");
		const context = createHash("sha256")
			.update(
				JSON.stringify([
					actor,
					speaker,
					identity?.provider,
					identity?.subject,
					filters,
				]),
			)
			.digest("hex");
		const after =
			cursor === undefined ? undefined : this.#positions.get(cursor);
		if (cursor !== undefined && after?.context !== context)
			throw new TaskLedgerError("invalid");
		const expires = after?.expires ?? Date.now() + LIFETIME;
		if (expires <= Date.now()) throw new TaskLedgerError("invalid");
		return {
			after: after?.boundary,
			finish: (boundary?: T) => {
				if (expires <= Date.now()) throw new TaskLedgerError("invalid");
				if (boundary === undefined) return { more: false } as const;
				if (this.#positions.size >= MAX_CURSORS) {
					const oldest = this.#positions.keys().next();
					if (!oldest.done) this.#positions.delete(oldest.value);
				}
				const token = crypto.randomUUID();
				this.#positions.set(token, { boundary, context, expires });
				return { more: true, cursor: token } as const;
			},
		};
	}
}

export class TaskPages {
	readonly #cursors = new PageCursors<TaskPosition>();

	async read(
		tx: TransactionSQL,
		actor: Actor,
		speaker: string | undefined,
		identity: IdentityRef | undefined,
		filters: Filters,
		limit: number,
		cursor: string | undefined,
	): Promise<Page> {
		const { after, finish } = this.#cursors.open(
			actor,
			speaker,
			identity,
			filters,
			limit,
			cursor,
		);
		const { tasks, next } = await listTasks(
			tx,
			actor,
			filters.query,
			filters.status,
			filters.previews,
			{
				limit,
				...(after && { after }),
			},
		);
		return { tasks, ...finish(next) };
	}
}

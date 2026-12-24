import type { SQL, TransactionSQL } from "bun";

/** One moment of the database for a whole answer, so that its numbers agree with each other. */
const SNAPSHOT = "isolation level repeatable read, read only";
/** How long one statement of a reading may take, and how long a reading goes on to ask another one. */
const STATEMENT_MS = 1000;
const READING_MS = 3000;

/** Asks one more thing of the database, which may fail alone. */
export type Ask = <T>(query: (part: SQL) => Promise<T>) => Promise<T>;

/**
 * Reads what is asked for in one go. What a definition asks of the database can take long, and the
 * connection is one of a few: a query over its time is refused, and the others are answered.
 */
export const readAtOnce = <T>(
	sql: SQL,
	what: (tx: TransactionSQL, ask: Ask) => Promise<T>,
): Promise<SQL.ContextCallbackResult<T>> =>
	sql.begin(SNAPSHOT, async (tx) => {
		const end = performance.now() + READING_MS;
		await tx`SELECT set_config('statement_timeout', ${`${STATEMENT_MS}`}, true)`;
		return what(tx, (query) => {
			if (performance.now() > end) throw new Error("the reading took too long");
			return tx.savepoint(query);
		});
	});

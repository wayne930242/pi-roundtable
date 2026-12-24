import { createHash } from "node:crypto";
import type { TransactionSQL } from "bun";
import { SpaceError } from "./refusal.ts";

/** Whose request ids these are. */
export interface Asker {
	team: string;
	me: string;
}

/** A mark of what a request asked, so that its id cannot stand for another one. */
export const markOf = (...asked: unknown[]): string =>
	createHash("sha256").update(JSON.stringify(asked)).digest("hex");

/** What this very request was answered before, if it was done. */
export async function receiptOf<T>(
	tx: TransactionSQL,
	{ team, me }: Asker,
	requestId: string,
	asked: string,
): Promise<T | undefined> {
	const [row]: { asked: string; result: T }[] =
		await tx`SELECT asked, result FROM web_space_receipts
		WHERE team_id = ${team} AND person_id = ${me} AND request_id = ${requestId}`;
	if (row && row.asked !== asked) throw new SpaceError("reused");
	return row?.result;
}

/** Leaves the receipt in the transaction of what it is for. */
export async function leaveReceipt(
	tx: TransactionSQL,
	{ team, me }: Asker,
	requestId: string,
	asked: string,
	result: unknown,
): Promise<void> {
	const rows =
		await tx`INSERT INTO web_space_receipts (team_id, person_id, request_id, asked, result)
		VALUES (${team}, ${me}, ${requestId}, ${asked}, ${JSON.stringify(result)}::text::jsonb)
		ON CONFLICT DO NOTHING RETURNING 1`;
	// Another Space took the id in the meantime: this one's change goes with the transaction.
	if (!rows.length) throw new SpaceError("reused");
}

import { createHash } from "node:crypto";
import type { TransactionSQL } from "bun";
import { SpaceError } from "./refusal.ts";

/** Whose request it is: an id is one person's own. */
interface Asker {
	team: string;
	me: string;
}
/** A request, and a mark of what it asked, so that its id cannot stand for another one. */
export interface Marked {
	requestId: string;
	mark: string;
}

export const markOf = (what: readonly unknown[]): string =>
	createHash("sha256").update(JSON.stringify(what)).digest("hex");

/** What this very request was answered before; an id that did something else is refused. */
export async function receiptOf<T>(
	tx: TransactionSQL,
	{ team, me }: Asker,
	{ requestId, mark }: Marked,
): Promise<T | undefined> {
	const [row]: { asked: string; result: T }[] =
		await tx`SELECT asked, result FROM web_space_receipts
		WHERE team_id = ${team} AND person_id = ${me} AND request_id = ${requestId}`;
	if (row && row.asked !== mark) throw new SpaceError("reused");
	return row?.result;
}

/** Keeps the answer beside what the request did. False: the id has another one already. */
export async function keepReceipt(
	tx: TransactionSQL,
	{ team, me }: Asker,
	{ requestId, mark }: Marked,
	result: object,
): Promise<boolean> {
	const rows =
		await tx`INSERT INTO web_space_receipts (team_id, person_id, request_id, asked, result)
		VALUES (${team}, ${me}, ${requestId}, ${mark}, ${JSON.stringify(result)}::text::jsonb)
		ON CONFLICT DO NOTHING RETURNING 1`;
	return rows.length > 0;
}

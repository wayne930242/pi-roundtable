import type { TransactionSQL } from "bun";
import type { ChannelKey } from "../../domain/sessions.ts";

/** The tables other plugins key by a conversation, by the column that names it. */
const BY_CONVERSATION = {
	approval_operations: "scope_id",
	conversation_modes: "channel",
	conversations: "key",
	held_actions: "channel_key",
	roundtable_polls: "channel_key",
	schedules: "channel_key",
} as const;
/** What hangs on a schedule without a reference to it. */
const BY_SCHEDULE = ["schedule_occurrences", "schedule_runs"] as const;

/** A host runs only the migrations of the plugins it has. */
async function present(tx: TransactionSQL, table: string) {
	const [row] = await tx`SELECT to_regclass(${table}) IS NOT NULL AS found`;
	return row?.found === true;
}

/** Whether an agent's message to, or an answer for, one of the conversations waits for the next start. */
export async function conversationWaits(
	tx: TransactionSQL,
	keys: readonly ChannelKey[],
): Promise<boolean> {
	if (!keys.length || !(await present(tx, "agent_outbox"))) return false;
	const named = tx.array([...keys], "TEXT");
	const [row] = await tx`SELECT 1 FROM agent_outbox
		WHERE channel = ANY(${named}) OR payload->>'origin' = ANY(${named}) LIMIT 1`;
	return !!row;
}

/** Deletes the rows other plugins keep for exactly these conversations. */
export async function eraseConversations(
	tx: TransactionSQL,
	keys: readonly ChannelKey[],
): Promise<void> {
	if (!keys.length) return;
	const named = tx.array([...keys], "TEXT");
	for (const table of BY_SCHEDULE)
		if (await present(tx, table))
			await tx`DELETE FROM ${tx(table)} WHERE schedule_id IN
				(SELECT id FROM schedules WHERE channel_key = ANY(${named}))`;
	for (const [table, column] of Object.entries(BY_CONVERSATION))
		if (await present(tx, table))
			await tx`DELETE FROM ${tx(table)} WHERE ${tx(column)} = ANY(${named})`;
}

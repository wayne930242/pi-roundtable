import type { TransactionSQL } from "bun";
import type { ReplyFile } from "../../domain/conversation.ts";
import { type Actor, type LedgerHost, requiresReassignment } from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError } from "./ledger.ts";
import type { TaskHistoryPage, TaskHistoryRange } from "./ledger-history.ts";
import { link } from "./reads.ts";

/** The event owns the page. A start restriction never limits history access. */
export async function history(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	conversationId: string,
	{ after, before, latest, limit = 25 }: TaskHistoryRange,
): Promise<TaskHistoryPage | undefined> {
	if (!actor.manager) throw new TaskLedgerError("denied");
	const cursor = after ?? before;
	if (
		!Number.isSafeInteger(limit) ||
		limit < 1 ||
		limit > 50 ||
		[after, before, latest].filter((one) => one !== undefined).length > 1
	)
		throw new TaskLedgerError("invalid");
	const [event]: {
		task_id: string;
		conversation_id: string;
		session_agent: string;
		campaign_enabled: boolean;
		assignment_version: number;
		at: Date;
	}[] = await tx`
		SELECT task_id, conversation_id, session_agent, campaign_enabled, assignment_version, at FROM ledger_events
		WHERE team_id = ${actor.team} AND owner_id = ${actor.owner}
			AND conversation_id = ${text(conversationId)} FOR KEY SHARE`;
	if (!event) return undefined;
	let from: string | null = null;
	if (cursor !== undefined) {
		const [message]: { ordinal: string }[] = await tx`
			SELECT ordinal::text FROM ledger_messages
			WHERE conversation_id = ${conversationId} AND id = ${text(cursor)}`;
		if (!message) throw new TaskLedgerError("invalid");
		from = message.ordinal;
	}
	const back = latest === true || before !== undefined;
	// Each direction in the index's own order, so that a page of a long conversation reads only its rows.
	const rows = back
		? tx`m.ordinal < coalesce(${from}::bigint, 9223372036854775807) ORDER BY m.ordinal DESC`
		: tx`m.ordinal > coalesce(${from}::bigint, 0) ORDER BY m.ordinal`;
	const messages: TaskHistoryPage["messages"] = await tx`
		SELECT m.id, m.turn_id AS "turnId", m.role, m.body AS text, m.at,
			(SELECT coalesce(json_agg(json_build_object(
				'id', f.id, 'name', f.name, 'size', octet_length(f.data)) ORDER BY f.slot), '[]')
			 FROM ledger_result_files f WHERE f.message_id = m.id) AS files
		FROM ledger_messages m
		WHERE m.conversation_id = ${conversationId} AND ${rows} LIMIT ${limit + 1}`;
	const more = messages.length > limit;
	if (more) messages.pop();
	if (back) messages.reverse();
	return {
		session: link(event.task_id, event),
		...((await requiresReassignment(tx, host, event)) && {
			requiresReassignment: true as const,
		}),
		messages,
		...(more &&
			(back ? { earlier: messages[0]?.id } : { next: messages.at(-1)?.id })),
	};
}

export async function historyFile(
	tx: TransactionSQL,
	actor: Actor,
	conversationId: string,
	fileId: string,
): Promise<ReplyFile | undefined> {
	if (!actor.manager) throw new TaskLedgerError("denied");
	const [file]: ReplyFile[] = await tx`
		SELECT f.name, f.data FROM ledger_events e
		JOIN ledger_messages m ON m.conversation_id = e.conversation_id
		JOIN ledger_result_files f ON f.message_id = m.id
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner}
			AND e.conversation_id = ${text(conversationId)} AND f.id = ${text(fileId)}`;
	return file;
}

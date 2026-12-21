import type { TransactionSQL } from "bun";
import type { ReplyFile } from "../../domain/conversation.ts";
import { type Actor, type LedgerHost, requiresReassignment } from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import { link } from "./reads.ts";

type Page = NonNullable<Awaited<ReturnType<TaskLedgerView["history"]>>>;

/** The event owns the page. A start restriction never limits history access. */
export async function history(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	conversationId: string,
	after: string | undefined,
	limit: number,
): Promise<Page | undefined> {
	if (!actor.manager) throw new TaskLedgerError("denied");
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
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
	let start = "0";
	if (after !== undefined) {
		const [cursor]: { ordinal: string }[] = await tx`
			SELECT ordinal::text FROM ledger_messages
			WHERE conversation_id = ${conversationId} AND id = ${text(after)}`;
		if (!cursor) throw new TaskLedgerError("invalid");
		start = cursor.ordinal;
	}
	const messages: Page["messages"] = await tx`
		SELECT m.id, m.turn_id AS "turnId", m.role, m.body AS text, m.at,
			(SELECT coalesce(json_agg(json_build_object(
				'id', f.id, 'name', f.name, 'size', octet_length(f.data)) ORDER BY f.slot), '[]')
			 FROM ledger_result_files f WHERE f.message_id = m.id) AS files
		FROM ledger_messages m
		WHERE m.conversation_id = ${conversationId} AND m.ordinal > ${start}::bigint
		ORDER BY m.ordinal LIMIT ${limit + 1}`;
	const more = messages.length > limit;
	if (more) messages.pop();
	return {
		session: link(event.task_id, event),
		...((await requiresReassignment(tx, host, event)) && {
			requiresReassignment: true as const,
		}),
		messages,
		...(more ? { next: messages.at(-1)?.id } : {}),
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

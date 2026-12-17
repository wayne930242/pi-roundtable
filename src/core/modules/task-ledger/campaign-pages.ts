import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor } from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import { PageCursors } from "./list-pages.ts";
import { visible } from "./reads.ts";

interface Position {
	boundary: string;
	version: number;
	snapshot: string;
}
type Page = Awaited<
	ReturnType<NonNullable<TaskLedgerView["listCampaignsPage"]>>
>;
type Transaction = <T>(
	operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
) => Promise<T>;

/** Keep one cursor cache for all views on a host, separate from closing cursors. */
export class CampaignPages {
	readonly #pages = new PageCursors<Position>();

	view(
		transaction: Transaction,
		speaker: string | undefined,
		identity: IdentityRef | undefined,
	): Pick<TaskLedgerView, "workScope" | "listCampaignsPage"> {
		const pages = this.#pages;
		return {
			async workScope(taskId, conversationId) {
				text(taskId);
				if (conversationId !== undefined) text(conversationId);
				return transaction(async (tx, actor) => {
					if (
						actor.agent !== null ||
						!(await lockOwner(tx, actor.owner, identity))
					)
						throw new TaskLedgerError("denied");
					const [row]: { source: string | null }[] = await tx`
						SELECT CASE WHEN t.work->'initial' IS NULL THEN t.work->>'source' END AS source
						FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id=${taskId}
						${
							conversationId === undefined
								? tx``
								: tx`AND EXISTS (
							SELECT 1 FROM ledger_events e WHERE e.team_id=t.team_id AND e.owner_id=t.owner_id
							AND e.task_id=t.id AND e.conversation_id=${conversationId})`
						}`;
					return (
						row && (row.source === null ? {} : { draftSource: row.source })
					);
				});
			},
			async listCampaignsPage(filter) {
				if (!filter) throw new TaskLedgerError("invalid");
				const { taskId, query = "", limit, cursor } = filter;
				if (!text(taskId).trim()) throw new TaskLedgerError("invalid");
				text(query);
				return transaction(async (tx, actor) => {
					if (!actor.manager || !(await lockOwner(tx, actor.owner, identity)))
						throw new TaskLedgerError("denied");
					const position = pages.open(
						actor,
						speaker,
						identity,
						{ taskId, query },
						limit,
						cursor,
					);
					return read(tx, actor, taskId, query, limit, position);
				});
			},
		};
	}
}

/** A link can be prepared long before dispatch. Order by actual start with the
 * unique task event revision as tie-breaker. Use the admission's xmin, not the
 * link's: even a delayed dispatch with an earlier clock waits for refresh. */
async function read(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
	query: string,
	limit: number,
	{ after, finish }: ReturnType<PageCursors<Position>["open"]>,
): Promise<Page> {
	const boundary = after
		? tx`AND (c.started_at,e.version) < (${after.boundary}::timestamptz,${after.version}::int)
		AND age(c.xmin) > age(pg_snapshot_xmax(${after.snapshot}::pg_snapshot)::xid)
		AND c.xmin NOT IN (SELECT pg_snapshot_xip(${after.snapshot}::pg_snapshot)::xid)`
		: tx``;
	const rows: (Page["campaigns"][number] & Position)[] = await tx`
		SELECT e.conversation_id AS "conversationId", e.task_id AS "taskId", e.session_agent AS agent,
			e.assignment_version AS "assignmentVersion", e.at AS "createdAt", c.started_at AS "startedAt",
			c.title, c.started_at::text AS boundary, e.version,
			pg_current_snapshot()::text AS snapshot
		FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
		JOIN ledger_messages m ON m.id=c.message_id AND m.conversation_id=e.conversation_id
		WHERE e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${taskId} ${boundary}
		AND (${query}='' OR strpos(lower(e.session_agent), lower(${query}))>0
			OR strpos(lower(c.title), lower(${query}))>0 OR strpos(lower(c.description), lower(${query}))>0
			OR strpos(lower(c.handoff), lower(${query}))>0 OR strpos(lower(m.body), lower(${query}))>0)
		ORDER BY c.started_at DESC, e.version DESC LIMIT ${limit + 1}`;
	const last = rows.length > limit ? rows[limit - 1] : undefined;
	return {
		campaigns: rows
			.slice(0, limit)
			.map(({ boundary, version, snapshot, ...item }) => item),
		...finish(
			last && {
				boundary: last.boundary,
				version: last.version,
				snapshot: after?.snapshot ?? last.snapshot,
			},
		),
	};
}

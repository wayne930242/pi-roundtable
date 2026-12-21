import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor } from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import { PageCursors } from "./list-pages.ts";
import { admittedBranch, deliveryName, visible } from "./reads.ts";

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
						SELECT CASE WHEN t.work->'initial' IS NULL AND NOT (${admittedBranch(tx)})
							THEN t.work->>'source' END AS source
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
				const {
					taskId,
					query = "",
					limit,
					cursor,
					includeClosings = false,
					conversationId,
				} = filter;
				if (
					!text(taskId).trim() ||
					typeof includeClosings !== "boolean" ||
					(conversationId !== undefined && !text(conversationId).trim())
				)
					throw new TaskLedgerError("invalid");
				text(query);
				return transaction(async (tx, actor) => {
					if (!actor.manager || !(await lockOwner(tx, actor.owner, identity)))
						throw new TaskLedgerError("denied");
					const position = pages.open(
						actor,
						speaker,
						identity,
						{ taskId, query, includeClosings, conversationId },
						limit,
						cursor,
					);
					return read(
						tx,
						actor,
						taskId,
						query,
						limit,
						position,
						includeClosings,
						conversationId,
					);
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
	includeClosings: boolean,
	conversationId?: string,
): Promise<Page> {
	const boundary = after
		? tx`WHERE ("startedAt",version) < (${after.boundary}::timestamptz,${after.version}::int)`
		: tx``;
	// A closing can commit between pages, even for a much earlier admission.
	// Fence both tables at the same snapshot, before numbering and matching.
	const visibleAtStart = (table: "campaign" | "closing") => {
		const xmin = table === "campaign" ? tx`c.xmin` : tx`x.xmin`;
		return after
			? tx`AND age(${xmin}) > age(pg_snapshot_xmax(${after.snapshot}::pg_snapshot)::xid)
		AND ${xmin} NOT IN (SELECT pg_snapshot_xip(${after.snapshot}::pg_snapshot)::xid)`
			: tx``;
	};
	const rows: (Page["campaigns"][number] &
		Position & { total: number; matches: number; delivery: string | null })[] =
		await tx`
		WITH outings AS (
			SELECT e.conversation_id, e.session_agent AS agent, e.assignment_version AS "assignmentVersion",
				e.at AS "createdAt", c.started_at AS "startedAt", e.version,
				(row_number() OVER (ORDER BY c.dispatch_order))::int AS number
			FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
			WHERE e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${taskId} ${visibleAtStart("campaign")}
		), hits AS (
			SELECT o.*, c.title, c.message_id, left(coalesce(x.result,m.body),160) AS preview, x.conversation_id IS NOT NULL AS closed
			FROM outings o JOIN ledger_campaigns c USING (conversation_id)
			JOIN ledger_messages m ON m.id=c.message_id AND m.conversation_id=o.conversation_id
			LEFT JOIN ledger_campaign_closings x ON x.conversation_id=o.conversation_id ${visibleAtStart("closing")}
			WHERE ${conversationId === undefined ? tx`true` : tx`o.conversation_id=${conversationId}`}
			AND (${query}='' OR strpos(lower(o.agent),lower(${query}))>0
				OR strpos(lower(c.title),lower(${query}))>0 OR strpos(lower(c.description),lower(${query}))>0
				OR strpos(lower(c.handoff),lower(${query}))>0 OR strpos(lower(m.body),lower(${query}))>0
				OR (${includeClosings} AND (strpos(lower(x.result),lower(${query}))>0 OR strpos(lower(x.evidence),lower(${query}))>0
					OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(x.unfinished) item WHERE strpos(lower(item),lower(${query}))>0))))
		), counts AS (SELECT (SELECT count(*)::int FROM outings) AS total, count(*)::int AS matches FROM hits)
		SELECT counts.*, h.conversation_id AS "conversationId", ${taskId}::text AS "taskId", h.agent,
			h."assignmentVersion", h."createdAt", h."startedAt", h.title, h.number, h.closed, h.preview,
			${deliveryName(tx, actor, tx`${taskId}`, tx`NOT h.closed`)} AS delivery,
			h."startedAt"::text AS boundary, h.version, pg_current_snapshot()::text AS snapshot
		FROM counts LEFT JOIN (SELECT * FROM hits ${boundary} ORDER BY "startedAt" DESC, version DESC LIMIT ${limit + 1}) h ON true
		LEFT JOIN ledger_messages m ON m.id=h.message_id AND m.conversation_id=h.conversation_id
		ORDER BY h."startedAt" DESC, h.version DESC`;
	const last = rows.length > limit ? rows[limit - 1] : undefined;
	return {
		total: rows[0]?.total ?? 0,
		matches: rows[0]?.matches ?? 0,
		campaigns: rows
			.slice(0, limit)
			.filter((row) => row.conversationId !== null)
			.map(
				({
					boundary,
					version,
					snapshot,
					total,
					matches,
					delivery,
					...item
				}) => ({
					...item,
					...(delivery !== null && { webhookName: delivery }),
				}),
			),
		...finish(
			last && {
				boundary: last.boundary,
				version: last.version,
				snapshot: after?.snapshot ?? last.snapshot,
			},
		),
	};
}

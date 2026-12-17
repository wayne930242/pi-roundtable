import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor, Book, LedgerHost } from "./access.ts";
import type { campaignAccess } from "./campaign-access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { PageCursors } from "./list-pages.ts";
import { checkStandingClosing } from "./standing-requests.ts";

type Close = NonNullable<TaskLedgerView["closeCampaign"]>;
type Closing = Awaited<ReturnType<Close>>;
type Transaction = <T>(
	operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
) => Promise<T>;

function required(value: string) {
	if (!text(value).trim()) throw new TaskLedgerError("invalid");
	return value;
}

function submission(record: Parameters<Close>[0]) {
	const items = record?.unfinished;
	if (!Array.isArray(items)) throw new TaskLedgerError("invalid");
	return {
		result: required(record.result),
		evidence: required(record.evidence),
		unfinished: Array.from(items, required),
	};
}

/** Use only the original assignment and the submitted fields. Do not join a
 * message, file, source or brief, even to compute a search match. */
function receipts(
	tx: TransactionSQL,
	book: Book,
	taskId: string,
	page = false,
) {
	return tx`SELECT e.task_id AS "taskId", e.conversation_id AS "conversationId",
		e.session_agent AS agent, e.assignment_version AS "assignmentVersion",
		c.closed_at AS "closedAt", c.result, c.evidence, c.unfinished
		${page ? tx`, c.ordinal::text AS boundary` : tx``}
		FROM ledger_events e JOIN ledger_campaign_closings c USING (conversation_id)
		WHERE e.team_id = ${book.team} AND e.owner_id = ${book.owner} AND e.task_id = ${taskId}`;
}

async function one(tx: TransactionSQL, book: Book, taskId: string, id: string) {
	const [row]: Closing[] =
		await tx`${receipts(tx, book, taskId)} AND e.conversation_id = ${id}`;
	return row;
}

/** Already holding the task's write lock. Check replay before applying policy:
 * a lost response must stay recoverable even when new closings are vetoed. */
async function save(
	tx: TransactionSQL,
	actor: Extract<Actor, { manager: false }>,
	{ result, evidence, unfinished }: ReturnType<typeof submission>,
	check: LedgerHost["checkClosing"],
) {
	const { team, owner, taskId, conversationId } = actor;
	const original = await one(tx, actor, taskId, conversationId);
	if (original) {
		if (
			original.result !== result ||
			original.evidence !== evidence ||
			original.unfinished.length !== unfinished.length ||
			original.unfinished.some((item, index) => item !== unfinished[index])
		)
			throw new TaskLedgerError("conflict");
		return original;
	}
	await checkStandingClosing(tx, conversationId);
	await check?.(tx, { team, owner, taskId, conversationId });
	await tx`INSERT INTO ledger_campaign_closings (conversation_id, result, evidence, unfinished)
		VALUES (${conversationId}, ${result}, ${evidence}, ${unfinished}::jsonb)`;
	const receipt = await one(tx, actor, taskId, conversationId);
	if (!receipt) throw new TaskLedgerError("conflict");
	return receipt;
}

export function closingOperations(
	host: LedgerHost,
	campaign: ReturnType<typeof campaignAccess>,
	transaction: Transaction,
	pages: PageCursors<string>,
	speaker: string | undefined,
	identity: IdentityRef | undefined,
): Pick<TaskLedgerView, "closing" | "listClosingsPage" | "closeCampaign"> {
	function authorized<T>(
		taskId: string | undefined,
		operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
	) {
		return transaction(async (tx, actor) => {
			if (actor.manager) {
				if (
					taskId === undefined ||
					!(await lockOwner(tx, actor.owner, identity))
				)
					throw new TaskLedgerError("denied");
				return operation(tx, actor);
			}
			if (taskId !== undefined && actor.taskId !== taskId)
				throw new TaskLedgerError("denied");
			return campaign.run(
				tx,
				actor,
				taskId === undefined ? "write" : "read",
				operation,
			);
		});
	}
	return {
		...(host.campaigns && {
			async closeCampaign(input) {
				const values = submission(input);
				return authorized(undefined, async (tx, actor) => {
					if (actor.manager) throw new TaskLedgerError("denied");
					return save(tx, actor, values, host.checkClosing);
				});
			},
		}),
		async closing(taskId, conversationId) {
			required(taskId);
			required(conversationId);
			return authorized(taskId, (tx, actor) =>
				one(tx, actor, taskId, conversationId),
			);
		},
		async listClosingsPage(filter) {
			if (!filter) throw new TaskLedgerError("invalid");
			const { taskId, limit, cursor, query = "" } = filter;
			required(taskId);
			text(query);
			return authorized(taskId, async (tx, actor) => {
				const { after, finish } = pages.open(
					actor,
					speaker,
					actor.manager ? identity : campaign.identity,
					{ taskId, query },
					limit,
					cursor,
				);
				// Ordinals are assigned under one task lock, so later commits for this task
				// always sort ahead of the cursor, even on identical or regressing clocks.
				const rows: (Closing & { boundary: string })[] = await tx`
					${receipts(tx, actor, taskId, true)}
						${after ? tx`AND c.ordinal < ${after}::bigint` : tx``}
						AND (strpos(lower(c.result), lower(${query})) > 0
							OR strpos(lower(c.evidence), lower(${query})) > 0
							OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(c.unfinished) item
								WHERE strpos(lower(item), lower(${query})) > 0))
						ORDER BY c.ordinal DESC LIMIT ${limit + 1}`;
				const next =
					rows.length > limit ? rows[limit - 1]?.boundary : undefined;
				return {
					closings: rows
						.slice(0, limit)
						.map(({ boundary, ...record }) => record),
					...finish(next),
				};
			});
		},
	};
}

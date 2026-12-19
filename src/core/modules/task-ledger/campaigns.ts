import type { TransactionSQL } from "bun";
import type { Actor } from "./access.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { LiveLink } from "./reads.ts";
import { standingAssignment, standingBrief } from "./standing-review.ts";

type Campaign = NonNullable<
	Awaited<ReturnType<NonNullable<TaskLedgerView["campaign"]>>>
>;

/** Closing does not bump the task version. Read after acquiring the task lock,
 * in a new statement so a closing committed while we waited is visible. */
export async function checkUnclosed(tx: TransactionSQL, id: string) {
	const [closed] =
		await tx`SELECT 1 FROM ledger_campaign_closings WHERE conversation_id = ${id}`;
	if (closed) throw new TaskLedgerError("conflict");
}

/** The caller holds the task lock. A retried opening must not spend the same
 * request on a second link, even when a client has refreshed its task revision. */
export async function checkCampaignRequest(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
	requestId: string,
) {
	const [spent] = await tx`SELECT 1 FROM ledger_turn_requests r
		JOIN ledger_events e USING (conversation_id)
		WHERE r.request_id = ${requestId} AND e.team_id = ${actor.team}
		AND e.owner_id = ${actor.owner} AND e.task_id = ${taskId}`;
	if (spent) throw new TaskLedgerError("conflict");
}

// An older host could prepare a link without a document, or copy the
// current draft without a standing revision. Neither is a confirmation.
function needsStandingBrief(row: LiveLink) {
	return (
		row.standing_request_id !== null &&
		row.work !== null &&
		row.work.initial?.conversationId !== row.conversation_id &&
		row.campaign_brief_version === null
	);
}

/** Check before recording input or committing a reopen. Already admitted
 * outings keep their own pin, including after a host upgrade. */
export async function checkPreparedLink(tx: TransactionSQL, row: LiveLink) {
	if (!needsStandingBrief(row)) return;
	const [allowed] =
		await tx`SELECT 1 FROM ledger_campaigns WHERE conversation_id=${row.conversation_id}
		UNION ALL SELECT 1 ${standingAssignment(tx, row)} LIMIT 1`;
	if (!allowed) throw new TaskLedgerError("conflict");
}

async function authorizedBrief(
	tx: TransactionSQL,
	row: LiveLink,
): Promise<Campaign["brief"]> {
	if (row.campaign_brief_version !== null && row.campaign_document !== null)
		return {
			version: row.campaign_brief_version,
			title: "",
			description: row.campaign_document,
			handoff: "",
		};
	if (row.campaign_document !== null && row.standing_request_id) {
		const [scheduled]: { version: number }[] =
			await tx`SELECT s.brief_version AS version
			FROM ledger_standing_dispatches f JOIN ledger_standing_schedules s USING (request_id,slot)
			WHERE f.conversation_id=${row.conversation_id} AND f.request_id=${row.standing_request_id}`;
		if (scheduled)
			return {
				...scheduled,
				title: "",
				description: row.campaign_document,
				handoff: "",
			};
	}
	if (needsStandingBrief(row)) {
		const approved = await standingBrief(tx, row);
		if (!approved) throw new TaskLedgerError("conflict");
		return {
			version: approved.briefVersion,
			title: "",
			description: approved.document,
			handoff: "",
		};
	}
	// A stopped draft link has an old confirmation but no outing. A later
	// standing decision supersedes that document, not an actual campaign or a
	// newer explicit handoff. The live link still has this assignment, so the
	// decision's edit immediately followed the reviewed revision (no assign).
	if (
		row.standing_request_id &&
		(row.campaign_document !== null ||
			row.work?.initial?.conversationId === row.conversation_id)
	) {
		const [confirmed]: { version: number; description: string }[] = await tx`
			SELECT (settings->>'taskVersion')::int + 1 AS version, settings->>'document' AS description
			FROM ledger_standing_decisions WHERE request_id=${row.standing_request_id}
			AND (settings->>'taskVersion')::int >= ${row.link_version}`;
		if (confirmed) return { ...confirmed, title: "", handoff: "" };
	}
	// The repeat's link follows its confirmed revision by exactly one event.
	if (row.campaign_document !== null)
		return {
			version: row.link_version - 1,
			title: "",
			description: row.campaign_document,
			handoff: "",
		};
	const initial = row.work?.initial;
	if (initial?.assignmentVersion === row.assignment_version)
		return {
			version: initial.version,
			title: "",
			description: initial.document,
			handoff: "",
		};
	const { version, title, description, handoff } = row;
	return { version, title, description, handoff };
}

/** Stage under the dispatch locks, never at publication. An earlier cancelled input
 * remains in history but cannot become the opening, even if its text is identical. */
export async function admitCampaign(
	tx: TransactionSQL,
	row: LiveLink,
	requestId: string,
	turnId: string,
) {
	const id = row.conversation_id;
	const [existing] =
		await tx`SELECT 1 FROM ledger_campaigns WHERE conversation_id = ${id}`;
	if (existing) return false;
	const brief = await authorizedBrief(tx, row);
	const [created] = await tx`INSERT INTO ledger_campaigns
		(conversation_id, request_id, message_id, brief_version, title, description, handoff, admitted_version)
		SELECT ${id}, ${requestId}, m.id, ${brief.version}, ${brief.title}, ${brief.description}, ${brief.handoff}, ${row.version}
		FROM ledger_messages m WHERE m.conversation_id = ${id} AND m.turn_id = ${turnId}
		AND m.role <> 'assistant' RETURNING 1`;
	if (!created) throw new TaskLedgerError("denied");
	if (row.standing_request_id)
		await tx`INSERT INTO ledger_standing_outings (conversation_id,request_id)
			VALUES (${id},${row.standing_request_id})`;
	return true;
}

/** Same manager and history scope as the opening message. Neither the request id,
 * the lease nor any source locator belongs in a campaign receipt. */
export async function readCampaign(
	tx: TransactionSQL,
	actor: Actor,
	id: string,
	taskId?: string,
): Promise<Campaign | undefined> {
	if (!actor.manager) throw new TaskLedgerError("denied");
	const [row]: Campaign[] =
		await tx`SELECT e.conversation_id AS "conversationId", e.task_id AS "taskId",
		e.session_agent AS agent, e.assignment_version AS "assignmentVersion", e.at AS "createdAt",
		c.started_at AS "startedAt",
		jsonb_build_object('turnId', m.turn_id, 'role', m.role, 'text', m.body) AS opening,
		jsonb_build_object('version', c.brief_version, 'title', c.title, 'description', c.description, 'handoff', c.handoff) AS brief
		FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
		JOIN ledger_messages m ON m.id = c.message_id AND m.conversation_id = e.conversation_id
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner} AND e.conversation_id = ${id}
		${taskId === undefined ? tx`` : tx`AND e.task_id = ${taskId}`}
		FOR KEY SHARE OF e`;
	return row;
}

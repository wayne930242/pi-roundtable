import { useCallback, useMemo, useState } from "react";
import type {
	CampaignRecord,
	CampaignRow,
	TaskSummaryView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { invalidateRequest } from "./standing-preflight.ts";
import { currentAssignment, sameLink, taskPath } from "./task-board-model.ts";
import { type TaskGrant, useRead } from "./task-board-reads.ts";
import { rememberClosing } from "./task-closings.ts";
import { targetKey } from "./task-view.ts";
import type { TaskTarget } from "./task-workspace.ts";
import { setAvailability, useWorkVisit } from "./work-return.ts";

export const campaignPath = (id: string) => `${taskPath(id)}/campaign-history`;
function validCampaignRow(row: CampaignRow) {
	return (
		Number.isSafeInteger(row.number) &&
		row.number > 0 &&
		typeof row.closed === "boolean" &&
		typeof row.preview === "string" &&
		Number.isFinite(Date.parse(row.startedAt))
	);
}
export function campaignSession(task: TaskSummaryView, row: CampaignRow) {
	return (
		row.taskId === task.id &&
		validCampaignRow(row) &&
		task.sessions.find((link) => sameLink(row, link))
	);
}
export function canAsk(task: TaskSummaryView, row: CampaignRow) {
	return task.status === "open" && currentAssignment(task, row);
}

export async function readCampaignRecord(
	grant: TaskGrant,
	link: TaskTarget & { agent: string },
	signal: AbortSignal,
) {
	const record = await grant.access<CampaignRecord>(
		`${campaignPath(link.taskId)}/${encodeURIComponent(link.conversationId)}`,
		signal,
	);
	if (
		!sameLink(link, record) ||
		record.closed !== !!record.closing ||
		!Number.isSafeInteger(record.total) ||
		record.total < record.number ||
		(record.closing &&
			(!sameLink(link, record.closing) ||
				!Number.isFinite(Date.parse(record.closing.closedAt)) ||
				typeof record.closing.result !== "string" ||
				typeof record.closing.evidence !== "string" ||
				!Array.isArray(record.closing.unfinished) ||
				!record.closing.unfinished.every((item) => typeof item === "string")))
	)
		throw new ApiFailure(t("Task unavailable."), undefined, 404);
	return record;
}

/** Read by the selected link even if its row isn't on the current page. A failed
 * recheck hides the old receipt, not just its buttons. A probe from an ordinary
 * chat must neither revoke nor restore that chat: it may predate campaigns. */
export function useCampaignRecord(
	grant: TaskGrant,
	cause: object,
	task: TaskSummaryView | undefined,
	target?: string | { probe: string },
	revision = 0,
) {
	const board = useWorkVisit()?.memory.board;
	const probe = typeof target === "object";
	const cid = probe ? target.probe : target;
	const session = task?.sessions.find(
		(link) => link.conversationId === cid && link.taskId === task.id,
	);
	const { taskId, conversationId, assignmentVersion, agent } = session ?? {};
	const [held, set] = useState<{
		grant: TaskGrant;
		selection: object;
		record: CampaignRecord;
		taskToken?: symbol;
		linkToken?: symbol;
	}>();
	const selection = useMemo(
		() => ({ taskId, conversationId, assignmentVersion, agent, revision }),
		[taskId, conversationId, assignmentVersion, agent, revision],
	);
	const load = useMemo(() => {
		if (!taskId || !conversationId || !assignmentVersion || !agent) return;
		const link = { taskId, conversationId, assignmentVersion, agent };
		const key = targetKey(link);
		return async (signal: AbortSignal) => {
			const taskToken = board?.revocations.get(`task:${taskId}`);
			const linkToken = board?.revocations.get(key);
			try {
				const record = await readCampaignRecord(grant, link, signal);
				return { grant, selection, record, taskToken, linkToken };
			} catch (error) {
				if (!signal.aborted && grant.active()) invalidateRequest(grant, link);
				if (
					!probe &&
					!signal.aborted &&
					grant.active() &&
					board &&
					error instanceof ApiFailure &&
					error.status === 404 &&
					linkToken === board.revocations.get(key)
				)
					setAvailability(board, key, false);
				throw error;
			}
		};
	}, [
		grant,
		taskId,
		conversationId,
		assignmentVersion,
		agent,
		board,
		probe,
		selection,
	]);
	const accept = useCallback(
		(result: NonNullable<typeof held>) => {
			const { record, grant, linkToken, taskToken } = result;
			const key = targetKey(record);
			if (
				board?.revocations.get(key) === linkToken &&
				board?.revocations.get(`task:${record.taskId}`) === taskToken
			) {
				if (!probe && board) setAvailability(board, key, true);
				const valid = validCampaignRow(record);
				if (!valid || record.closed || record.closing !== null)
					invalidateRequest(grant, record);
				// A receipt can beat both an open transcript and a delayed POST check.
				if (valid && record.closed)
					rememberClosing(board, record, grant.connects);
			}
			set(result);
		},
		[board, probe],
	);
	const failed = useRead(grant, cause, load, accept);
	const current =
		held?.grant === grant &&
		held.selection === selection &&
		session &&
		sameLink(session, held.record)
			? held
			: undefined;
	const denied =
		!!cid &&
		(failed ||
			!task ||
			!session ||
			(!!current &&
				(!campaignSession(task, current.record) ||
					board?.revocations.get(`task:${task.id}`) !== current.taskToken ||
					board?.revocations.get(targetKey(current.record)) !==
						current.linkToken)));
	const record = denied ? undefined : current?.record;
	return { denied, record };
}

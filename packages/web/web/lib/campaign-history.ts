import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import type {
	CampaignRecord,
	CampaignRow,
	TaskSummaryView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { currentAssignment, sameLink, taskPath } from "./task-board-model.ts";
import { type TaskGrant, useRead } from "./task-board-reads.ts";
import { targetKey } from "./task-view.ts";
import { setAvailability, useWorkVisit } from "./work-return.ts";

export const campaignPath = (id: string) => `${taskPath(id)}/campaign-history`;
export function campaignSession(task: TaskSummaryView, row: CampaignRow) {
	return (
		row.taskId === task.id &&
		Number.isSafeInteger(row.number) &&
		row.number > 0 &&
		typeof row.closed === "boolean" &&
		typeof row.preview === "string" &&
		Number.isFinite(Date.parse(row.startedAt)) &&
		task.sessions.find((link) => sameLink(row, link))
	);
}
export function canAsk(task: TaskSummaryView, row: CampaignRow) {
	return task.status === "open" && currentAssignment(task, row);
}

/** Read by the selected link even if its row isn't on the current page. A failed
 * recheck hides the old receipt, not just its buttons. */
export function useCampaignRecord(
	grant: TaskGrant,
	cause: object,
	task: TaskSummaryView,
	cid?: string,
	revision = 0,
) {
	const board = useWorkVisit()?.memory.board;
	const session = task.sessions.find(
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
				const record = await grant.access<CampaignRecord>(
					`${campaignPath(taskId)}/${encodeURIComponent(conversationId)}`,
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
							!record.closing.unfinished.every(
								(item) => typeof item === "string",
							)))
				)
					throw new ApiFailure(t("Task unavailable."), undefined, 404);
				return { grant, selection, record, taskToken, linkToken };
			} catch (error) {
				if (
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
		selection,
	]);
	const accept = useCallback(
		(result: NonNullable<typeof held>) => {
			if (
				board &&
				board.revocations.get(targetKey(result.record)) === result.linkToken
			)
				setAvailability(board, targetKey(result.record), true);
			set(result);
		},
		[board],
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
			!session ||
			(!!current &&
				(!campaignSession(task, current.record) ||
					board?.revocations.get(`task:${task.id}`) !== current.taskToken ||
					board?.revocations.get(targetKey(current.record)) !==
						current.linkToken)));
	const record = denied ? undefined : current?.record;
	// A numbered receipt can beat an older history response for the same link.
	useLayoutEffect(() => {
		if (record?.closed && board)
			board.closedCampaigns.set(targetKey(record), {
				agent: record.agent,
				connects: grant.connects,
			});
	}, [board, grant, record]);
	return { denied, record };
}

import { useCallback, useMemo, useState } from "react";
import type { TaskHistoryView, TaskSessionView } from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { invalidateRequest } from "./standing-preflight.ts";
import {
	chatPath,
	type Listing,
	sameLink,
	taskMessage,
} from "./task-board-model.ts";
import { rememberClosing, useKnownClosing } from "./task-closings.ts";
import type { TaskGrant } from "./task-grant.ts";
import { useRead } from "./task-read.ts";
import { matchesTarget, targetKey, targetOf } from "./task-view.ts";
import type { TaskHistory, TaskMessage, TaskTarget } from "./task-workspace.ts";
import { setAvailability, useWorkVisit } from "./work-return.ts";

type CompleteHistory = Extract<TaskHistory, { messages: unknown }>;
interface LoadedHistory extends Listing<CompleteHistory> {
	grant: TaskGrant;
	agent: string;
}

/** The server cursor moves forward from the oldest message. Check every page before publishing any file. */
export function useHistory(
	grant: TaskGrant,
	cause: object,
	session: TaskSessionView | undefined,
	ended?: (began: number) => void,
) {
	const board = useWorkVisit()?.memory.board;
	const [history, setHistory] = useState<LoadedHistory>();
	const current = useCallback(
		(target: TaskTarget, revocations: Listing<TaskHistory>["revocations"]) =>
			[`task:${target.taskId}`, targetKey(target)].every(
				(key) => board?.revocations.get(key) === revocations?.get(key),
			),
		[board],
	);
	const receive = useCallback(
		(result: LoadedHistory) => {
			if (!current(result.value, result.revocations)) return;
			if (board) setAvailability(board, targetKey(result.value), true);
			setHistory(result);
		},
		[board, current],
	);
	// A new preview is an invalidation, not a different conversation.
	const { conversationId, taskId, assignmentVersion, agent } = session ?? {};
	const load = useMemo(() => {
		if (!conversationId || !taskId || assignmentVersion === undefined || !agent)
			return;
		const target = { conversationId, taskId, assignmentVersion, agent };
		return async (signal: AbortSignal): Promise<LoadedHistory> => {
			const key = targetKey(target);
			const revocations = board?.revocations;
			const messages: TaskMessage[] = [];
			const cursors = new Set<string>();
			const path = `${chatPath(target)}/history?limit=25`;
			let after: string | undefined;
			let campaignClosed: true | undefined;
			let requiresReassignment: true | undefined;
			do {
				const page: TaskHistoryView = await grant
					.access<TaskHistoryView>(
						after ? `${path}&after=${encodeURIComponent(after)}` : path,
						signal,
					)
					.catch((error: unknown) => {
						if (
							!signal.aborted &&
							grant.active() &&
							board &&
							current(target, revocations) &&
							error instanceof ApiFailure &&
							error.status === 404
						) {
							setHistory(undefined);
							setAvailability(board, key, false);
						}
						throw error;
					});
				if (
					!current(target, revocations) ||
					!sameLink(target, page.session) ||
					(page.next && cursors.has(page.next))
				)
					throw new ApiFailure(t("Task unavailable."));
				requiresReassignment ||= page.requiresReassignment;
				if (page.campaignClosed && !campaignClosed) {
					campaignClosed = true;
					// Retire the open composer now, without exposing a partial transcript.
					if (page.next)
						setHistory((old) => (old?.value.campaignClosed ? old : undefined));
					rememberClosing(board, target, grant.connects);
				}
				for (const message of page.messages)
					messages.push(taskMessage(target, message));
				after = page.next;
				if (after) cursors.add(after);
			} while (after);
			const value = {
				...targetOf(target),
				messages,
				campaignClosed,
				requiresReassignment,
			};
			return { value, revocations, agent, grant };
		};
	}, [conversationId, taskId, assignmentVersion, agent, grant, board, current]);
	const reject = useCallback(() => {
		if (conversationId && taskId && assignmentVersion !== undefined && agent)
			invalidateRequest(grant, {
				conversationId,
				taskId,
				assignmentVersion,
				agent,
			});
	}, [grant, conversationId, taskId, assignmentVersion, agent]);
	const error = useRead(grant, cause, load, receive, reject, ended);
	const closed = useKnownClosing(board, session, grant.connects);
	if (!session) return;
	if (error || board?.unavailable.has(targetKey(session)))
		return {
			...targetOf(session),
			error: t("Could not load this conversation."),
		};
	if (
		history?.grant !== grant ||
		!current(session, history.revocations) ||
		history.agent !== session.agent ||
		!matchesTarget(session, history.value)
	)
		return;
	return closed
		? { ...history.value, campaignClosed: true as const }
		: history.value;
}

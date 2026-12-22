import { useCallback, useLayoutEffect, useRef } from "react";
import type { TaskHistoryView, TaskSessionView } from "../../src/api-types.ts";
import { chatPath, sameLink, taskMessage } from "./task-board-model.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import { matchesTarget, targetKey, targetOf } from "./task-view.ts";
import type { TaskHistory, TaskMessage, TaskTarget } from "./task-workspace.ts";
import { type taskMemory, useWorkVisit } from "./work-return.ts";

/** Where a conversation ended when a send went out: only a message after it can be that send. */
export interface Before {
	/** The last message; none in an empty conversation. */
	last: string | undefined;
}

export interface Sent extends Before {
	/** What was written; a handoff, which the host words itself, has none. */
	text: string | undefined;
}

/** A send whose turn failed or whose answer was cut off, and that no read of its conversation has shown yet. */
export interface Unread extends Sent {
	link: TaskTarget;
}

/** A conversation made for this very send. */
export const EMPTY: Before = { last: undefined };

const messagesOf = (
	history: TaskHistory | undefined,
	link: TaskTarget,
): readonly TaskMessage[] | undefined =>
	history && "messages" in history && matchesTarget(link, history)
		? history.messages
		: undefined;

/** An equal message from before, as one read in by scrolling up, is never taken for the send. */
function has(
	messages: readonly TaskMessage[] | undefined,
	{ text, last }: Sent,
): boolean {
	const end = messages?.findIndex(({ id }) => id === last) ?? -1;
	if (!messages || (last !== undefined && end < 0)) return false;
	return messages
		.slice(end + 1)
		.some((one) =>
			text === undefined
				? one.from === "handoff"
				: one.from === "you" && one.text === text,
		);
}

/** The boxes a send into this conversation can have come from. */
const boxesOf = (link: TaskTarget) => [
	targetKey(link),
	JSON.stringify([link.taskId, link.assignmentVersion]),
	JSON.stringify({ ...targetOf(link), mode: "followup" }),
];

/** Whether the send still waits for its answer to come back to its box. */
const under = (
	{ drafts }: ReturnType<typeof taskMemory>,
	{ link, text }: Unread,
) =>
	boxesOf(link).some((key) => {
		const draft = drafts.get(key);
		return draft?.status === "sending" && draft.text === text;
	});

/** Takes a failed send out of its box. Words that were changed since are another message. */
function drop(
	{ drafts, changed }: ReturnType<typeof taskMemory>,
	{ link, text }: Unread,
) {
	for (const key of boxesOf(link)) {
		const draft = drafts.get(key);
		if (draft?.status === "failed" && draft.text === text) drafts.delete(key);
	}
	changed.emit();
}

/**
 * Whether the host has the words of a send whose turn it says has failed, or whose answer went with
 * the connection. Then the conversation and the page's card say it all. Until a read of the conversation shows them, the send counts as not gone out,
 * and the first later read that does takes it back out of the box and calls `settled` with its lock.
 */
export function useTaskSent(
	{
		grant,
		history,
		tellsFailure,
	}: Pick<ReturnType<typeof useTaskBook>, "grant" | "history" | "tellsFailure">,
	settled: (key: string) => void,
) {
	const board = useWorkVisit()?.memory.board;
	const shown = useRef(history);
	useLayoutEffect(() => {
		shown.current = history;
		for (const sent of board?.unread ?? []) {
			if (!board || !has(messagesOf(history, sent.link), sent)) continue;
			if (under(board, sent)) continue;
			board.unread.delete(sent);
			drop(board, sent);
			settled(targetKey(sent.link));
		}
	});
	/** Where a conversation ends now; undefined where it is not read. */
	const before = (link: TaskTarget): Before | undefined => {
		const messages = messagesOf(history, link);
		return messages && { last: messages.at(-1)?.id };
	};
	const kept = useCallback(
		async (
			link: TaskSessionView,
			text: string | undefined,
			before: Before | undefined,
		): Promise<boolean> => {
			if (!tellsFailure || !before) return false;
			const sent = { ...before, text };
			const seen = () => has(messagesOf(shown.current, link), sent);
			if (seen()) return true;
			try {
				const { session, messages } = await grant.access<TaskHistoryView>(
					`${chatPath(link)}/history?limit=25&latest=1`,
				);
				if (
					sameLink(link, session) &&
					has(
						messages.map((one) => taskMessage(link, one)),
						sent,
					)
				)
					return true;
			} catch {
				// Not read is not known: the words go back to the box.
			}
			if (seen()) return true;
			board?.unread.add({ ...sent, link });
			return false;
		},
		[tellsFailure, grant, board],
	);
	/** The connection went while a turn ran, as on a phone that sleeps: the next read tells whether the words arrived. */
	const cutOff = (
		link: TaskTarget,
		text: string | undefined,
		before: Before | undefined,
	) => {
		if (text !== undefined && before)
			board?.unread.add({ ...before, text, link });
	};
	return { before, kept, cutOff };
}

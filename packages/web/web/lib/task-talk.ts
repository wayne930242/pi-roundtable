import { useCallback, useMemo, useReducer, useRef } from "react";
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
import { targetKey, targetOf } from "./task-view.ts";
import type { TaskHistory, TaskMessage } from "./task-workspace.ts";
import { setAvailability, useWorkVisit } from "./work-return.ts";

const PAGE = 25;
/** How many conversations stay read, so one shown again stands at once and is refreshed after. */
const KEPT = 8;

/** The newest messages of a conversation without a gap, as far back as the person read. */
interface Held {
	grant: TaskGrant;
	revocations: Listing<unknown>["revocations"];
	target: TaskSessionView;
	messages: TaskMessage[];
	/** Older messages than the first one, by the host's cursor. */
	earlier: string | undefined;
	campaignClosed: true | undefined;
	requiresReassignment: true | undefined;
}

type Target = Pick<
	TaskSessionView,
	"taskId" | "assignmentVersion" | "conversationId" | "agent"
>;

export interface TaskTalk {
	history: TaskHistory | undefined;
	/** The last read failed; what was read before still shows. */
	failed: boolean;
	/** There is more to read above the first message. */
	earlier: boolean;
	older(): Promise<void>;
}

/** A conversation read back from its newest message, one page at a time as the person scrolls up. */
export function useTaskTalk(
	grant: TaskGrant,
	cause: object,
	session: TaskSessionView | undefined,
	ended?: (began: number) => void,
): TaskTalk {
	const board = useWorkVisit()?.memory.board;
	const kept = useRef(new Map<string, Held>());
	const [, redraw] = useReducer((n: number) => n + 1, 0);
	const { conversationId, taskId, assignmentVersion, agent } = session ?? {};
	const target = useMemo(
		(): Target | undefined =>
			conversationId && taskId && assignmentVersion !== undefined && agent
				? { conversationId, taskId, assignmentVersion, agent }
				: undefined,
		[conversationId, taskId, assignmentVersion, agent],
	);
	/** Whether nothing refused the task or this conversation since `revocations`. */
	const readable = useCallback(
		(one: Target, revocations: Held["revocations"]) =>
			[`task:${one.taskId}`, targetKey(one)].every(
				(key) => board?.revocations.get(key) === revocations?.get(key),
			),
		[board],
	);
	const heldOf = useCallback(
		(one: Target) => {
			const held = kept.current.get(targetKey(one));
			return held?.grant === grant &&
				sameLink(one, held.target) &&
				readable(one, held.revocations)
				? held
				: undefined;
		},
		[grant, readable],
	);
	const keep = useCallback((held: Held) => {
		const key = targetKey(held.target);
		kept.current.delete(key);
		kept.current.set(key, held);
		for (const old of kept.current.keys())
			if (kept.current.size > KEPT) kept.current.delete(old);
		redraw();
	}, []);
	const page = useCallback(
		async (
			one: Target,
			revocations: Held["revocations"],
			from: string,
			signal: AbortSignal | undefined,
		) => {
			let read: TaskHistoryView;
			try {
				read = await grant.access<TaskHistoryView>(
					`${chatPath(one)}/history?limit=${PAGE}&${from}`,
					signal,
				);
			} catch (error) {
				if (
					!signal?.aborted &&
					grant.active() &&
					board &&
					readable(one, revocations) &&
					error instanceof ApiFailure &&
					error.status === 404
				) {
					kept.current.delete(targetKey(one));
					setAvailability(board, targetKey(one), false);
				}
				throw error;
			}
			if (!readable(one, revocations) || !sameLink(one, read.session))
				throw new ApiFailure(t("Task unavailable."));
			return {
				...read,
				turns: read.messages.map((message) => taskMessage(one, message)),
			};
		},
		[grant, board, readable],
	);
	const load = useMemo(() => {
		if (!target) return;
		return async (signal: AbortSignal): Promise<Held> => {
			const revocations = board?.revocations;
			const newest = await page(target, revocations, "latest=1", signal);
			let { earlier } = newest;
			let messages = newest.turns;
			const known = new Set(heldOf(target)?.messages.map(({ id }) => id));
			// What came since can be more than a page, so read back until it meets what is held.
			const seen = new Set<string>();
			while (
				earlier &&
				known.size &&
				!messages.some(({ id }) => known.has(id))
			) {
				if (seen.has(earlier)) throw new ApiFailure(t("Task unavailable."));
				seen.add(earlier);
				const more = await page(
					target,
					revocations,
					`before=${encodeURIComponent(earlier)}`,
					signal,
				);
				messages = [...more.turns, ...messages];
				earlier = more.earlier;
			}
			// The person may have read further back while this was on its way.
			const held = heldOf(target);
			const meets =
				held?.messages.findIndex(({ id }) => id === messages[0]?.id) ?? -1;
			if (held && meets > 0) {
				messages = [...held.messages.slice(0, meets), ...messages];
				earlier = held.earlier;
			}
			return {
				grant,
				revocations,
				target: newest.session,
				messages,
				earlier,
				campaignClosed: newest.campaignClosed,
				requiresReassignment: newest.requiresReassignment,
			};
		};
	}, [target, page, heldOf, grant, board]);
	const receive = useCallback(
		(held: Held) => {
			if (!readable(held.target, held.revocations)) return;
			if (board) setAvailability(board, targetKey(held.target), true);
			if (held.campaignClosed)
				rememberClosing(board, held.target, grant.connects);
			keep(held);
		},
		[board, grant, keep, readable],
	);
	const reject = useCallback(() => {
		if (target) invalidateRequest(grant, target);
	}, [grant, target]);
	const failed = useRead(grant, cause, load, receive, reject, ended);
	const closed = useKnownClosing(board, session, grant.connects);
	const reading = useRef(new Set<string>());
	const older = useCallback(async () => {
		const held = target && heldOf(target);
		if (!target || !held?.earlier) return;
		const cursor = held.earlier;
		const key = `${targetKey(target)} ${cursor}`;
		if (reading.current.has(key)) return;
		reading.current.add(key);
		try {
			const more = await page(
				target,
				held.revocations,
				`before=${encodeURIComponent(cursor)}`,
				undefined,
			);
			const now = heldOf(target);
			if (now?.earlier !== cursor) return;
			keep({
				...now,
				messages: [...more.turns, ...now.messages],
				earlier: more.earlier === cursor ? undefined : more.earlier,
			});
		} catch {
			// The way to ask for it again stays above the first message.
			redraw();
		} finally {
			reading.current.delete(key);
		}
	}, [target, heldOf, page, keep]);
	const held = target && heldOf(target);
	const refused = !!target && board?.unavailable.has(targetKey(target));
	let history: TaskHistory | undefined;
	if (target && (refused || (failed && !held)))
		history = {
			...targetOf(target),
			error: t("Could not load this conversation."),
		};
	else if (held)
		history = {
			...targetOf(held.target),
			messages: held.messages,
			campaignClosed: closed ? true : held.campaignClosed,
			requiresReassignment: held.requiresReassignment,
		};
	return {
		history,
		failed: failed && !!held && !refused,
		earlier: !!held?.earlier,
		older,
	};
}

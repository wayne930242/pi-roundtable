import {
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	ServerFrame,
	TaskDetailView,
	TaskSummaryView,
	TasksView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import type { CampaignLink } from "./campaign-link.ts";
import { frameListeners, invalidatesTasks } from "./frame-taps.ts";
import { useLive } from "./live.ts";
import { translate as t } from "./messages.ts";
import {
	invalidateRequest,
	observeListing,
	observeTask,
} from "./standing-preflight.ts";
import {
	currentAssignment,
	type Listing,
	mergeBook,
	replaceTask,
	taskPath,
	visibleTasks,
} from "./task-board-model.ts";
import { usePresentSession } from "./task-choice.ts";
import { type TaskGrant, useGrant } from "./task-grant.ts";
import { useHistory } from "./task-history-reads.ts";
import { useTaskOrigins } from "./task-origins.ts";
import { useRead } from "./task-read.ts";
import { PrimaryStatus, useTaskStatus } from "./task-status.ts";
import { useTaskTalk } from "./task-talk.ts";
import {
	allowsNewConversation,
	matchesTarget,
	selectTask,
	targetOf,
} from "./task-view.ts";
import { setAvailability, useWorkVisit } from "./work-return.ts";

export const listing = "tasks?previews=1&limit=25";

export type { Listing, TaskGrant };
export { useRead };

export function useTaskBook(
	owner: string,
	routeKey: string | undefined,
	rail = false,
	campaign?: CampaignLink,
	/** The list it reads. One of the open tasks alone does not hold every task a link can name. */
	path = listing,
	/** The steady shell shows a task from its list until the task itself is read; `talk` says its conversation is what is open. */
	steady?: { talk: boolean },
) {
	const { grant, denied } = useGrant(owner);
	const board = useWorkVisit()?.memory.board;
	const origins = useTaskOrigins(grant);
	const { begin, project } = origins;
	const [snapshot, setBook] = useState<
		Listing<TasksView> & { grant: TaskGrant }
	>();
	const accepted = snapshot?.grant;
	// A direct room is not the coordinator. Its sidebar needs task status only
	// after the workspace listing itself has been authorized for this login.
	const primary = useContext(PrimaryStatus);
	const local = useTaskStatus(
		primary === undefined && !denied && (!rail || accepted === grant),
	);
	const cards = primary ?? local;
	const { version } = useLive();
	const [revision, setRevision] = useState(0);
	const refresh = useCallback(() => setRevision((n) => n + 1), []);
	// Both shared and local snapshots refresh alongside the list. Reading the list
	// on the frame and again when the cards arrive would repeat every page.
	useEffect(() => {
		function invalidate(frame: ServerFrame) {
			if (invalidatesTasks(frame)) refresh();
		}
		frameListeners.add(invalidate);
		return () => {
			frameListeners.delete(invalidate);
		};
	}, [refresh]);
	const cause = useMemo(() => ({ revision, version }), [revision, version]);
	const listed = useMemo(
		() => visibleTasks(snapshot, board?.revocations),
		[snapshot, board?.revocations],
	);
	// A pre-create list can omit an acknowledged task entirely, so comparing
	// task versions isn't enough. Each write also requests a fresh listing.
	const writes = useRef(0);
	const save = useCallback((task: TaskSummaryView) => {
		writes.current++;
		setBook((held) => {
			const value = replaceTask(held?.value, task);
			return held && value ? { ...held, value } : held;
		});
	}, []);
	const list = useCallback(
		async (signal: AbortSignal) => ({
			at: writes.current,
			revocations: board?.revocations,
			observe: begin(board?.revocations),
			value: await grant.access<TasksView>(path, signal),
		}),
		[grant, board, begin, path],
	);
	const receive = useCallback(
		({ at, value, revocations, observe }: Awaited<ReturnType<typeof list>>) => {
			if (at !== writes.current) return;
			observeListing(grant, value);
			observe(value);
			setBook((held) => ({
				grant,
				revocations,
				value: mergeBook(
					held?.grant === grant ? visibleTasks(held, revocations) : undefined,
					value,
				),
			}));
		},
		[grant],
	);
	const reject = useCallback(() => invalidateRequest(grant), [grant]);
	const failed = useRead(grant, cause, list, receive, reject);
	const current = grant === accepted ? listed : undefined;
	const first = selectTask(current?.tasks ?? [], routeKey);
	const id = routeKey?.startsWith("task:")
		? routeKey.slice(5)
		: (first?.taskId ?? (routeKey && board?.bindings.get(routeKey)));
	// Old bookmarks identify a conversation, not a page. Finish one walk under
	// this grant; a miss or failure can then try the newest first page once.
	const partial = path !== listing;
	const key =
		!denied && !id && current && (partial || (current.more && current.cursor))
			? routeKey
			: undefined;
	const latest = useRef(current);
	useLayoutEffect(() => {
		latest.current = current;
	}, [current]);
	const [resolved, setResolved] = useState<{
		key: string;
		grant: TaskGrant;
		id?: string;
	}>();
	const locate = useMemo(() => {
		if (!key) return;
		// A queued refresh needs no second scan once we know which detail to check.
		let ownerId: string | undefined;
		return async (signal: AbortSignal) => {
			const seen = new Set<string>();
			const read = async (cursor?: string) => {
				if (cursor) {
					if (seen.has(cursor)) throw new ApiFailure(t("Task unavailable."));
					seen.add(cursor);
				}
				const page: TasksView = await grant.access(
					listing + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""),
					signal,
				);
				ownerId = selectTask(page.tasks, key)?.taskId;
				return page.more ? page.cursor : undefined;
			};
			// The newest first page was already searched, unless it was one of another list.
			let next = partial
				? ownerId
					? undefined
					: await read()
				: latest.current?.cursor;
			while (next && !ownerId) next = await read(next);
			return { key, grant, id: ownerId };
		};
	}, [key, grant, partial]);
	const locateFailed = useRead(grant, current ?? cause, locate, setResolved);
	const selectedId =
		id ??
		(resolved?.key === routeKey && resolved?.grant === grant
			? resolved.id
			: undefined);
	const [heldDetail, setDetail] = useState<{
		grant: TaskGrant;
		value: TaskDetailView;
	}>();
	const [check, setCheck] = useState(0);
	const recheck = useCallback(() => {
		setDetail(undefined);
		setCheck((n) => n + 1);
	}, []);
	useLayoutEffect(() => {
		setDetail((held) => (held?.value.id === selectedId ? held : undefined));
	}, [selectedId]);
	const detail =
		heldDetail?.grant === grant &&
		heldDetail.value.id === selectedId &&
		!board?.unavailable.has(`task:${selectedId}`)
			? heldDetail.value
			: undefined;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a rejected confirmation invalidates reads already in flight
	const loadDetail = useMemo(
		() =>
			selectedId
				? async (signal: AbortSignal) => {
						try {
							const key = `task:${selectedId}`;
							const token = board?.revocations.get(key);
							const observe = begin(board?.revocations);
							const value = await grant.access<TaskDetailView>(
								taskPath(selectedId),
								signal,
							);
							if (board?.revocations.get(key) !== token)
								throw new ApiFailure(t("Task unavailable."));
							if (value.id !== selectedId)
								throw new ApiFailure(t("Task unavailable."), undefined, 404);
							return { value, observe };
						} catch (error) {
							if (
								!signal.aborted &&
								grant.active() &&
								board &&
								error instanceof ApiFailure &&
								error.status === 404
							) {
								setDetail(undefined);
								setAvailability(board, `task:${selectedId}`, false);
							}
							throw error;
						}
					}
				: undefined,
		[selectedId, grant, board, check, begin],
	);
	const receiveDetail = useCallback(
		({
			value,
			observe,
		}: Awaited<ReturnType<NonNullable<typeof loadDetail>>>) => {
			observeTask(grant, value);
			observe({ tasks: [value] });
			setDetail((held) =>
				held?.grant === grant &&
				held.value.id === value.id &&
				held.value.version > value.version
					? held
					: { grant, value },
			);
			if (board) setAvailability(board, `task:${value.id}`, true);
		},
		[grant, board],
	);
	const detailFailed = useRead(grant, cause, loadDetail, receiveDetail, reject);
	const book = useMemo(() => {
		const merged = detail ? replaceTask(listed, detail) : listed;
		return merged && { ...merged, tasks: merged.tasks.map(project) };
	}, [listed, detail, project]);
	const match = selectTask(
		!current || detailFailed || !detail ? [] : (book?.tasks ?? []),
		routeKey,
	);
	const task = book?.tasks.find((item) => item.id === match?.taskId);
	// Only the page's head stands on the list's own row, and never one that was refused since.
	const seen =
		steady && !match && current && !board?.unavailable.has(`task:${selectedId}`)
			? selectTask(book?.tasks ?? [], routeKey)
			: undefined;
	const glance =
		task ?? book?.tasks.find((item) => !!seen && item.id === seen.taskId);
	/** What the address names was looked for, and is not there or not for this person. */
	const missing =
		!!current &&
		routeKey !== undefined &&
		!glance &&
		(selectedId
			? detailFailed ||
				!!detail ||
				!!board?.unavailable.has(`task:${selectedId}`)
			: !key || (resolved?.key === routeKey && resolved?.grant === grant));
	const talk = !campaign && !!steady?.talk;
	const present = usePresentSession(
		steady ? glance : undefined,
		routeKey,
		board,
	);
	const session = campaign
		? book?.campaigns
			? task?.sessions.find(
					(s) =>
						s.taskId === campaign.taskId &&
						s.conversationId === campaign.conversationId,
				)
			: undefined
		: task && match
			? "conversationId" in match
				? task.sessions.find((s) => matchesTarget(match, s))
				: talk
					? present
					: task.sessions.findLast((s) => currentAssignment(task, s))
			: undefined;
	const selection = session ? targetOf(session) : match;
	// The overview is a task destination, not permission to read a chat.
	const overview = !campaign && routeKey === `task:${task?.id}`;
	const standingOverview =
		!talk && !!(overview && book?.standing && task?.standing);
	const chat = standingOverview || (steady && !campaign) ? undefined : session;
	// Only one of the two reads.
	const [read, setRead] = useState(Number.NEGATIVE_INFINITY);
	const forward = useHistory(grant, cause, chat, setRead);
	const said = useTaskTalk(
		grant,
		cause,
		talk ? (session ?? present) : undefined,
		setRead,
	);
	const history = talk ? said.history : forward;
	// A scheduled campaign can own a conversation before the first manual start.
	// Only pre-campaign hosts still use a conversation link to enter the draft.
	const draftOverview = !!(
		(overview || !book?.campaigns) &&
		task?.work &&
		!task.work.initial &&
		task.status === "open" &&
		allowsNewConversation(session, history)
	);
	useLayoutEffect(() => {
		if (session && board)
			board.bindings.set(session.conversationId, session.taskId);
	}, [session, board]);
	return {
		grant,
		denied,
		book,
		task,
		session,
		selection,
		standingOverview,
		draftOverview,
		history,
		/** When the last reading of the open conversation began, also one that failed. */
		read,
		glance,
		/** The conversation that is open, before the task itself is read too. */
		present,
		talk: talk ? said : undefined,
		/** The page is the steady shell's, where a task opens as its conversation. */
		steady: !!steady,
		/** A turn that failed has a card on the page that can try it again; one campaign's own page only says so. */
		tellsFailure: !!steady && !campaign?.conversationId,
		detail,
		cards,
		save,
		refresh,
		recheck,
		origins,
		listed: grant === accepted ? snapshot : undefined,
		cause,
		checking: accepted !== grant,
		missing,
		failed: failed || locateFailed || detailFailed,
	};
}

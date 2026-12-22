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
	TaskHistoryView,
	TaskSessionView,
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
	chatPath,
	currentAssignment,
	type Listing,
	mergeBook,
	replaceTask,
	sameLink,
	taskMessage,
	taskPath,
	visibleTasks,
} from "./task-board-model.ts";
import { rememberClosing, useKnownClosing } from "./task-closings.ts";
import { type TaskGrant, useGrant } from "./task-grant.ts";
import { useTaskOrigins } from "./task-origins.ts";
import { PrimaryStatus, useTaskStatus } from "./task-status.ts";
import {
	allowsNewConversation,
	matchesTarget,
	selectTask,
	targetKey,
	targetOf,
} from "./task-view.ts";
import type { TaskHistory, TaskMessage, TaskTarget } from "./task-workspace.ts";
import { setAvailability, useWorkVisit } from "./work-return.ts";

export const listing = "tasks?previews=1&limit=25";

/** Keep the visible page while refreshing it, never while switching to another resource. */
export function useRead<T>(
	grant: TaskGrant,
	cause: object,
	load: ((signal: AbortSignal) => Promise<T>) | undefined,
	accept: (value: T) => void,
	reject?: () => void,
) {
	const [error, setError] = useState(false);
	const invalidate = useRef<() => void>(undefined);
	// An unrelated status burst can outlast a history page. Finish a read for the same
	// resource, then catch up once. Only a different grant or resource cancels it.
	useLayoutEffect(() => {
		setError(false);
		if (!grant.connected || !load) return;
		const controller = new AbortController();
		const live = () => !controller.signal.aborted && grant.active();
		let pending = false;
		let queued = false;
		const run = async () => {
			if (pending) {
				queued = true;
				return;
			}
			pending = true;
			do {
				queued = false;
				try {
					const value = await load(controller.signal);
					if (!live()) return;
					accept(value);
					setError(false);
				} catch {
					if (!live()) return;
					reject?.();
					setError(true);
				}
			} while (queued);
			pending = false;
		};
		invalidate.current = () => void run();
		return () => {
			invalidate.current = undefined;
			controller.abort();
		};
	}, [grant, load, accept, reject]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: start on a new resource and notify on every invalidation
	useEffect(() => {
		invalidate.current?.();
	}, [grant, load, accept, reject, cause]);
	return error;
}

type CompleteHistory = Extract<TaskHistory, { messages: unknown }>;
interface LoadedHistory extends Listing<CompleteHistory> {
	grant: TaskGrant;
	agent: string;
}

/** The server cursor moves forward from the oldest message. Check every page before publishing any file. */
function useHistory(
	grant: TaskGrant,
	cause: object,
	session: TaskSessionView | undefined,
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
	const error = useRead(grant, cause, load, receive, reject);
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

export type { Listing, TaskGrant };

export function useTaskBook(
	owner: string,
	routeKey: string | undefined,
	rail = false,
	campaign?: CampaignLink,
	/** The list it reads. One of the open tasks alone does not hold every task a link can name. */
	path = listing,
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
				: task.sessions.findLast((s) => currentAssignment(task, s))
			: undefined;
	const selection = session ? targetOf(session) : match;
	// The overview is a task destination, not permission to read a chat.
	const overview = !campaign && routeKey === `task:${task?.id}`;
	const standingOverview = !!(overview && book?.standing && task?.standing);
	const chat = standingOverview ? undefined : session;
	const history = useHistory(grant, cause, chat);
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
		detail,
		cards,
		save,
		refresh,
		recheck,
		origins,
		listed: grant === accepted ? snapshot : undefined,
		cause,
		checking: accepted !== grant,
		failed: failed || locateFailed || detailFailed,
	};
}

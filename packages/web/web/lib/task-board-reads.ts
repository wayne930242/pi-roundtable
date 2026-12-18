import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	TaskDetailView,
	TaskHistoryView,
	TaskSessionView,
	TaskSummaryView,
	TasksView,
} from "../../src/api-types.ts";
import { ApiFailure, taskRequest } from "./api.ts";
import { store, useSelector } from "./app-store.ts";
import type { CampaignLink } from "./campaign-link.ts";
import { frameListeners } from "./frame-taps.ts";
import { useLive } from "./live.ts";
import { translate as t } from "./messages.ts";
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
import { useTaskStatus } from "./task-status.ts";
import { matchesTarget, selectTask, targetKey, targetOf } from "./task-view.ts";
import type { TaskHistory, TaskMessage, TaskTarget } from "./task-workspace.ts";
import { setAvailability, useWorkVisit } from "./work-return.ts";

export const listing = "tasks?previews=1&limit=25";

/** A grant ends at unmount or the next ready frame. A delayed allocation must not start a second request then. */
function useGrant(owner: string) {
	const { connects, connected } = useSelector((state) => ({
		connects: state.connects,
		connected: state.connection === "open",
	}));
	const scope = useRef<AbortController>(undefined);
	const [denied, setDenied] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: abort in-flight writes at every transport boundary, even for the same owner
	useLayoutEffect(() => {
		if (denied) return;
		const controller = new AbortController();
		scope.current = controller;
		return () => controller.abort();
	}, [denied, connects, connected]);
	const grant = useMemo(() => {
		const active = () => {
			const state = store.getState();
			return (
				!!scope.current &&
				!scope.current.signal.aborted &&
				state.principal?.id === owner &&
				state.connects === connects &&
				state.connection === "open" &&
				!state.forbidden &&
				!state.gate?.length
			);
		};
		async function access<T>(
			path: string,
			signal?: AbortSignal,
			body?: unknown,
		) {
			if (!active()) throw new ApiFailure(t("Task unavailable."));
			try {
				const response = await taskRequest<T>(owner, path, {
					signal: signal ?? scope.current?.signal,
					...(body !== undefined && {
						method: "POST",
						body: JSON.stringify(body),
					}),
				});
				if (!active() || signal?.aborted || !response)
					throw new ApiFailure(t("Task unavailable."));
				return response;
			} catch (error) {
				if (
					active() &&
					!signal?.aborted &&
					error instanceof ApiFailure &&
					(error.status === 401 ||
						error.status === 403 ||
						(error.status === 404 &&
							path.startsWith("tasks?") &&
							!path.includes("&cursor=")))
				) {
					scope.current?.abort();
					setDenied(true);
				}
				throw error;
			}
		}
		return { active, connected, access, connects };
	}, [owner, connects, connected]);
	return { grant, denied };
}
export type TaskGrant = ReturnType<typeof useGrant>["grant"];

/** Keep the visible page while refreshing it, never while switching to another resource. */
export function useRead<T>(
	grant: TaskGrant,
	cause: object,
	load: ((signal: AbortSignal) => Promise<T>) | undefined,
	accept: (value: T) => void,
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
	}, [grant, load, accept]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: start on a new resource and notify on every invalidation
	useEffect(() => {
		invalidate.current?.();
	}, [grant, load, accept, cause]);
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
				if (page.campaignClosed && !campaignClosed) {
					campaignClosed = true;
					board?.closedCampaigns.set(key, { agent, connects: grant.connects });
					// Retire the open composer now, without exposing a partial transcript.
					if (page.next)
						setHistory((old) => (old?.value.campaignClosed ? old : undefined));
				}
				for (const message of page.messages)
					messages.push(taskMessage(target, message));
				after = page.next;
				if (after) cursors.add(after);
			} while (after);
			const value = { ...targetOf(target), messages, campaignClosed };
			return { value, revocations, agent, grant };
		};
	}, [conversationId, taskId, assignmentVersion, agent, grant, board, current]);
	const error = useRead(grant, cause, load, receive);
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
	const closing = board?.closedCampaigns.get(targetKey(session));
	return closing?.agent === session.agent && closing.connects === grant.connects
		? { ...history.value, campaignClosed: true as const }
		: history.value;
}

export type { Listing };

export function useTaskBook(
	owner: string,
	routeKey: string | undefined,
	rail = false,
	campaign?: CampaignLink,
) {
	const { grant, denied } = useGrant(owner);
	const board = useWorkVisit()?.memory.board;
	const [snapshot, setBook] = useState<
		Listing<TasksView> & { grant: TaskGrant }
	>();
	const accepted = snapshot?.grant;
	// A direct room is not the coordinator. Its sidebar needs task status only
	// after the workspace listing itself has been authorized for this login.
	const cards = useTaskStatus(!denied && (!rail || accepted === grant));
	const { version } = useLive();
	const [revision, setRevision] = useState(0);
	const refresh = useCallback(() => setRevision((n) => n + 1), []);
	// A source grant can disappear without producing a task status card.
	useEffect(() => {
		function invalidate(frame: { type: string }) {
			if (
				frame.type === "changed" ||
				frame.type === "room_changed" ||
				frame.type === "list_changed"
			)
				refresh();
		}
		frameListeners.add(invalidate);
		return () => {
			frameListeners.delete(invalidate);
		};
	}, [refresh]);
	const cause = useMemo(
		() => ({ cards, revision, version }),
		[cards, revision, version],
	);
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
			value: await grant.access<TasksView>(listing, signal),
		}),
		[grant, board],
	);
	const receive = useCallback(
		({ at, value, revocations }: Awaited<ReturnType<typeof list>>) => {
			if (at !== writes.current) return;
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
	const failed = useRead(grant, cause, list, receive);
	const current = grant === accepted ? listed : undefined;
	const first = selectTask(current?.tasks ?? [], routeKey);
	const id = routeKey?.startsWith("task:")
		? routeKey.slice(5)
		: (first?.taskId ?? (routeKey && board?.bindings.get(routeKey)));
	const cursor = !id && routeKey && current?.more ? current.cursor : undefined;
	// Old bookmarks contain just a conversation id. Scan the same authorized snapshot
	// only to discover its owner task; never substitute a different conversation.
	const [resolved, setResolved] = useState<{
		key: string;
		grant: TaskGrant;
		id?: string;
	}>();
	const locate = useMemo(() => {
		if (!cursor || !routeKey) return;
		return async (signal: AbortSignal) => {
			const seen = new Set<string>();
			let next: string | undefined = cursor;
			while (next) {
				if (seen.has(next)) throw new ApiFailure(t("Task unavailable."));
				seen.add(next);
				const page: TasksView = await grant.access(
					`${listing}&cursor=${encodeURIComponent(next)}`,
					signal,
				);
				const match = selectTask(page.tasks, routeKey);
				if (match) return { key: routeKey, grant, id: match.taskId };
				next = page.more ? page.cursor : undefined;
			}
			return { key: routeKey, grant };
		};
	}, [cursor, routeKey, grant]);
	const locateFailed = useRead(grant, cause, locate, setResolved);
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
							const value = await grant.access<TaskDetailView>(
								taskPath(selectedId),
								signal,
							);
							if (board?.revocations.get(key) !== token)
								throw new ApiFailure(t("Task unavailable."));
							if (value.id !== selectedId)
								throw new ApiFailure(t("Task unavailable."), undefined, 404);
							return value;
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
		[selectedId, grant, board, check],
	);
	const receiveDetail = useCallback(
		(value: TaskDetailView) => {
			setDetail((held) =>
				held?.grant === grant &&
				held.value.id === value.id &&
				held.value.version > value.version
					? held
					: { grant, value },
			);
			if (board) {
				const key = `task:${value.id}`;
				if (board.handoffs.get(key)?.sourced && !value.work?.source) {
					board.handoffs.delete(key);
					board.changed.emit();
				}
				setAvailability(board, key, true);
			}
		},
		[grant, board],
	);
	const detailFailed = useRead(grant, cause, loadDetail, receiveDetail);
	const book = detail ? replaceTask(listed, detail) : listed;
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
		history,
		detail,
		cards,
		save,
		refresh,
		recheck,
		listed: grant === accepted ? snapshot : undefined,
		cause,
		checking: accepted !== grant,
		failed: failed || locateFailed || detailFailed,
	};
}

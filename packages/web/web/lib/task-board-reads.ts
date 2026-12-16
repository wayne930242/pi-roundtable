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
import { useLive } from "./live.ts";
import { translate as t } from "./messages.ts";
import {
	chatPath,
	currentAssignment,
	mergeBook,
	replaceTask,
	sameLink,
	taskMessage,
	taskPath,
} from "./task-board-model.ts";
import { useTaskStatus } from "./task-status.ts";
import { matchesTarget, selectTask, targetOf } from "./task-view.ts";
import type { TaskHistory, TaskMessage } from "./task-workspace.ts";
import { useWorkVisit } from "./work-return.ts";

const listing = "tasks?previews=1";

/** A grant ends at unmount or the next ready frame. A delayed allocation must not start a second request then. */
function useGrant(owner: string) {
	const { connects, connected } = useSelector((state) => ({
		connects: state.connects,
		connected: state.connection === "open",
	}));
	const scope = useRef<AbortController>(undefined);
	const [denied, setDenied] = useState(false);
	useLayoutEffect(() => {
		const controller = new AbortController();
		scope.current = controller;
		return () => controller.abort();
	}, []);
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
						(error.status === 404 && path === listing))
				) {
					scope.current?.abort();
					setDenied(true);
				}
				throw error;
			}
		}
		return { active, connected, access };
	}, [owner, connects, connected]);
	return { grant, denied };
}
export type TaskGrant = ReturnType<typeof useGrant>["grant"];

/** Keep the visible page while refreshing it, never while switching to another resource. */
function useRead<T>(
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

/** The server cursor moves forward from the oldest message. Check every page before publishing any file. */
function useHistory(
	grant: TaskGrant,
	cause: object,
	session: TaskSessionView | undefined,
) {
	const [history, setHistory] = useState<TaskHistory>();
	// A new preview is an invalidation, not a different conversation.
	const { conversationId, taskId, assignmentVersion, agent } = session ?? {};
	const load = useMemo(() => {
		if (!conversationId || !taskId || assignmentVersion === undefined || !agent)
			return;
		const target = { conversationId, taskId, assignmentVersion, agent };
		return async (signal: AbortSignal): Promise<TaskHistory> => {
			const messages: TaskMessage[] = [];
			const cursors = new Set<string>();
			const path = `${chatPath(target)}/history?limit=25`;
			let after: string | undefined;
			do {
				const page: TaskHistoryView = await grant.access<TaskHistoryView>(
					after ? `${path}&after=${encodeURIComponent(after)}` : path,
					signal,
				);
				if (
					!sameLink(target, page.session) ||
					(page.next && cursors.has(page.next))
				)
					throw new ApiFailure(t("Task unavailable."));
				for (const message of page.messages)
					messages.push(taskMessage(target, message));
				after = page.next;
				if (after) cursors.add(after);
			} while (after);
			return { ...targetOf(target), messages };
		};
	}, [conversationId, taskId, assignmentVersion, agent, grant]);
	const error = useRead(grant, cause, load, setHistory);
	if (!session) return;
	if (error)
		return {
			...targetOf(session),
			error: t("Could not load this conversation."),
		};
	return history && matchesTarget(session, history) ? history : undefined;
}

export function useTaskBook(owner: string, routeKey: string | undefined) {
	const { grant, denied } = useGrant(owner);
	const cards = useTaskStatus(!denied);
	const { version } = useLive();
	const [revision, setRevision] = useState(0);
	const refresh = useCallback(() => setRevision((n) => n + 1), []);
	const cause = useMemo(
		() => ({ cards, revision, version }),
		[cards, revision, version],
	);
	const [book, setBook] = useState<TasksView>();
	const record = useCallback(
		(task: TaskSummaryView) => setBook((held) => replaceTask(held, task)),
		[],
	);
	// A pre-create list can omit an acknowledged task entirely, so comparing
	// task versions isn't enough. Each write also requests a fresh listing.
	const writes = useRef(0);
	const save = useCallback(
		(task: TaskSummaryView) => {
			writes.current++;
			record(task);
		},
		[record],
	);
	const list = useCallback(
		async (signal: AbortSignal) => ({
			at: writes.current,
			value: await grant.access<TasksView>(listing, signal),
		}),
		[grant],
	);
	const receive = useCallback(
		({ at, value }: Awaited<ReturnType<typeof list>>) => {
			if (at === writes.current) setBook((held) => mergeBook(held, value));
		},
		[],
	);
	const failed = useRead(grant, cause, list, receive);
	const board = useWorkVisit()?.memory.board;
	const [query, setQuery] = useState(board?.query ?? "");
	const [search, setSearch] = useState<{ query: string; taskIds: string[] }>();
	const lookup = useMemo(
		() =>
			query.trim()
				? async (signal: AbortSignal) => {
						const matches = await grant.access<TasksView>(
							`${listing}&query=${encodeURIComponent(query.trim())}`,
							signal,
						);
						return { query, taskIds: matches.tasks.map((task) => task.id) };
					}
				: undefined,
		[query, grant],
	);
	const searchFailed = useRead(grant, cause, lookup, setSearch);
	const match = selectTask(book?.tasks ?? [], routeKey);
	const task = book?.tasks.find((item) => item.id === match?.taskId);
	const session =
		task && match
			? "conversationId" in match
				? task.sessions.find((s) => matchesTarget(match, s))
				: task.sessions.findLast((s) => currentAssignment(task, s))
			: undefined;
	const selection = session ? targetOf(session) : match;
	const id = task?.id;
	const [detail, setDetail] = useState<TaskDetailView>();
	const loadDetail = useMemo(
		() =>
			id
				? async (signal: AbortSignal) => {
						const value = await grant.access<TaskDetailView>(
							taskPath(id),
							signal,
						);
						if (value.id !== id) throw new ApiFailure(t("Task unavailable."));
						return value;
					}
				: undefined,
		[id, grant],
	);
	const receiveDetail = useCallback(
		(value: TaskDetailView) => {
			setDetail((held) =>
				held?.id === value.id && held.version > value.version ? held : value,
			);
			record(value);
		},
		[record],
	);
	const detailFailed = useRead(grant, cause, loadDetail, receiveDetail);
	const history = useHistory(grant, cause, session);
	return {
		grant,
		denied,
		book,
		task,
		session,
		selection,
		history,
		detail,
		cards,
		save,
		refresh,
		search,
		setQuery,
		failed: failed || searchFailed || detailFailed,
	};
}

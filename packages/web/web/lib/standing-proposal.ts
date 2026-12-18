import {
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type {
	StandingRequestView,
	TaskSummaryView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { currentRoute } from "./router.ts";
import {
	inbox,
	reconcile,
	type StandingAction,
	sameRequest,
	submitStanding,
} from "./standing-transport.ts";
import {
	type TaskGrant,
	useRead,
	type useTaskBook,
} from "./task-board-reads.ts";
import { taskMemory, useWorkVisit } from "./work-return.ts";

export interface StandingWrite {
	operation: StandingAction;
	busy: boolean;
}
export interface StandingContext {
	task: TaskSummaryView;
	grant: TaskGrant;
	cause: object;
	busy: boolean;
	notice?: string;
	refresh(): void;
	submit(operation: StandingAction): void;
}

type Book = ReturnType<typeof useTaskBook>;
/** Keep unresolved writes and edited text in the login's board, never in URLs or storage. */
export function useStandingProposal(
	data: Book,
	routeKey: string | undefined,
	enabled: boolean,
) {
	const { task, book, grant, cause, refresh } = data;
	const visit = useWorkVisit();
	const [local] = useState(taskMemory);
	const board = visit?.memory.board ?? local;
	const id =
		enabled &&
		!data.failed &&
		book?.standing &&
		task?.status === "open" &&
		!task.standing
			? task.id
			: undefined;
	const assignment = task?.assignmentVersion;
	const canPreview = !!book?.campaigns && !!book.todos;
	const key = `task:${id}`;
	const token = board.revocations.get(key);
	const scope = useMemo(
		() => ({ id, grant, routeKey, token, assignment, canPreview }),
		[id, grant, routeKey, token, assignment, canPreview],
	);
	const [held, set] = useState<{
		scope: typeof scope;
		rows: StandingRequestView[];
	}>();
	const [selection, select] = useState<{
		scope: typeof scope;
		row: StandingRequestView;
	}>();
	const [message, report] = useState<{ scope: typeof scope; text: string }>();
	const write = useSyncExternalStore(board.changed.subscribe, () =>
		id ? board.standingWrites.get(id) : undefined,
	);
	const load = useMemo(() => {
		const { id } = scope;
		if (id)
			return async (signal: AbortSignal) => ({
				scope,
				rows: await inbox(scope.grant, id, signal),
			});
	}, [scope]);
	const failed = useRead(grant, cause, load, set);
	const rows = !failed && held?.scope === scope ? held.rows : undefined;
	const selected = selection?.scope === scope ? selection.row : undefined;
	const editing =
		selected && rows?.some((row) => sameRequest(row, selected))
			? selected
			: undefined;
	const latest = useRef<object>(undefined);
	const checking = useRef<AbortController>(undefined);
	const version = task?.version;
	const agents = JSON.stringify(
		book?.rules.map((rule) => [rule.name, rule.displayName]),
	);
	const epoch = useMemo(
		() => ({ scope, version, editing, failed, agents }),
		[scope, version, editing, failed, agents],
	);
	useLayoutEffect(() => {
		latest.current = epoch;
		return () => {
			latest.current = undefined;
			checking.current?.abort();
		};
	}, [epoch]);
	useLayoutEffect(() => {
		if (
			selection &&
			(scope !== selection.scope || failed || (rows && !editing))
		)
			select(undefined);
	}, [selection, scope, failed, rows, editing]);
	if (!id || !task || !book) return;
	const current = () => {
		const route = currentRoute();
		return (
			latest.current === epoch &&
			route.pane === "tasks" &&
			route.key === routeKey &&
			grant.active() &&
			!board.unavailable.has(key) &&
			board.revocations.get(key) === token
		);
	};
	function finish(operation: StandingAction) {
		if (operation.action !== "request")
			board.standingDrafts.delete(operation.request.id);
		if (!current()) return;
		select(undefined);
		set(undefined);
		report({
			scope,
			text:
				operation.action === "confirm"
					? t("Standing task confirmed.")
					: operation.action === "request"
						? t("Request submitted.")
						: t("The task stays as it was."),
		});
	}
	async function run(
		task: TaskSummaryView,
		operation: StandingAction,
		recheck = false,
	) {
		if (
			!current() ||
			!rows ||
			board.standingWrites.get(task.id)?.busy ||
			board.standingWrites.get(task.id)?.operation !== write?.operation
		)
			return;
		if (
			!recheck &&
			(write ||
				(operation.action !== "request" &&
					!rows.some((row) => sameRequest(row, operation.request))))
		)
			return;
		const update = (next?: StandingWrite) => {
			if (board.revocations.get(key) !== token) return;
			if (next) board.standingWrites.set(task.id, next);
			else board.standingWrites.delete(task.id);
			board.changed.emit();
		};
		update({ busy: true, operation });
		report(undefined);
		const controller = new AbortController();
		checking.current = controller;
		let uncertain = recheck;
		try {
			if (!recheck) {
				try {
					await submitStanding(
						grant,
						task,
						operation,
						controller.signal,
						current,
						() => {
							uncertain = true;
							checking.current = undefined;
						},
					);
					uncertain = false;
					finish(operation);
					return;
				} catch (error) {
					if (!uncertain || !current()) throw error;
					if (
						error instanceof ApiFailure &&
						[400, 409, 422].includes(error.status ?? 0)
					) {
						uncertain = false;
						throw error;
					}
				}
			}
			let different = false;
			if (operation.action === "request") {
				// The initiation key is not a request id. Only rediscover the inbox; never replay a write.
				const fresh = await inbox(grant, task.id, controller.signal);
				uncertain = !fresh.some(
					(row) =>
						row.agent === null &&
						row.conversationId === (operation.body.conversationId ?? null),
				);
			} else {
				const result = await reconcile(grant, operation, controller.signal);
				uncertain = result === "pending";
				different = result === "different";
				if (result === "saved") {
					finish(operation);
					return;
				}
			}
			if (current()) {
				if (!uncertain) {
					select(undefined);
					set(undefined);
				}
				report({
					scope,
					text: different
						? t("A different decision was recorded. Check this task.")
						: t("Check the request. No change was sent again."),
				});
			}
		} catch (error) {
			if (!current()) return;
			if (error instanceof ApiFailure && error.status === 404) {
				if (operation.action !== "request")
					board.standingDrafts.delete(operation.request.id);
				set(undefined);
				select(undefined);
			}
			report({
				scope,
				text:
					error instanceof ApiFailure && error.status === 400
						? operation.action === "confirm" &&
							operation.request.review?.assignee === operation.body.assignee &&
							error.body !== null &&
							typeof error.body === "object" &&
							"reason" in error.body &&
							error.body.reason === "suggested-knight-replaced"
							? t(
									"The suggested knight was replaced by another knight with the same name. Choose a different knight.",
								)
							: t("Check the document, knight and schedule dates and times.")
						: t("Check the request. No change was sent again."),
			});
		} finally {
			if (checking.current === controller) checking.current = undefined;
			controller.abort();
			update(uncertain ? { busy: false, operation } : undefined);
			if (grant.active()) refresh();
		}
	}
	const state: StandingContext = {
		task,
		grant,
		cause,
		refresh,
		busy: !!write,
		notice: message?.scope === scope ? message.text : undefined,
		submit: (operation) => void run(task, operation),
	};
	return {
		state,
		rows,
		failed,
		editing,
		canPreview,
		check:
			write && !write.busy
				? () => void run(task, write.operation, true)
				: undefined,
		open: (row: StandingRequestView) => {
			if (current() && !write) {
				report(undefined);
				select({ scope, row });
			}
		},
		close: () => select(undefined),
	};
}

import {
	useCallback,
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
import { useCampaignRecord } from "./campaign-history.ts";
import { campaignKey } from "./campaign-link.ts";
import { translate as t } from "./messages.ts";
import { tabKey } from "./page-tab.ts";
import { currentRoute } from "./router.ts";
import { invalidateRequest, watchRequest } from "./standing-preflight.ts";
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
import { knownClosed, rememberClosing } from "./task-closings.ts";
import { matchesTarget, targetKey } from "./task-view.ts";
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

/** Only a deliberate task URL can initiate without an origin. A raw chat can
 * also be a prepared or legacy link. Never use the overview's default chat. */
function useRequestOrigin(
	data: Book,
	routeKey: string | undefined,
	offer: boolean,
) {
	const { task, session, history, book, grant, cause } = data;
	const link =
		book?.campaigns &&
		session &&
		history &&
		"messages" in history &&
		matchesTarget(session, history) &&
		!history.campaignClosed
			? session
			: undefined;
	const raw = link && routeKey === link.conversationId;
	const { record } = useCampaignRecord(
		grant,
		cause,
		task,
		raw && offer ? { probe: link.conversationId } : undefined,
	);
	if (
		task &&
		[`task:${task.id}`, tabKey("about", task.id)].includes(routeKey ?? "")
	)
		return null;
	if (!link) return;
	// The numbered thread already requires its own exact campaign receipt.
	if (
		routeKey === campaignKey(link.taskId, link.conversationId) ||
		(raw && record?.closing === null && !record.closed)
	)
		return link.conversationId;
}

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
	const [message, report] = useState<{
		scope: typeof scope;
		text: string;
		retryId?: string;
	}>();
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
	const active = useCallback(() => {
		const route = currentRoute();
		return (
			route.pane === "tasks" &&
			route.key === routeKey &&
			grant.active() &&
			!board.unavailable.has(key) &&
			board.revocations.get(key) === token
		);
	}, [routeKey, grant, board, key, token]);
	const checking = useRef<{
		controller: AbortController;
		preflight?: StandingAction;
	}>(undefined);
	const retries = board.standingRetries;
	const keys = retries.get(key);
	const receive = useCallback(
		(result: NonNullable<typeof held>) => {
			if (!active() || retries.get(key) !== keys) return;
			// A pending request need not change the task version. An older
			// preflight cannot authorize a POST for this origin anymore.
			const check = checking.current;
			if (check?.preflight?.action === "request") {
				const origin = check.preflight.body.conversationId ?? null;
				if (result.rows.some((row) => row.conversationId === origin))
					check.controller.abort();
			}
			if (keys?.size) {
				for (const row of result.rows) {
					if (row.agent !== null) continue;
					const cid = row.conversationId ?? undefined;
					const retryId = keys.get(cid);
					if (!retryId) continue;
					keys.delete(cid);
					report((notice) =>
						notice?.scope === result.scope && notice.retryId === retryId
							? undefined
							: notice,
					);
				}
			}
			set(result);
		},
		[active, retries, key, keys],
	);
	const reject = useCallback(() => invalidateRequest(grant), [grant]);
	const failed = useRead(grant, cause, load, receive, reject);
	const rows = !failed && held?.scope === scope ? held.rows : undefined;
	// An unrelated inbox row can hide the button but must not retire the
	// probe for a request already in flight. Decisions need no such probe.
	const requesting =
		write?.busy &&
		write.operation.action === "request" &&
		write.operation.body.conversationId === data.session?.conversationId;
	const origin = useRequestOrigin(
		data,
		routeKey,
		rows?.length === 0 || !!requesting,
	);
	const link = origin ? data.session : undefined;
	const linkKey = link && targetKey(link);
	const linkToken = linkKey && board.revocations.get(linkKey);
	const selected = selection?.scope === scope ? selection.row : undefined;
	const editing =
		selected && rows?.some((row) => sameRequest(row, selected))
			? selected
			: undefined;
	const latest = useRef<object>(undefined);
	const version = task?.version;
	const agents = JSON.stringify(
		book?.rules.map((rule) => [rule.name, rule.displayName]),
	);
	const epoch = useMemo(
		() => ({ scope, version, editing, failed, agents }),
		[scope, version, editing, failed, agents],
	);
	// Admission only authorizes an initiation. A late probe must not cancel
	// a decision or a manual check of an earlier, possibly delivered POST.
	const admission = useMemo(() => ({ origin, linkToken }), [origin, linkToken]);
	const latestAdmission = useRef<typeof admission>(undefined);
	useLayoutEffect(() => {
		latestAdmission.current = admission;
		return () => {
			latestAdmission.current = undefined;
			invalidateRequest(grant);
		};
	}, [admission, grant]);
	useLayoutEffect(() => {
		latest.current = epoch;
		return () => {
			latest.current = undefined;
			checking.current?.controller.abort();
		};
	}, [epoch]);
	useLayoutEffect(() => {
		if (
			selection &&
			(scope !== selection.scope || failed || (rows && !editing))
		)
			select(undefined);
	}, [selection, scope, failed, rows, editing]);
	// What a task was made for opens by itself once, with what the coordinator found.
	const shown = useRef<object>(undefined);
	const { check: look } = task ?? {};
	const found =
		look?.fresh && canPreview && !write
			? rows?.find((row) => row.id === look.request && row.review)
			: undefined;
	useLayoutEffect(() => {
		if (!found || shown.current === scope) return;
		shown.current = scope;
		select({ scope, row: found });
	}, [found, scope]);
	if (!id || !task || !book) return;
	const current = () => latest.current === epoch && active();
	function finish(operation: StandingAction, found = false) {
		if (operation.action !== "request")
			board.standingDrafts.delete(operation.request.id);
		else if (board.revocations.get(key) === token)
			retries.get(key)?.delete(operation.body.conversationId);
		if (!current()) return;
		select(undefined);
		set(undefined);
		report({
			scope,
			text: found
				? t("This request already exists. Check its status.")
				: operation.action === "confirm"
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
			write?.busy ||
			board.standingWrites.get(task.id) !== write
		)
			return;
		if (
			!recheck &&
			(write ||
				(operation.action !== "request" &&
					!rows.some((row) => sameRequest(row, operation.request))))
		)
			return;
		const retry =
			operation.action === "request"
				? retries.get(key)?.get(operation.body.conversationId)
				: undefined;
		if (
			operation.action === "request" &&
			retry &&
			operation.body.requestId !== retry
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
		checking.current = {
			controller,
			preflight: recheck ? undefined : operation,
		};
		const live = () => {
			if (controller.signal.aborted || !current()) return false;
			if (operation.action !== "request") return true;
			if (
				latestAdmission.current !== admission ||
				(operation.body.conversationId ?? null) !== origin
			)
				return false;
			if (origin === null) return true;
			return (
				!!link &&
				!!linkKey &&
				!board.unavailable.has(linkKey) &&
				board.revocations.get(linkKey) === linkToken &&
				!knownClosed(board, link, grant.connects)
			);
		};
		const unwatch =
			!recheck && operation.action === "request"
				? watchRequest(grant, { task, link, controller })
				: undefined;
		let uncertain = recheck;
		try {
			if (!recheck) {
				try {
					const result = await submitStanding(
						grant,
						task,
						operation,
						controller.signal,
						live,
						() => {
							unwatch?.();
							uncertain = true;
							checking.current = undefined;
						},
						(record) => rememberClosing(board, record, grant.connects),
						!!retry,
					);
					uncertain = false;
					finish(operation, result === "found");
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
			let text = t("Check the request. No change was sent again.");
			let retryId: string | undefined;
			if (operation.action === "request") {
				// The initiation key is not the request id. Never mint a second key
				// just because the complete inbox is still missing this origin.
				const fresh = await inbox(grant, task.id, controller.signal);
				if (!current()) return;
				const { conversationId, requestId } = operation.body;
				if (
					fresh.some(
						(row) =>
							row.agent === null &&
							row.conversationId === (conversationId ?? null),
					)
				) {
					retries.get(key)?.delete(conversationId);
					uncertain = false;
				} else if (recheck) {
					// Even a recheck of the same UUID invalidates older inbox reads.
					retries.set(
						key,
						new Map(retries.get(key)).set(conversationId, requestId),
					);
					retryId = requestId;
					uncertain = false;
					text = t(
						"No matching request was found. You can retry the original request.",
					);
				}
			} else {
				const result = await reconcile(grant, operation, controller.signal);
				if (!current()) return;
				if (result === "saved") {
					uncertain = false;
					finish(operation);
					return;
				}
				if (result === "pending") {
					// Only a deliberate, successful exact check unlocks the form. The
					// next gesture still goes through normal submit-time validation.
					if (recheck) {
						uncertain = false;
						text = t(
							"Still pending. Review the request before deciding again.",
						);
					}
					report({ scope, text });
					return;
				}
				uncertain = false;
				text =
					result === "different"
						? t("A different decision was recorded. Check this task.")
						: t("The request changed. Review it again.");
			}
			if (!uncertain) {
				select(undefined);
				set(undefined);
			}
			report({ scope, text, retryId });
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
			unwatch?.();
			if (checking.current?.controller === controller)
				checking.current = undefined;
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
		origin,
		retryId:
			origin !== undefined
				? retries.get(key)?.get(origin ?? undefined)
				: undefined,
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

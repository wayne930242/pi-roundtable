import { useLayoutEffect, useRef, useState } from "react";
import type {
	CampaignMessage,
	TaskDetailView,
	TaskSessionInput,
	TaskSessionReceipt,
	TaskSessionView,
	TaskSummaryView,
	TaskTurnView,
	TaskUpdateInput,
} from "../../src/api-types.ts";
import { type CampaignMode, campaignKey } from "./campaign-link.ts";
import { checkWrites } from "./check-writes.ts";
import { currentRoute, navigate } from "./router.ts";
import { standingWrites } from "./standing-writes.ts";
import {
	chatPath,
	currentAssignment,
	prepared,
	sameLink,
	taskPath,
} from "./task-board-model.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import { knownClosed } from "./task-closings.ts";
import { type First, taskCreates } from "./task-creates.ts";
import { useTaskLocks } from "./task-locks.ts";
import { type Opening, useOpeningTarget } from "./task-opening.ts";
import type { Place } from "./task-place.ts";
import { EMPTY, useTaskSent } from "./task-sent.ts";
import { taskStops } from "./task-stops.ts";
import {
	canStart,
	keyForTask,
	matchesTarget,
	requiresWorkStart,
	targetKey,
} from "./task-view.ts";
import type {
	TaskSelection,
	TaskSendResult,
	TaskTarget,
	TaskWorkspaceProps,
} from "./task-workspace.ts";
import { type DocumentWrite, persistDocument } from "./work-handoff.ts";
import { setAvailability, useWorkVisit } from "./work-return.ts";

type Book = ReturnType<typeof useTaskBook>;
const revision = ({
	version,
	assignmentVersion,
}: TaskSummaryView): TaskSessionInput => ({ version, assignmentVersion });

/** Locks are by exact conversation, not task. Preparing a link and stopping each have their own lock. */
export function useTaskWrites(
	book: Book,
	routeKey: string | undefined,
	sheet: object | undefined,
	/** The page in view, if it is one of the board's. */
	place: Place | undefined,
) {
	const { grant, task, session, save: record } = book;
	const board = useWorkVisit()?.memory.board;
	// Bind every receipt to the authorization of the initiating action. A
	// later list or direct regrant cannot authorize this write's next step.
	const revocations = board?.revocations;
	function authorized(key: string) {
		return (
			!board?.unavailable.has(key) &&
			board?.revocations.get(key) === revocations?.get(key)
		);
	}
	function save(result: TaskSummaryView) {
		if (!authorized(`task:${result.id}`)) return false;
		record(result);
		return true;
	}
	const activeSheet = useRef(sheet);
	useLayoutEffect(() => {
		activeSheet.current = sheet;
	}, [sheet]);
	const [pending, setPending] = useState<ReadonlyMap<string, string>>(
		new Map(),
	);
	function current() {
		const route = currentRoute();
		return (
			activeSheet.current === sheet &&
			grant.active() &&
			route.pane === "tasks" &&
			route.key === routeKey
		);
	}
	// What a write begun here goes wrong with belongs to this page, or to the one it opens itself.
	const origin: Place = place ?? { key: routeKey };
	let own = origin;
	const { once, busy, settleError, moveError, ...said } = useTaskLocks(
		book,
		current,
		place,
		() => own,
	);
	/** Opens it, unless the person has gone elsewhere; its page is where the write belongs from now on. */
	function select(
		to: NonNullable<TaskSelection>,
		key: string = keyForTask(to),
	) {
		const open = current();
		if (open || own === origin) {
			const next: Place = {
				key,
				task: to.taskId,
				conversation: "conversationId" in to ? to.conversationId : undefined,
			};
			moveError(own, next);
			own = next;
		}
		if (open) navigate("tasks", key);
	}
	const { before, kept, unanswered, unnamed } = useTaskSent(book, settleError);
	function change(input: TaskUpdateInput) {
		if (!task || input.version !== task.version) return Promise.resolve(false);
		return once(`task:${task.id}`, async () => {
			const result = await grant.access<TaskDetailView>(
				taskPath(task.id),
				undefined,
				input,
			);
			if (
				result.id !== task.id ||
				result.version <= task.version ||
				!save(result)
			)
				return false;
			if (input.change.kind === "assign") select({ taskId: task.id });
			return true;
		});
	}
	async function turn(
		source: TaskSummaryView,
		link: TaskSessionView,
		text?: string,
		requestId = crypto.randomUUID(),
		held = text === undefined ? EMPTY : before(link),
	) {
		const start = text === undefined;
		if (
			!currentAssignment(source, link) ||
			knownClosed(board, link, grant.connects) ||
			(start
				? source.status !== "open" ||
					requiresWorkStart(source) ||
					!canStart(source)
				: !text.trim())
		)
			return false;
		const action = start
			? "start"
			: source.status === "open"
				? "send"
				: "resume";
		const key = targetKey(link);
		return once(key, async () => {
			setPending((held) => new Map(held).set(key, requestId));
			try {
				const result = await grant
					.access<TaskTurnView>(`${chatPath(link)}/${action}`, undefined, {
						...revision(source),
						requestId,
						...(!start && { text }),
					})
					.catch(unanswered(source, link, text, held));
				if (!sameLink(link, result.session)) return false;
				if (!start && result.status === "stopped" && result.unsaved === true)
					return "unsaved";
				if (result.status === "failed") return await kept(link, text, held);
				return result.status === "answered" || result.status === "stopped";
			} finally {
				setPending((held) => {
					const next = new Map(held);
					next.delete(key);
					return next;
				});
			}
		});
	}
	async function allocate(
		kind: "new" | "start" | "first",
		first?: First,
		source = task,
	) {
		if (
			!source?.assignee ||
			source.status !== "open" ||
			requiresWorkStart(source) ||
			(kind === "start" && !canStart(source))
		)
			return false;
		const requestId = kind === "new" ? undefined : crypto.randomUUID();
		let started: Promise<TaskSendResult> | undefined;
		const linked = await once(`prepare:${source.id}`, async () => {
			const receipt = await grant.access<TaskSessionReceipt>(
				`${taskPath(source.id)}/sessions`,
				undefined,
				revision(source),
			);
			const next = prepared(source, receipt);
			if (
				!next ||
				!grant.active() ||
				!authorized(targetKey(receipt.session)) ||
				!save(next)
			)
				return false;
			if (source.standing && kind === "start" && !current()) return false;
			first?.attach?.(receipt.session);
			select(receipt.session);
			first?.opened?.();
			if (requestId)
				started = turn(next, receipt.session, first?.text, requestId, EMPTY);
			return true;
		});
		return started ?? linked;
	}
	const [openings, setOpenings] = useState(new Map<string, Opening>());
	function confirm(source: TaskSummaryView, confirmStandingOnce?: string) {
		const requestId = crypto.randomUUID();
		let followed = false;
		function follow(link: TaskTarget) {
			if (followed || (!book.standingOverview && !source.sessions.length))
				return;
			followed = true;
			if (authorized(`task:${source.id}`)) select(link);
		}
		void once(
			`opening:${source.id}`,
			async () => {
				setOpenings((held) =>
					new Map(held).set(source.id, {
						grant,
						requestId,
						source,
						select: follow,
					}),
				);
				try {
					const result = await grant
						.access<TaskTurnView>(`${taskPath(source.id)}/start`, undefined, {
							...revision(source),
							requestId,
							...(confirmStandingOnce && { confirmStandingOnce }),
						})
						.catch(unnamed(source));
					if (
						!currentAssignment(source, result.session) ||
						result.version !== source.version + 1
					)
						return false;
					follow(result.session);
					if (result.status === "failed")
						return await kept(result.session, undefined, EMPTY);
					return result.status === "answered" || result.status === "stopped";
				} finally {
					setOpenings((held) => {
						const next = new Map(held);
						next.delete(source.id);
						return next;
					});
				}
			},
			() => {
				if (board) setAvailability(board, `task:${source.id}`, false);
			},
		);
	}
	function confirmStanding(review: string) {
		if (
			current() &&
			task?.standingReview === review &&
			authorized(`task:${task.id}`)
		)
			confirm(task, review);
	}
	/** `accepted` hears that it is saved, and whether the person has gone elsewhere since: then nothing is opened. */
	function handoff(
		input: DocumentWrite,
		accepted: (review: string | undefined, left: boolean) => void,
	) {
		const resource = input.original
			? `task:${input.original.id}`
			: input.branch?.key;
		const resources = resource ? [resource] : [];
		if (input.work.source?.kind === "task")
			resources.push(`task:${input.work.source.taskId}`);
		const valid = () => grant.active() && resources.every(authorized);
		return once(
			input.original ? `task:${input.original.id}` : "create",
			async () => {
				const saved = await persistDocument(grant, input, valid);
				if (!valid() || !save(saved)) return false;
				const left = !current();
				accepted(input.start ? saved.standingReview : undefined, left);
				if (input.start && !saved.standingReview && !left) confirm(saved);
				if (!input.original) select({ taskId: saved.id });
				// A start is given up with the page, also one that has to be looked at first: nobody was
				// started, and the task's own page then says to look.
				return !(input.start && left);
			},
			() => {
				if (input.branch?.forget) input.branch.forget();
				else if (board && resource) setAvailability(board, resource, false);
			},
		);
	}
	const live = useOpeningTarget(
		task && openings.get(task.id),
		grant,
		task,
		book.standingOverview ? undefined : session,
	);
	function start(target?: TaskTarget) {
		if (!target) return allocate("start");
		if (!session || !task || !matchesTarget(session, target)) return false;
		return turn(task, session);
	}
	const onFirst: NonNullable<TaskWorkspaceProps["onFirst"]> = (text, attach) =>
		allocate("first", { text, attach });
	const onSend: TaskWorkspaceProps["onSend"] = (action) => {
		if (!session || !task || !matchesTarget(action, session)) return false;
		return turn(task, session, action.text);
	};
	function campaign(
		target: TaskTarget,
		mode: CampaignMode,
		text: string,
		requestId: string,
	) {
		if (
			!current() ||
			!session ||
			!task ||
			!matchesTarget(target, session) ||
			!currentAssignment(task, session) ||
			task.status !== "open" ||
			!text.trim()
		)
			return Promise.resolve(false);
		const key = targetKey(session);
		const valid = () => authorized(`task:${task.id}`) && authorized(key);
		if (!valid()) return Promise.resolve(false);
		const held = mode === "again" ? EMPTY : before(session);
		return once(
			mode === "again" ? `repeat:${key}` : key,
			async () => {
				if (mode === "followup")
					setPending((held) => new Map(held).set(key, requestId));
				try {
					const result = await grant
						.access<TaskTurnView>(
							`${taskPath(task.id)}/campaign-history/${encodeURIComponent(session.conversationId)}/${mode}`,
							undefined,
							{ ...revision(task), text, requestId } satisfies CampaignMessage,
						)
						.catch(
							mode === "again"
								? unnamed(task, text)
								: unanswered(task, session, text, held),
						);
					if (!valid()) return false;
					if (mode === "followup") {
						if (
							!sameLink(session, result.session) ||
							result.version !== task.version
						)
							return false;
						if (result.unsaved) return "unsaved";
					} else {
						const next = prepared(task, result);
						if (!next || !authorized(targetKey(result.session)) || !save(next))
							return false;
					}
					const failed =
						result.status === "failed" &&
						(await kept(result.session, text, held));
					if (
						mode === "again" &&
						(result.status === "answered" || (failed && valid()))
					)
						select(
							result.session,
							book.talk
								? undefined
								: campaignKey(task.id, result.session.conversationId),
						);
					return (
						failed ||
						result.status === "answered" ||
						(mode === "followup" && result.status === "stopped")
					);
				} finally {
					if (mode === "followup")
						setPending((held) => {
							const next = new Map(held);
							next.delete(key);
							return next;
						});
				}
			},
			() => {
				if (board) setAvailability(board, key, false);
			},
		);
	}
	return {
		...taskCreates({
			grant,
			board,
			current,
			authorized,
			once,
			save,
			select,
			allocate,
			checks: book.book?.checks === true,
		}),
		check: checkWrites({ grant, task, once, save, start: confirm }),
		handoff,
		confirmStanding,
		change,
		prepare: () => allocate("new"),
		campaign,
		start,
		onFirst,
		onSend,
		...taskStops(book, pending, live, once),
		standing: standingWrites(book, {
			current,
			authorized,
			once,
			save,
			select,
			kept: (link) => kept(link, undefined, EMPTY),
			unnamed,
		}),
		busy: live && session ? new Set(busy).add(targetKey(session)) : busy,
		settleError,
		...said,
	};
}

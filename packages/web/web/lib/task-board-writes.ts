import { useLayoutEffect, useRef, useState } from "react";
import type {
	CampaignMessage,
	TaskCreateInput,
	TaskDetailView,
	TaskSessionInput,
	TaskSessionReceipt,
	TaskSessionView,
	TaskSummaryView,
	TaskTurnView,
	TaskUpdateInput,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { type CampaignMode, campaignKey } from "./campaign-link.ts";
import { translate as t } from "./messages.ts";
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
import { type Opening, useOpeningTarget } from "./task-opening.ts";
import { taskStops } from "./task-stops.ts";
import {
	canStart,
	keyForTask,
	matchesTarget,
	requiresWorkStart,
	targetKey,
} from "./task-view.ts";
import type {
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
) {
	const { grant, task, session, save: record, refresh, recheck } = book;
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
	const locks = useRef(new Set<string>());
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const [pending, setPending] = useState<ReadonlyMap<string, string>>(
		new Map(),
	);
	const [error, setError] = useState<string>();
	function current() {
		const route = currentRoute();
		return (
			activeSheet.current === sheet &&
			grant.active() &&
			route.pane === "tasks" &&
			route.key === routeKey
		);
	}
	function select(key: string) {
		if (current()) navigate("tasks", key);
	}
	async function once<T extends TaskSendResult>(
		key: string,
		write: () => Promise<T>,
		onMissing?: () => void,
	) {
		if (!grant.active() || locks.current.has(key)) return false;
		locks.current.add(key);
		setBusy(new Set(locks.current));
		setError(undefined);
		try {
			const ok = await write();
			if (!ok && grant.active())
				setError(t("Check the task before trying again."));
			return ok;
		} catch (failure) {
			if (
				grant.active() &&
				failure instanceof ApiFailure &&
				failure.status === 404
			)
				onMissing?.();
			if (onMissing && current() && key !== "create") recheck();
			if (grant.active())
				setError(
					failure instanceof ApiFailure && failure.status === 409
						? t("This task changed. Check it before trying again.")
						: t("Check the task before trying again."),
				);
			return false;
		} finally {
			locks.current.delete(key);
			setBusy(new Set(locks.current));
			if (grant.active()) refresh();
		}
	}
	/** Without `then` nothing is opened: the task only stands in the list. */
	async function make(
		input: TaskCreateInput,
		then?: (made: TaskDetailView) => void,
	) {
		let made: TaskDetailView | undefined;
		await once("create", async () => {
			const result = await grant.access<TaskDetailView>(
				"tasks",
				undefined,
				input,
			);
			if (!result.id || !save(result)) return false;
			made = result;
			then?.(result);
			return true;
		});
		return made;
	}
	const create = async (input: TaskCreateInput) =>
		!!(await make(input, ({ id }) => select(keyForTask({ taskId: id }))));
	/** Makes a task and has its knight start on it; `made` hears that it is saved, before the turn ends. */
	async function begin(
		input: { requestId: string; title: string; assignee: string },
		made: () => void,
	) {
		const task = await make(input);
		if (!task) return false;
		made();
		// After a lost answer it can have an earlier title or knight, on which this starts nobody.
		const own = task.title === input.title && task.assignee === input.assignee;
		const started = own && (await allocate("start", undefined, task));
		// Not started, it is a task like any other, and its page says what went wrong.
		if (!started) select(keyForTask({ taskId: task.id }));
		return true;
	}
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
			if (input.change.kind === "assign")
				select(keyForTask({ taskId: task.id }));
			return true;
		});
	}
	async function turn(
		source: TaskSummaryView,
		link: TaskSessionView,
		text?: string,
		requestId = crypto.randomUUID(),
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
				const result = await grant.access<TaskTurnView>(
					`${chatPath(link)}/${action}`,
					undefined,
					{ ...revision(source), requestId, ...(!start && { text }) },
				);
				if (!sameLink(link, result.session)) return false;
				if (!start && result.status === "stopped" && result.unsaved === true)
					return "unsaved";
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
		first?: { text: string; attach(link: TaskTarget): void },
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
			first?.attach(receipt.session);
			select(receipt.session.conversationId);
			if (requestId)
				started = turn(next, receipt.session, first?.text, requestId);
			return true;
		});
		return started ?? linked;
	}
	function direct(
		assignee: string,
	): NonNullable<TaskWorkspaceProps["onFirst"]> {
		return async (text, attach) => {
			let created: TaskDetailView | undefined;
			if (!current() || !text.trim()) return false;
			await once("create", async () => {
				const result = await grant.access<TaskDetailView>("tasks", undefined, {
					assignee,
				} satisfies TaskCreateInput);
				if (
					!result.id ||
					result.assignee !== assignee ||
					result.work ||
					result.status !== "open" ||
					result.sessions.length ||
					result.version !== 1 ||
					result.assignmentVersion !== 1
				)
					return false;
				if (!save(result)) return false;
				created = result;
				return true;
			});
			if (!created || !authorized(`task:${created.id}`)) return false;
			let linked = false;
			const result =
				current() &&
				(await allocate(
					"first",
					{
						text,
						attach(target) {
							linked = true;
							attach(target);
						},
					},
					created,
				));
			if (!linked && grant.active() && authorized(`task:${created.id}`)) {
				attach({
					taskId: created.id,
					assignmentVersion: created.assignmentVersion,
				});
				select(keyForTask({ taskId: created.id }));
			}
			return result;
		};
	}
	const [openings, setOpenings] = useState(new Map<string, Opening>());
	function confirm(source: TaskSummaryView, confirmStandingOnce?: string) {
		const requestId = crypto.randomUUID();
		let followed = false;
		function follow(key: string) {
			if (followed || (!book.standingOverview && !source.sessions.length))
				return;
			followed = true;
			if (authorized(`task:${source.id}`)) select(key);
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
					const result = await grant.access<TaskTurnView>(
						`${taskPath(source.id)}/start`,
						undefined,
						{
							...revision(source),
							requestId,
							...(confirmStandingOnce && { confirmStandingOnce }),
						},
					);
					if (
						!currentAssignment(source, result.session) ||
						result.version !== source.version + 1
					)
						return false;
					follow(result.session.conversationId);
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
	function handoff(input: DocumentWrite, accepted: (review?: string) => void) {
		const resource = input.original
			? `task:${input.original.id}`
			: input.branch?.key;
		const resources = resource ? [resource] : [];
		if (input.work.source?.kind === "task")
			resources.push(`task:${input.work.source.taskId}`);
		const valid = () => current() && resources.every(authorized);
		return once(
			input.original ? `task:${input.original.id}` : "create",
			async () => {
				const saved = await persistDocument(grant, input, valid);
				if (!valid() || !save(saved)) return false;
				accepted(input.start ? saved.standingReview : undefined);
				if (input.start && !saved.standingReview && valid()) confirm(saved);
				if (!input.original) select(keyForTask({ taskId: saved.id }));
				return true;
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
		return once(
			mode === "again" ? `repeat:${key}` : key,
			async () => {
				if (mode === "followup")
					setPending((held) => new Map(held).set(key, requestId));
				try {
					const result = await grant.access<TaskTurnView>(
						`${taskPath(task.id)}/campaign-history/${encodeURIComponent(session.conversationId)}/${mode}`,
						undefined,
						{ ...revision(task), text, requestId } satisfies CampaignMessage,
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
						if (result.status === "answered")
							select(
								book.talk
									? result.session.conversationId
									: campaignKey(task.id, result.session.conversationId),
							);
					}
					return (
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
		create,
		keep: (input: TaskCreateInput) => make(input),
		begin,
		direct,
		handoff,
		confirmStanding,
		change,
		prepare: () => allocate("new"),
		campaign,
		start,
		onFirst,
		onSend,
		...taskStops(book, pending, live, once),
		standing: standingWrites(book, { current, authorized, once, save, select }),
		busy: live && session ? new Set(busy).add(targetKey(session)) : busy,
		error,
		clearError: () => setError(undefined),
	};
}

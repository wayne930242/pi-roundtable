import { useLayoutEffect, useRef, useState } from "react";
import type {
	TaskCreateInput,
	TaskDetailView,
	TaskSessionInput,
	TaskSessionReceipt,
	TaskSessionView,
	TaskStopInput,
	TaskStopView,
	TaskSummaryView,
	TaskTurnView,
	TaskUpdateInput,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { currentRoute, navigate } from "./router.ts";
import {
	chatPath,
	currentAssignment,
	prepared,
	sameLink,
	taskPath,
} from "./task-board-model.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import { canStart, keyForTask, matchesTarget, targetKey } from "./task-view.ts";
import type { TaskTarget, TaskWorkspaceProps } from "./task-workspace.ts";

type Book = ReturnType<typeof useTaskBook>;
const revision = ({
	version,
	assignmentVersion,
}: TaskSummaryView): TaskSessionInput => ({ version, assignmentVersion });

/** Locks are by exact conversation, not task. Preparing a link and stopping each have their own lock. */
export function useTaskWrites(
	{ grant, task, session, save, refresh }: Book,
	routeKey: string | undefined,
	sheet: object | undefined,
) {
	const activeSheet = useRef(sheet);
	useLayoutEffect(() => {
		activeSheet.current = sheet;
	}, [sheet]);
	const locks = useRef(new Set<string>());
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const [error, setError] = useState<string>();
	function select(key: string) {
		const route = currentRoute();
		if (
			activeSheet.current === sheet &&
			grant.active() &&
			route.pane === "tasks" &&
			route.key === routeKey
		)
			navigate("tasks", key);
	}
	async function once(key: string, write: () => Promise<boolean>) {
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
	function create(input: TaskCreateInput) {
		return once("create", async () => {
			const result = await grant.access<TaskDetailView>(
				"tasks",
				undefined,
				input,
			);
			if (!result.id) return false;
			save(result);
			select(keyForTask({ taskId: result.id }));
			return true;
		});
	}
	function change(input: TaskUpdateInput) {
		if (!task || input.version !== task.version) return Promise.resolve(false);
		return once(`task:${task.id}`, async () => {
			const result = await grant.access<TaskDetailView>(
				taskPath(task.id),
				undefined,
				input,
			);
			if (result.id !== task.id || result.version <= task.version) return false;
			save(result);
			if (input.change.kind === "assign")
				select(keyForTask({ taskId: task.id }));
			return true;
		});
	}
	async function turn(
		source: TaskSummaryView,
		link: TaskSessionView,
		text?: string,
	) {
		const start = text === undefined;
		if (
			!currentAssignment(source, link) ||
			(start ? source.status !== "open" || !canStart(source) : !text.trim())
		)
			return false;
		const action = start
			? "start"
			: source.status === "open"
				? "send"
				: "resume";
		return once(targetKey(link), async () => {
			const result = await grant.access<TaskTurnView>(
				`${chatPath(link)}/${action}`,
				undefined,
				{
					...revision(source),
					...(!start && { text }),
				},
			);
			return (
				sameLink(link, result.session) &&
				(result.status === "answered" || result.status === "stopped")
			);
		});
	}
	async function allocate(
		kind: "new" | "start" | "first",
		first?: { text: string; attach(link: TaskTarget): void },
	) {
		if (
			!task?.assignee ||
			task.status !== "open" ||
			(kind === "start" && !canStart(task))
		)
			return false;
		const source = task;
		let started: Promise<boolean> | undefined;
		const linked = await once(`prepare:${task.id}`, async () => {
			const receipt = await grant.access<TaskSessionReceipt>(
				`${taskPath(source.id)}/sessions`,
				undefined,
				revision(source),
			);
			const next = prepared(source, receipt);
			if (!next || !grant.active()) return false;
			save(next);
			first?.attach(receipt.session);
			select(receipt.session.conversationId);
			if (kind !== "new") started = turn(next, receipt.session, first?.text);
			return true;
		});
		return started ?? linked;
	}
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
	function stop(target: TaskTarget) {
		if (
			task?.status !== "open" ||
			!session ||
			!matchesTarget(session, target) ||
			!currentAssignment(task, session)
		)
			return;
		void once(`stop:${targetKey(target)}`, async () => {
			const input: TaskStopInput = {
				assignmentVersion: session.assignmentVersion,
			};
			const result = await grant.access<TaskStopView>(
				`${chatPath(target)}/stop`,
				undefined,
				input,
			);
			return result.stopped;
		});
	}
	return {
		create,
		change,
		prepare: () => allocate("new"),
		start,
		onFirst,
		onSend,
		stop,
		busy,
		error,
		clearError: () => setError(undefined),
	};
}

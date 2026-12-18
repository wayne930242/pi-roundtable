import { useState } from "react";
import type {
	TaskStopView,
	TaskTodoAssignInput,
	TaskTodoCommentInput,
	TaskTodoCommentView,
	TaskTodoStartInput,
	TaskTodoStopInput,
	TaskTodoTurnView,
	TaskTodoView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { type TodoBoard, todoKey } from "./campaign-link.ts";
import { translate as t } from "./messages.ts";
import { currentRoute } from "./router.ts";
import type { TaskGrant } from "./task-board-reads.ts";
import {
	type TodoMemory,
	type TodoTurn,
	todoPath,
	validTodo,
} from "./todo-board.ts";

export const checkTodo = () =>
	t("Check the to-do before trying again. Your change may already be saved.");

export function useTodoWrites(
	grant: TaskGrant,
	link: TodoBoard & { id: string },
	memory: TodoMemory,
	current: () => boolean,
) {
	const { id } = link;
	const path = todoPath(link);
	const turn = memory.changed.use(() => memory.turns.get(id));
	const busy = memory.changed.use(() => memory.writes.has(id));
	const draft = memory.changed.use(() => memory.drafts.get(id));
	const [notice, tell] = useState<{ text: string; error?: true }>();
	const here = () =>
		grant.active() &&
		current() &&
		currentRoute().pane === "tasks" &&
		currentRoute().key === todoKey(link);
	function edit(assignment: number, text: string) {
		if (!here() || memory.writes.has(id)) return;
		if (text) memory.drafts.set(id, { assignment, text });
		else memory.drafts.delete(id);
		memory.changed.emit();
	}
	function warn(text = checkTodo()) {
		tell({ text, error: true });
	}
	function refused(error: unknown) {
		if (
			error instanceof ApiFailure &&
			[401, 403, 404].includes(error.status ?? 0)
		)
			memory.forgetDraft(id);
		if (here())
			warn(
				error instanceof ApiFailure && error.status === 409
					? t("This to-do changed. Review it before trying again.")
					: checkTodo(),
			);
	}
	async function write(save: () => Promise<boolean>) {
		if (!here() || memory.writes.has(id)) return false;
		memory.writes.add(id);
		memory.changed.emit();
		tell(undefined);
		try {
			const ok = await save();
			if (!ok && here()) warn();
			return ok && here();
		} catch (error) {
			refused(error);
			return false;
		} finally {
			memory.writes.delete(id);
			memory.refresh();
		}
	}
	function assign(item: TaskTodoView, assignee: string, name: string) {
		return write(async () => {
			const next = await grant.access<TaskTodoView>(
				`${path}/assign`,
				undefined,
				{ version: item.version, assignee } satisfies TaskTodoAssignInput,
			);
			if (
				!current() ||
				!validTodo(next) ||
				next.id !== id ||
				next.assignee !== assignee ||
				next.version !== item.version + 1 ||
				next.assignmentVersion !== next.version ||
				(item.threadId && next.threadId !== item.threadId)
			)
				return false;
			if (here())
				tell({
					text: t("Reassigned to {name} without waking them.", { name }),
				});
			return true;
		});
	}
	function comment(item: TaskTodoView) {
		if (
			!draft?.text.trim() ||
			draft.assignment !== item.assignmentVersion ||
			memory.drafts.get(id) !== draft
		)
			return;
		void write(async () => {
			const saved = await grant.access<TaskTodoCommentView>(
				`${path}/discussion`,
				undefined,
				{
					assignmentVersion: draft.assignment,
					text: draft.text,
				} satisfies TaskTodoCommentInput,
			);
			if (
				!current() ||
				!saved.id ||
				!saved.threadId ||
				(item.threadId && saved.threadId !== item.threadId) ||
				saved.agent !== null ||
				saved.text !== draft.text
			)
				return false;
			if (memory.drafts.get(id) === draft) memory.drafts.delete(id);
			return true;
		});
	}
	function setTurn(next?: TodoTurn) {
		if (next) memory.turns.set(id, next);
		else memory.turns.delete(id);
		memory.changed.emit();
	}
	async function start(item: TaskTodoView) {
		if (!here() || memory.writes.has(id) || memory.turns.has(id)) return;
		const requestId = crypto.randomUUID();
		setTurn({ path, requestId, status: "pending" });
		tell(undefined);
		try {
			const result = await grant.access<TaskTodoTurnView>(
				`${path}/start`,
				undefined,
				{ requestId, version: item.version } satisfies TaskTodoStartInput,
			);
			if (memory.turns.get(id)?.requestId !== requestId) return;
			if (!["answered", "stopped", "failed"].includes(result.status))
				throw new ApiFailure(checkTodo());
			setTurn();
			if (here()) {
				if (result.status === "failed")
					warn(t("The knight could not finish this turn. Check the to-do."));
				else
					tell({
						text:
							result.status === "stopped"
								? t("Stopped")
								: t("The knight replied. Check the discussion and progress."),
					});
			}
		} catch (error) {
			if (memory.turns.get(id)?.requestId !== requestId) return;
			// A transport interruption is not proof the runner stopped. Keep the
			// original request stoppable through Files and a later authorized read.
			setTurn(
				error instanceof ApiFailure && error.status && error.status < 500
					? undefined
					: { path, requestId, status: "uncertain" },
			);
			refused(error);
		} finally {
			memory.refresh();
		}
	}
	async function stop() {
		if (
			!here() ||
			!turn ||
			turn.status === "stopping" ||
			memory.turns.get(id) !== turn
		)
			return;
		const { requestId } = turn;
		setTurn({ ...turn, status: "stopping" });
		try {
			const result = await grant.access<TaskStopView>(
				`${turn.path}/stop`,
				undefined,
				{ requestId } satisfies TaskTodoStopInput,
			);
			if (memory.turns.get(id)?.requestId !== requestId) return;
			if (typeof result.stopped !== "boolean")
				throw new ApiFailure(checkTodo());
			if (turn.status === "uncertain") setTurn();
			else if (!result.stopped) setTurn(turn);
			if (!result.stopped && here())
				warn(t("No matching turn was stopped. Check the to-do."));
		} catch (error) {
			if (memory.turns.get(id)?.requestId !== requestId) return;
			setTurn(turn);
			refused(error);
		} finally {
			memory.refresh();
		}
	}
	return {
		busy,
		draft,
		notice,
		turn,
		assign,
		comment,
		edit,
		start,
		stop,
		here,
	};
}

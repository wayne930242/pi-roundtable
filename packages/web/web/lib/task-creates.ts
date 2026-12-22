import type {
	TaskCreateInput,
	TaskDetailView,
	TaskSummaryView,
} from "../../src/api-types.ts";
import { MadeBefore } from "./made-before.ts";
import type { TaskGrant } from "./task-grant.ts";
import type {
	TaskSendResult,
	TaskTarget,
	TaskWorkspaceProps,
} from "./task-workspace.ts";
import type { taskMemory } from "./work-return.ts";

/** What a new task's sheet sends. */
export interface NewWords {
	requestId: string;
	title: string;
	assignee: string | null;
}

/** What was typed for a new task, and what is known of it. */
export interface NewTaskWords extends NewWords {
	/** Why these words are not known to be a task. */
	problem?: string | MadeBefore | undefined;
	/** The name of the task sent before them, which they were typed over and which then went wrong. */
	missed?: string | undefined;
}

/** What goes with the first turn of a conversation that is made for it. */
export interface First {
	text?: string;
	attach?(link: TaskTarget): void;
	/** The conversation is there and open, and its turn begins. */
	opened?(): void;
}

interface Actions {
	grant: TaskGrant;
	board: ReturnType<typeof taskMemory> | undefined;
	current(): boolean;
	authorized(key: string): boolean;
	once(
		key: string,
		write: () => Promise<boolean>,
		onMissing?: undefined,
		quiet?: boolean,
	): Promise<boolean>;
	save(task: TaskSummaryView): boolean;
	select(to: { taskId: string }): void;
	allocate(
		kind: "start" | "first",
		first: First,
		source: TaskSummaryView,
	): Promise<TaskSendResult>;
}

/** Nothing has happened to it since it was made. */
const untouched = (task: TaskSummaryView) =>
	task.status === "open" &&
	!task.sessions.length &&
	task.version === 1 &&
	task.assignmentVersion === 1;

/** The writes that make a task. The host makes one of each request id, however often it is sent. */
export function taskCreates({
	grant,
	board,
	current,
	authorized,
	once,
	save,
	select,
	allocate,
}: Actions) {
	/** Without `then` nothing is opened: the task only stands in the list, and its sheet says what went wrong. */
	async function make(
		input: TaskCreateInput,
		then?: (made: TaskDetailView) => void,
	) {
		let made: TaskDetailView | undefined;
		const write = async () => {
			const result = await grant.access<TaskDetailView>(
				"tasks",
				undefined,
				input,
			);
			if (!result.id || !save(result)) return false;
			made = result;
			then?.(result);
			return true;
		};
		await once("create", write, undefined, !then);
		return made;
	}
	const create = async (input: TaskCreateInput) =>
		!!(await make(input, ({ id }) => select({ taskId: id })));
	/** Undefined where it is not known that the task was made. */
	async function keep(input: NewWords) {
		const made = await make(input);
		// After a lost answer it can be a task of other words, or another knight's.
		return made &&
			(made.title !== input.title || made.assignee !== input.assignee)
			? new MadeBefore(made)
			: made;
	}
	/**
	 * Makes a task and has its knight start on it. `made` hears that it is saved, and `opened` that its
	 * page is there, or would be if the person had not gone elsewhere: neither waits for the turn.
	 */
	async function begin(
		input: NewWords,
		{ made, opened }: { made(): void; opened(): void },
	) {
		const task = await keep(input);
		if (!task || task instanceof MadeBefore) return task;
		made();
		const started =
			untouched(task) && (await allocate("start", { opened }, task));
		// Not started, it is a task like any other, and its page says what went wrong.
		if (!started) select({ taskId: task.id });
		opened();
		return task;
	}
	/** The first message to a knight; `flow` names the empty conversation it is written in. */
	function direct(
		assignee: string,
		flow: string,
	): NonNullable<TaskWorkspaceProps["onFirst"]> {
		return async (text, attach) => {
			let created: TaskDetailView | undefined;
			if (!current() || !text.trim()) return false;
			const before = board?.firstRequests.get(flow);
			const requestId = before ?? crypto.randomUUID();
			board?.firstRequests.set(flow, requestId);
			await once("create", async () => {
				const result = await grant.access<TaskDetailView>("tasks", undefined, {
					requestId,
					assignee,
				} satisfies TaskCreateInput);
				if (
					!result.id ||
					result.assignee !== assignee ||
					result.work ||
					!untouched(result)
				) {
					if (!before) return false;
					board?.firstRequests.delete(flow);
					throw new MadeBefore(result);
				}
				if (!save(result)) return false;
				board?.firstRequests.delete(flow);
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
				select({ taskId: created.id });
			}
			return result;
		};
	}
	return { create, keep, begin, direct };
}

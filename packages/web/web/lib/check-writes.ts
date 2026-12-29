import type {
	TaskCheckConfirmInput,
	TaskCheckInput,
	TaskDetailView,
	TaskSummaryView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { taskPath } from "./task-board-model.ts";
import type { TaskGrant } from "./task-grant.ts";

/** The suggested knight went, and another took the name. */
const replacedKnight = (failure: unknown): boolean =>
	failure instanceof ApiFailure &&
	failure.status === 400 &&
	failure.body !== null &&
	typeof failure.body === "object" &&
	"reason" in failure.body &&
	failure.body.reason === "suggested-knight-replaced";

interface Actions {
	grant: TaskGrant;
	task: TaskSummaryView | undefined;
	once(key: string, write: () => Promise<boolean>): Promise<boolean>;
	save(task: TaskSummaryView): boolean;
	/** Starts the saved handoff once. */
	start(task: TaskSummaryView): void;
}

/** What the owner decides about a check. One of them at a time, under the lock of the task itself. */
export function checkWrites({ grant, task, once, save, start }: Actions) {
	async function send(
		action: "confirm" | "cancel" | "retry",
		body: TaskCheckInput | TaskCheckConfirmInput,
	) {
		if (!task?.check) return;
		const { id, check } = task;
		const saved = await grant.access<TaskDetailView>(
			`${taskPath(id)}/check/${encodeURIComponent(check.id)}/${action}`,
			undefined,
			body,
		);
		return saved.id === id && save(saved) ? saved : undefined;
	}
	const plain = (action: "cancel" | "retry") => () => {
		if (!task?.check) return Promise.resolve(false);
		const { version } = task.check;
		return once(
			`task:${task.id}`,
			async () => !!(await send(action, { version })),
		);
	};
	return {
		cancel: plain("cancel"),
		retry: plain("retry"),
		/** Keeps the handoff, and with `run` starts it: nothing is started that was not kept first. */
		confirm(input: TaskCheckConfirmInput, run: boolean, replaced: () => void) {
			if (!task?.check) return Promise.resolve(false);
			return once(`task:${task.id}`, async () => {
				const saved = await send("confirm", input).catch((failure: unknown) => {
					if (replacedKnight(failure)) replaced();
					throw failure;
				});
				if (!saved || saved.check) return false;
				if (run) start(saved);
				return true;
			});
		},
	};
}

import { useState, useSyncExternalStore } from "react";
import { taskMemory, useWorkVisit } from "./work-return.ts";

/** The forms that change a task and hold what is typed until it is saved or given up. */
export type TaskForm = "edit" | "progress" | "assign";

export interface FormWords {
	/** The revision of the task the person saw as they wrote. */
	version: number;
	title?: string;
	description?: string;
	progress?: string;
	/** What the next knight is told. */
	handoff?: string;
	/** The knight chosen, null where the coordinator decides; none while that is open. */
	agent?: string | null | undefined;
}

/**
 * What was typed in one form of a task. It is held in the board's memory, so a form that went with
 * its page has its words when it is opened again; without a board it is held as long as the form.
 */
export function useTaskForm(taskId: string, form: TaskForm | undefined) {
	const visit = useWorkVisit();
	const [own] = useState(taskMemory);
	const { forms, changed } = visit?.memory.board ?? own;
	const read = () => form && forms.get(taskId)?.[form];
	const held = useSyncExternalStore(changed.subscribe, read, read);
	const put = (words: FormWords | undefined) => {
		if (!form) return;
		forms.set(taskId, { ...forms.get(taskId), [form]: words });
		changed.emit();
	};
	return {
		held,
		keep: (words: FormWords) => put(words),
		/** The person gave them up. */
		drop: () => put(undefined),
		/** They were saved, unless others were written since they were sent. */
		saved: (sent: FormWords | undefined) => {
			if (sent && read() === sent) put(undefined);
		},
	};
}

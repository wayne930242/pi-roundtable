import type { TaskSummaryView } from "../task-api-types.ts";

export type PocketTask = Pick<
	TaskSummaryView,
	"id" | "title" | "status" | "assignee" | "progress"
>;

export interface PocketNote {
	id: string;
	version: number;
	title: string;
	body: string;
	color: "vellum" | "sage" | "sky" | "rose" | "stone";
	pinned: boolean;
	archivedAt: string | null;
	createdAt: string;
	updatedAt: string;
	tasks: PocketTask[];
}

/** POST pocket/:id/task. Only the supplied description is shared with the task. */
export interface PocketTaskInput {
	requestId: string;
	title: string;
	assignee: string | null;
	description?: string;
}
export interface PocketTaskReceipt {
	note: PocketNote;
	task: PocketTask;
}

/** POST pocket/from-task. The first save copies the title and description; retries return the existing note. */
export interface PocketFromTaskInput {
	requestId: string;
	taskId: string;
}

export interface PocketPage {
	notes: PocketNote[];
	next: string | null;
}

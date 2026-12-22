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

export interface PocketPage {
	notes: PocketNote[];
	next: string | null;
}

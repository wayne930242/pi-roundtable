import type { CharacterSpec } from "pi-roundtable/characters";

export interface TaskRuleView {
	name: string;
	displayName: string;
	character?: CharacterSpec;
}

export interface TaskSessionView {
	conversationId: string;
	taskId: string;
	agent: string;
	createdAt: string;
	assignmentVersion: number;
	preview?: { text: string; at: string; count: number; fileName?: string };
}

export interface TaskSummaryView {
	id: string;
	version: number;
	title: string;
	description: string;
	status: "open" | "completed" | "archived";
	assignee: string | null;
	assignmentVersion: number;
	handoff: string;
	progress: string;
	createdAt: string;
	updatedAt: string;
	sessions: TaskSessionView[];
}

export interface TasksView {
	tasks: TaskSummaryView[];
	rules: TaskRuleView[];
}

type TaskFields = Pick<TaskSummaryView, "title" | "description" | "assignee">;
export type TaskCreateInput = Partial<TaskFields>;

/** A session can appear in history but can never be requested by a metadata write. */
export interface TaskUpdateInput {
	version: number;
	change:
		| { kind: "edit"; title: string; description: string }
		| { kind: "assign"; agent: string | null; handoff?: string }
		| { kind: "progress"; text: string }
		| { kind: "complete" }
		| { kind: "archive" }
		| { kind: "reopen" };
}

export interface TaskEventView {
	version: number;
	at: string;
	agent: string | null;
	change:
		| TaskUpdateInput["change"]
		| ({ kind: "create" } & TaskFields)
		| { kind: "newSession" };
}

export interface TaskDetailView extends TaskSummaryView {
	history: TaskEventView[];
}

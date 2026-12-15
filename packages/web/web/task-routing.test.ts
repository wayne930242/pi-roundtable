import { expect, test } from "bun:test";
import type { TaskSummaryView } from "../src/api-types.ts";
import { pageKey } from "./lib/router.ts";
import { keyForTask, selectTask } from "./lib/task-view.ts";

const a = { taskId: "a", conversationId: "old", assignmentVersion: 1 };
const b = { taskId: "a", conversationId: "current", assignmentVersion: 3 };
const tasks: Pick<TaskSummaryView, "id" | "sessions">[] = [
	{
		id: "a",
		sessions: [a, b].map((target) => ({
			...target,
			agent: "scout",
			createdAt: "2026-12-15T03:00:00Z",
		})),
	},
	{ id: "current", sessions: [] },
];

test("a card always opens the named conversation, never a task of the same name or the last assignment", () => {
	expect(keyForTask(a)).toBe("old");
	expect(selectTask(tasks, "old")).toEqual(a);
	expect(selectTask(tasks, "current")).toEqual(b);
	expect(selectTask(tasks, keyForTask({ taskId: "current" }))).toEqual({
		taskId: "current",
	});
	expect(selectTask(tasks, undefined)).toBeNull();
});

test("missing or mismatched links are unavailable rather than falling back to another conversation", () => {
	expect(selectTask(tasks, "gone")).toBeUndefined();
	expect(selectTask(tasks, keyForTask({ taskId: "gone" }))).toBeUndefined();
	expect(
		selectTask(
			tasks.map((task) => ({ ...task, id: "wrong" })),
			"old",
		),
	).toBeUndefined();
});

test("switching or returning to the index keeps the owner workspace and its drafts on both layouts", () => {
	for (const wide of [false, true]) {
		expect(pageKey("tasks", "old", wide)).toBe(
			pageKey("tasks", "current", wide),
		);
		expect(pageKey("tasks", "old", wide)).toBe(
			pageKey("tasks", undefined, wide),
		);
		expect(pageKey("tasks", "old", wide)).not.toBe(
			pageKey("room", "old", wide),
		);
	}
});

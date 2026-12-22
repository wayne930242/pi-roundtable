import { expect, test } from "bun:test";
import type { TaskSummary } from "pi-roundtable";
import { partial } from "pi-roundtable/testing";
import type { TaskStatusView } from "../api-types.ts";
import { PocketTasks } from "../pocket/tasks.ts";
import { taskStatus } from "./task-status.ts";

const at = new Date("2026-10-12T01:00:00Z");
const next = new Date("2026-10-19T07:30:00Z");
const summary = (id: string, over: Partial<TaskSummary>): TaskSummary => ({
	id,
	version: 1,
	title: id,
	description: "",
	status: "open",
	assignee: "scout",
	assignmentVersion: 1,
	handoff: "",
	progress: "",
	createdAt: at,
	updatedAt: at,
	sessions: [],
	...over,
});
const tasks = [
	summary("weekly", {
		standing: true,
		nextRun: next,
		nextRunZone: "Asia/Tokyo",
	}),
	summary("paused", { standing: true, nextRun: null }),
	summary("plain", {}),
];
/** Null where no schedule is due, and nothing at all for a task that is no standing one. */
const expected = [
	["weekly", next.toISOString(), "Asia/Tokyo"],
	["paused", null, undefined],
	["plain", undefined, undefined],
];
const told = (
	rows: { id: string; nextRun?: string | null; nextRunZone?: string }[],
) => rows.map(({ id, nextRun, nextRunZone }) => [id, nextRun, nextRunZone]);

test("a standing task's cards say when it goes out next, and in which time zone", async () => {
	const response = await taskStatus(
		partial({
			statusCards: async () =>
				tasks.map(({ id }) => ({
					taskId: id,
					conversationId: `chat:${id}`,
					agent: "scout",
					assignmentVersion: 1,
					status: "idle",
					revision: 1,
					placement: 1,
					placedAt: at,
					updatedAt: at,
					readOnly: false,
				})),
			list: async () => tasks,
		}) as Parameters<typeof taskStatus>[0],
		{ agents: () => [] },
		partial({ recheck: async () => undefined }) as Parameters<
			typeof taskStatus
		>[2],
		() => {
			throw new Error("no draft to look up");
		},
	);
	const { cards } = (await response.json()) as TaskStatusView;
	expect(
		told(cards.map(({ taskId, ...card }) => ({ ...card, id: taskId }))),
	).toEqual(expected);
});

test("a note's standing task says when it goes out next, and in which time zone", async () => {
	type Parts = ConstructorParameters<typeof PocketTasks>;
	const notes = new PocketTasks(
		partial({}) as Parts[0],
		partial({
			get: async (id: string) => tasks.find((one) => one.id === id),
		}) as Parts[1],
		partial({}) as Parts[2],
		partial({}) as Parts[3],
		{ view: async () => () => ({}) } as unknown as Parts[4],
	);
	const [note] = await notes.notes([
		{ links: tasks.map(({ id }) => id) } as Parameters<
			PocketTasks["notes"]
		>[0][number],
	]);
	expect(told(note?.tasks ?? [])).toEqual(expected);
});

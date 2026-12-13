import { expect, test } from "bun:test";
import type { TurnProgress } from "../domain/progress.ts";
import { taskProgress } from "./task-progress.ts";

const start = (toolCallId: string) => ({
	type: "tool_execution_start" as const,
	toolCallId,
	toolName: "read",
	args: { path: "secret" },
});
const end = (toolCallId: string, isError = false) => ({
	type: "tool_execution_end" as const,
	toolCallId,
	toolName: "read",
	result: "secret",
	isError,
});

test("parallel workers reuse ids, finish out of order and fail all unfinished calls exactly once", () => {
	const events: TurnProgress[] = [];
	const parent = {
		progress(event: TurnProgress) {
			events.push(event);
			throw new Error("surface failed");
		},
	};
	const workers = Array.from({ length: 8 }, () =>
		taskProgress(parent, () => parent),
	);
	for (const worker of workers) {
		for (const raw of ["a", "b", "c", "d"]) worker.observe(start(raw));
	}
	const ids = events.map((event) =>
		event.type === "tool_start" ? event.id : "",
	);
	expect(new Set(ids).size).toBe(32);
	for (const [index, worker] of workers.entries()) {
		worker.observe(end("c"));
		worker.observe(end("a", true));
		worker.close();
		worker.observe(end("d"));
		worker.observe(start("late"));
		worker.close();
		const endings = [2, 0, 1, 3].map((offset) => ({
			type: "tool_end" as const,
			id: ids[index * 4 + offset] ?? "",
			tool: "read",
			ok: offset === 2,
		}));
		expect(events.slice(-4)).toEqual(endings);
	}
	expect(events).toHaveLength(64);
	expect(JSON.stringify(events)).not.toContain("secret");
});

test("a worker cannot send late events or cleanup to a disposed or replaced turn", () => {
	const events: TurnProgress[] = [];
	const parent = { progress: (event: TurnProgress) => void events.push(event) };
	let active: typeof parent | undefined = parent;
	const worker = taskProgress(parent, () => active);
	worker.observe(start("a"));
	active = undefined;
	worker.observe(start("b"));
	active = { ...parent };
	worker.observe(end("a"));
	worker.observe(start("c"));
	worker.close();
	expect(events).toHaveLength(1);
});

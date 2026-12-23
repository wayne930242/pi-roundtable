import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ScheduleView } from "../src/api-types.ts";
import { hrefFor } from "./lib/router.ts";
import { type SteadyFixture, steadyFixture } from "./steady-fixture.tsx";
import { started } from "./task-column-fixture.ts";
import { settings, taskHost } from "./task-page-fixture.ts";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
	await import("./components/entry-schedules.tsx");
});
afterEach(() => f.reset());
afterAll(() => f.close());

const schedule = (id: number, over: Partial<ScheduleView>): ScheduleView => ({
	id,
	channel: `agenttask:raw-${id}`,
	label: `agenttask:raw-${id}`,
	title: `Schedule ${id}`,
	prompt: "Read them.",
	recurrence: { kind: "every", everyDays: 1, time: "08:00" },
	nextRun: "2099-01-01T08:00:00Z",
	createdBy: "Owner",
	...over,
});
const outline = {
	taskId: "Outline",
	conversationId: "chat:Outline",
	title: "Outline",
	knight: "Blue pencil",
};
async function boot(path: string, width = 1440) {
	const rows = [
		schedule(1, { task: outline }),
		schedule(2, { task: { ...outline, taskId: "other", title: "Other" } }),
		schedule(3, { task: null }),
	];
	const host = taskHost({
		tasks: [started("Outline", 1), started("Proofs", 2)],
	});
	const writes: unknown[] = [];
	await f.boot({
		path,
		width,
		settings,
		answer: (at, query, init) => {
			if (at === "api/schedules") return { schedules: rows };
			if (at === "api/schedules/1" && init?.method === "PATCH") {
				const { paused } = JSON.parse(String(init.body));
				writes.push(paused);
				Object.assign(rows[0] ?? {}, { paused, nextRun: null });
				return { ok: true };
			}
			return host.answer(at, query, init);
		},
	});
	return writes;
}

test("the pane names a task's schedule by its title and knight, links its conversation and shows no channel key", async () => {
	await boot("/app/schedules");
	const row = await f.shown(".schedule", "Schedule 1");
	expect(row.textContent).toContain("Outline · Blue pencil");
	expect(row.querySelector("a")?.getAttribute("href")).toBe(
		hrefFor("tasks", "chat:Outline"),
	);
	const hidden = await f.shown(".schedule", "Schedule 3");
	expect(hidden.textContent).toContain("Task unavailable.");
	expect(hidden.querySelector("a")).toBeNull();
	// It can still be paused and cancelled.
	expect(hidden.querySelectorAll("button")).toHaveLength(2);
	expect(f.page.container.textContent).not.toContain("agenttask:");
});

test("the task's page shows its own schedules with the next run, and pauses one", async () => {
	const writes = await boot(`/app/tasks/${encodeURIComponent("chat:Outline")}`);
	const button = await f.shown(".task-page .entry-schedules", "1 schedule");
	expect(button.textContent).toContain("next ");
	await f.page.click(button);
	const pause = await f.shown("dialog[open] .work-reports button", "Pause");
	const listed = pause.closest(".work-reports")?.textContent;
	expect(listed).toContain("Schedule 1");
	expect(listed).not.toContain("Schedule 2");
	await f.page.click(pause);
	expect(writes).toEqual([true]);
	await f.shown(".task-page .entry-schedules", "Paused");
});

test("the task's page reads its schedules again after a new connection, as a room's head does", async () => {
	await boot(`/app/tasks/${encodeURIComponent("chat:Outline")}`);
	await f.shown(".task-page .entry-schedules", "1 schedule");
	const reads = () => f.reads.filter((path) => path === "api/schedules");
	const before = reads().length;
	await f.ready();
	await f.shown(".task-page .entry-schedules", "1 schedule");
	expect(reads()).toHaveLength(before + 1);
});

test("a phone keeps the head of a task's page as it was, as it does a room's", async () => {
	await boot(`/app/tasks/${encodeURIComponent("chat:Outline")}`, 390);
	await f.shown(".task-page .page-lead", "Outline");
	expect(f.find(".task-page .entry-schedules")).toBeNull();
});

const menu = async () => {
	await f.page.click(
		await f.shown('.task-page .page-lead [aria-label="Task actions"]'),
	);
	return f.shown("dialog[open] .page-menu");
};

test("a phone's task menu has one row for the schedules, which opens the same sheet", async () => {
	const writes = await boot(
		`/app/tasks/${encodeURIComponent("chat:Outline")}`,
		390,
	);
	await f.shown(".task-page .page-lead", "Outline");
	await menu();
	const row = await f.shown("dialog[open] .page-menu button", "1 schedule");
	expect(row.textContent).toContain("next ");
	await f.page.click(row);
	const pause = await f.shown("dialog[open] .work-reports button", "Pause");
	expect(f.find("dialog[open] .page-menu")).toBeNull();
	expect(pause.closest(".work-reports")?.textContent).toContain("Schedule 1");
	await f.page.click(pause);
	expect(writes).toEqual([true]);
	await f.shown("dialog[open] .work-reports button", "Resume");
	await f.page.click(await f.shown("dialog[open] .sheet-head button"));
	await menu();
	await f.shown("dialog[open] .page-menu button", "Paused");
});

test("a phone's task menu says nothing of schedules when the task has none", async () => {
	await boot(`/app/tasks/${encodeURIComponent("chat:Proofs")}`, 390);
	await f.shown(".task-page .page-lead", "Proofs");
	const read = Date.now() + 1500;
	while (!f.reads.includes("api/schedules")) {
		if (Date.now() > read) throw new Error("the schedules were never read");
		await f.page.act(() => Bun.sleep(10));
	}
	await f.page.act(() => Bun.sleep(20));
	const shown = await menu();
	expect(shown.textContent).toContain("Archive");
	expect(shown.textContent).not.toContain("schedule");
});

test("a desktop's task menu leaves the schedules to the head", async () => {
	await boot(`/app/tasks/${encodeURIComponent("chat:Outline")}`);
	await f.shown(".task-page .entry-schedules", "1 schedule");
	expect((await menu()).textContent).not.toContain("1 schedule");
});

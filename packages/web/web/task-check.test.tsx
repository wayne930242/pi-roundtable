import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type {
	StandingRequestView,
	TaskCheckView,
	TaskSummaryView,
	TasksView,
} from "../src/api-types.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { pocketServer } from "./pocket-fixture.ts";
import {
	desk,
	guide,
	type SteadyFixture,
	scribe,
	steadyFixture,
} from "./steady-fixture.tsx";
import { aTask, started } from "./task-column-fixture.ts";
import { settings, type TaskBoard, taskHost } from "./task-page-fixture.ts";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
	await import("./pages/pocket.tsx");
});
afterEach(async () => {
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

const PAGE = '.steady-pane[data-pane="board"]';
const SHEET = "dialog[open] .new-task";
const text = (node: Element | null | undefined) => node?.textContent ?? "";
const until = async (done: () => unknown, what: string) => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(`never: ${what}\n${text(f.find(PAGE)).slice(0, 800)}`);
		await f.page.act(() => Bun.sleep(10));
	}
};
const all = (selector: string) => [
	...f.page.container.querySelectorAll<HTMLElement>(selector),
];
const press = async (selector: string, label: string) =>
	f.page.click(await f.shown(`${selector} button`, label));
const choose = async (selector: string, value: string) => {
	const select = (await f.shown(selector)) as HTMLSelectElement;
	await f.page.act(() => {
		select.value = value;
		select.dispatchEvent(new Event("change", { bubbles: true }));
	});
};
const changed = () => f.page.act(() => tapFrame({ type: "changed" }));
const labels = (selector: string) => all(`${selector} button`).map(text);
/** The rows of a section, each as its title and its line. */
const section = (id: string) =>
	all(`[data-section="${id}"] .column-row`).map((row) => [
		text(row.querySelector("strong")),
		text(row.querySelector("small")),
	]);

const check = (over: Partial<TaskCheckView> = {}): TaskCheckView => ({
	id: "3f0e2f4e-6c0c-4f43-9c5f-2f1f3f5b7a10",
	version: 1,
	fresh: true,
	state: "checking",
	...over,
});
const review = {
	agent: "guide",
	taskVersion: 1,
	duplicateCheck: "Nothing alike among 12 tasks",
	document: "Draft ten questions.",
	assignee: "scribe",
};
const looked = (over: Partial<TaskCheckView> = {}) =>
	aTask("Survey", 0, {
		description: "Questions for the year-end survey",
		assignee: "scribe",
		work: {},
		check: check({ version: 2, state: "reviewed", review, ...over }),
	});

/** A host whose coordinator looks over new tasks, and answers the owner's decisions. */
async function boot(board: TaskBoard, width = 390, checks = true) {
	const swap = (next: TaskSummaryView) => {
		board.tasks = (board.tasks ?? []).map((one) =>
			one.id === next.id ? next : one,
		);
		return { ...next, history: [] };
	};
	const host = taskHost({
		get tasks() {
			return board.tasks;
		},
		set tasks(tasks) {
			board.tasks = tasks;
		},
		requests: board.requests,
		write(path, body) {
			const own = board.write?.(path, body);
			if (own !== undefined) return own;
			if (!checks) return;
			if (path === "api/tasks") {
				const made = aTask(`made${board.tasks?.length ?? 0}`, 0, {
					title: String(body.title ?? ""),
					description: String(body.description ?? ""),
					assignee: (body.assignee as string | null) ?? null,
					work: {},
					check: check(
						body.schedules
							? {
									request: "request",
									schedules: body.schedules as TaskCheckView["schedules"],
								}
							: {},
					),
				});
				board.tasks = [made, ...(board.tasks ?? [])];
				return { ...made, history: [] };
			}
			const [, id, action] =
				/^api\/tasks\/([^/]+)\/check\/[^/]+\/(\w+)$/.exec(path) ?? [];
			const task = board.tasks?.find((one) => one.id === id);
			if (!task?.check) return;
			const { check: held, ...rest } = task;
			if (action === "retry")
				return swap({
					...rest,
					check: check({ version: held.version + 1 }),
				});
			const version = task.version + 1;
			if (action === "cancel")
				return swap({ ...rest, version, status: "archived" });
			return swap({
				...rest,
				version,
				title: String(body.title),
				description: String(body.document),
				assignee: body.assignee as string | null,
			});
		},
	});
	const notes = pocketServer();
	await f.boot({
		width,
		path: "/app/tasks",
		rooms: [guide, desk, scribe],
		settings,
		answer: async (path, query, init) => {
			if (path.startsWith("api/pocket")) return notes.answer(path, query, init);
			const answer = await host.answer(path, query, init);
			if (path !== "api/tasks" || init?.method === "POST" || !checks)
				return answer;
			const page = answer as TasksView;
			return {
				...page,
				checks: true,
				// Only a read of the task itself has the findings.
				tasks: page.tasks.map((task) => {
					if (!task.check) return task;
					const { review: _, ...rest } = task.check;
					return { ...task, check: rest };
				}),
			};
		},
	});
	return host;
}
const sheet = async (board: TaskBoard = {}, width?: number) => {
	const host = await boot({ tasks: [started("Outline", 1)], ...board }, width);
	await f.page.click(await f.shown(".task-blank"));
	await f.shown(SHEET);
	return host;
};
const open = async (title: string) => {
	await f.page.click(await f.shown(".task-row", title));
	return f.shown(`${PAGE} .page-lead`, title);
};

for (const width of [390, 1440])
	test(`at ${width} a new task has one way on, to the coordinator, and stands in the list at once`, async () => {
		const host = await sheet({}, width);
		expect(all(`${SHEET} [role="radio"]`).map(text)).toEqual([
			"Let The guide suggest",
			"Blue pencil",
			"Quill",
		]);
		expect(labels(`${SHEET} .new-acts`)).toEqual(["Have The guide look at it"]);
		// Without words there is nothing to look at.
		await press(SHEET, "Have The guide look at it");
		await f.shown(`${SHEET} [role="alert"]`, "Say what is to be done.");
		expect(host.writes).toEqual([]);
		await f.type(`${SHEET} input`, "Sort the maps");
		await press(SHEET, "Blue pencil");
		await press(SHEET, "Have The guide look at it");
		await f.shown(".task-row", "Sort the maps");
		expect(section("active")).toContainEqual([
			"Sort the maps",
			"Blue pencil · The guide is looking at it",
		]);
		expect(host.writes.map(({ path }) => path)).toEqual(["api/tasks"]);
		expect(host.writes[0]?.body).toEqual({
			requestId: expect.any(String),
			title: "Sort the maps",
			assignee: "scribe",
		});
	});

test("Repeat asks when, keeps it while the sheet is closed, and sends the times along", async () => {
	const host = await sheet();
	await f.type(`${SHEET} input`, "Sort the maps");
	expect(f.find(`${SHEET} .standing-timings`)).toBeFalsy();
	await f.page.click(await f.shown(`${SHEET} .new-repeat input`));
	await press(SHEET, "Have The guide look at it");
	await f.shown(`${SHEET} [role="alert"]`, "Choose when it is to run.");
	expect(host.writes).toEqual([]);
	await choose(`${SHEET} [name="standing-kind"]`, "weekly");
	await f.type(`${SHEET} [name="standing-time"]`, "09:00");
	await f.page.click(await f.shown(`${SHEET} .standing-days input`));
	await f.page.click(await f.shown('dialog[open] [aria-label="Close"]'));
	await until(() => !f.find(SHEET), "closed");
	await f.page.click(await f.shown(".task-blank"));
	await f.shown(`${SHEET} .standing-days`);
	await press(SHEET, "Have The guide look at it");
	await f.shown(".task-row", "Sort the maps");
	expect(host.writes[0]?.body).toMatchObject({
		title: "Sort the maps",
		assignee: null,
		schedules: [{ kind: "weekly", time: "09:00", weekdays: ["mon"] }],
	});
});

test("a lost answer leaves the words, and sends the same request again", async () => {
	let lost = true;
	const host = await sheet({
		write: (path) => {
			if (path !== "api/tasks" || !lost) return;
			lost = false;
			return Response.json({}, { status: 502 });
		},
	});
	await f.type(`${SHEET} input`, "Sort the maps");
	await press(SHEET, "Have The guide look at it");
	await f.shown(`${SHEET} [role="alert"]`, "may already be saved");
	await press(SHEET, "Have The guide look at it");
	await f.shown(".task-row", "Sort the maps");
	const [one, two] = host.posted("api/tasks");
	expect(two?.body).toEqual(one?.body as never);
});

test("while the coordinator looks, its page says so and offers only to cancel", async () => {
	const host = await boot({
		tasks: [looked({ state: "checking", version: 1, review: undefined })],
	});
	await open("Survey");
	await f.shown(`${PAGE} .check-state`, "The guide is looking at it");
	expect(text(f.find(`${PAGE} .check-asked`))).toContain(
		"Questions for the year-end survey",
	);
	expect(f.find(`${PAGE} .lead-act`)).toBeFalsy();
	expect(f.find(`${PAGE} .composer`)).toBeFalsy();
	expect(labels(`${PAGE} .task-check`)).toEqual(["Cancel this task"]);
	await press(`${PAGE} .task-check`, "Cancel this task");
	await until(() => host.posted("/cancel").length, "cancelled");
	expect(host.posted("/cancel")[0]?.body).toEqual({ version: 1 });
	await f.shown(`${PAGE} .lead-act`, "Reopen");
});

test("a check that failed waits for the person, says why and is tried again", async () => {
	const host = await boot({
		tasks: [
			looked({ state: "failed", failure: "unavailable", review: undefined }),
		],
	});
	await f.shown(".task-row", "Survey");
	expect(section("waiting")).toEqual([
		["Survey", "Blue pencil · The check did not finish"],
	]);
	await open("Survey");
	await f.shown(`${PAGE} .check-state`, "The guide is not there");
	expect(labels(`${PAGE} .task-check`)).toEqual([
		"Try again",
		"Cancel this task",
	]);
	await press(`${PAGE} .task-check`, "Try again");
	await f.shown(`${PAGE} .check-state`, "The guide is looking at it");
	expect(host.posted("/retry").map(({ body }) => body)).toEqual([
		{ version: 2 },
	]);
});

test("Run now keeps the edited handoff and then starts it, once however often it is pressed", async () => {
	const gate = Promise.withResolvers<void>();
	const board: TaskBoard = {
		tasks: [looked()],
		write: (path) =>
			path.endsWith("/start")
				? gate.promise.then(() => Response.json({}, { status: 502 }))
				: undefined,
	};
	const host = await boot(board);
	await f.shown(".task-row", "Survey");
	expect(section("waiting")).toEqual([
		["Survey", "Blue pencil · Your decision"],
	]);
	await open("Survey");
	await f.shown(`${PAGE} .check-found`, "Nothing alike among 12 tasks");
	await f.shown(`${PAGE} .check-ask`, "Run it now?");
	await f.type(`${PAGE} [name="document"]`, "Draft twelve questions.");
	const run = await f.shown(`${PAGE} .check-ask button`, "Run it now");
	await f.page.act(() => {
		run.click();
		run.click();
	});
	await until(() => host.posted("/start").length, "started");
	expect(host.writes.map(({ path }) => path.split("/").at(-1))).toEqual([
		"confirm",
		"start",
	]);
	expect(host.posted("/confirm")[0]?.body).toEqual({
		version: 2,
		taskVersion: 1,
		title: "Survey",
		document: "Draft twelve questions.",
		assignee: "scribe",
	});
	expect(host.posted("/start")[0]?.body).toMatchObject({ version: 2 });
	await f.page.act(async () => {
		gate.resolve();
		await Bun.sleep(20);
	});
});

test("Keep for later starts nobody, and the task can be started without another look", async () => {
	const host = await boot({ tasks: [looked()] });
	await open("Survey");
	await press(`${PAGE} .check-ask`, "Keep for later");
	await until(() => host.posted("/confirm").length, "kept");
	await f.shown(`${PAGE} .handoff-buttons button`, "Start");
	expect(host.posted("/start")).toEqual([]);
	expect(f.find(`${PAGE} .task-check`)).toBeFalsy();
	await press(`${PAGE} .handoff-buttons`, "Start");
	await until(() => host.posted("/start").length, "started");
	expect(host.posted("api/tasks")).toEqual([]);
});

test("another knight is only a suggestion, and nobody is not run", async () => {
	const host = await boot({
		tasks: [
			looked({
				reason: "Quill wrote the last one",
				review: { ...review, assignee: "quill" },
			}),
		],
	});
	await open("Survey");
	const select = (await f.shown(
		`${PAGE} [name="assignee"]`,
	)) as HTMLSelectElement;
	expect(select.value).toBe("scribe");
	const hint = await f.shown(`${PAGE} .check-suggestion`, "Quill");
	expect(text(hint)).toContain("Quill wrote the last one");
	await press(`${PAGE} .check-suggestion`, "Use this suggestion");
	expect(select.value).toBe("quill");
	await choose(`${PAGE} [name="assignee"]`, "");
	await press(`${PAGE} .check-ask`, "Run it now");
	await f.shown(`${PAGE} .check-ask [role="alert"]`, "Choose a knight");
	expect(host.writes).toEqual([]);
});

test("a task that changed since is confirmed only once its words were seen", async () => {
	const board: TaskBoard = { tasks: [looked()] };
	const host = await boot(board);
	await open("Survey");
	await f.shown(`${PAGE} .check-ask`);
	board.tasks = [{ ...looked(), version: 2, description: "Other words" }];
	await changed();
	await f.shown(`${PAGE} .task-check [role="alert"]`, "Other words");
	const run = (await f.shown(
		`${PAGE} .check-ask button`,
		"Run it now",
	)) as HTMLButtonElement;
	expect(run.disabled).toBe(true);
	await press(`${PAGE} .task-check`, "Use current version");
	await press(`${PAGE} .check-ask`, "Keep for later");
	await until(() => host.posted("/confirm").length, "kept");
	expect(host.posted("/confirm")[0]?.body).toMatchObject({ taskVersion: 2 });
});

const weekly = {
	kind: "weekly" as const,
	time: "09:00",
	weekdays: ["mon" as const],
};
const daily = {
	kind: "every" as const,
	time: "07:00",
	startDate: "2099-01-01",
	everyDays: 1,
};
test("a standing task opens on its handoff, with the owner's own knight and times", async () => {
	const requests = [
		{
			id: "request",
			taskId: "Survey",
			createdAt: new Date().toISOString(),
			agent: null,
			conversationId: null,
			reason: null,
			suggestedSchedule: null,
			futureWork: null,
			status: "pending",
			version: 2,
			decidedAt: null,
			review: { ...review, assignee: "quill", schedules: [daily] },
		} as StandingRequestView,
	];
	const board: TaskBoard = {
		tasks: [
			looked({
				request: "request",
				schedules: [weekly],
				reason: "Mornings are quiet",
				review: undefined,
			}),
		],
		requests,
	};
	const host = await boot(board);
	await f.page.click(await f.shown(".task-row", "Survey"));
	const editor = await f.shown(`${PAGE} .standing-editor`);
	await f.shown(`${PAGE} .standing-editor`, "Nothing alike among 12 tasks");
	const value = (name: string) =>
		editor.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value;
	expect(value("standing-assignee")).toBe("scribe");
	expect(value("standing-kind")).toBe("weekly");
	expect(value("standing-time")).toBe("09:00");
	await f.shown(`${PAGE} .check-suggestion`, "Mornings are quiet");
	// It is new, not made standing from work it did before, and Cancel says what it cancels.
	await f.shown(`${PAGE} .standing-editor h2`, "New standing task");
	await f.shown(`${PAGE} .standing-editor button`, "Cancel this task");
	const confirm = (await f.shown(
		`${PAGE} .standing-editor button`,
		"Confirm as a standing task",
	)) as HTMLButtonElement;
	await until(() => !confirm.disabled, "ready");
	expect(text(editor)).not.toMatch(/campaign|items/i);
	expect(host.writes).toEqual([]);
	await press(`${PAGE} .check-suggestion`, "Use this suggestion");
	expect(value("standing-assignee")).toBe("quill");
	expect(value("standing-time")).toBe("07:00");
});

test("a handoff and a first message go to the coordinator too, and start nobody", async () => {
	const host = await sheet();
	await press(SHEET, "Write a handoff first");
	await f.shown(`${PAGE} .handoff-editor`);
	expect(labels(`${PAGE} .handoff-buttons`)).toEqual([
		"Have The guide look at it",
	]);
	await f.type(`${PAGE} [name="document"]`, "Sort the maps by year");
	await press(`${PAGE} .handoff-buttons`, "Have The guide look at it");
	await f.shown(`${PAGE} .check-state`, "The guide is looking at it");
	expect(host.writes.map(({ path }) => path)).toEqual(["api/tasks"]);
	expect(host.writes[0]?.body).toMatchObject({
		description: "Sort the maps by year",
		work: {},
	});
});

test("a host without the option keeps its sheet", async () => {
	const host = await boot({ tasks: [started("Outline", 1)] }, 390, false);
	await f.page.click(await f.shown(".task-blank"));
	await f.shown(SHEET);
	expect(labels(`${SHEET} .new-acts`)).toEqual(["Keep for later", "Start"]);
	expect(f.find(`${SHEET} .new-repeat`)).toBeFalsy();
	expect(text(all(`${SHEET} [role="radio"]`)[0])).toBe("Nobody yet");
	expect(host.writes).toEqual([]);
});

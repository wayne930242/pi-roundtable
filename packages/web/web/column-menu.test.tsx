import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { StandingView, TaskSummaryView } from "../src/api-types.ts";
import { closeMenu } from "./lib/action-menu.ts";
import {
	desk,
	guide,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";
import {
	answering,
	aTask,
	type Board,
	filed,
	roomOf,
	schedule,
	started,
	talk,
} from "./task-column-fixture.ts";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
});
afterEach(async () => {
	await f.page.act(() => closeMenu());
	await f.reset();
});
afterAll(() => f.close());

const SECTIONS = '.work-scroll[data-view="sections"]';
const FOUND = '.work-scroll[data-view="found"]';
const PAST = ".column-past";
const text = (node: Element | null | undefined) => node?.textContent ?? "";
const pause = (ms = 30) => f.page.act(() => Bun.sleep(ms));
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(`${what}: ${text(document.body).slice(0, 600)}`);
		await pause(10);
	}
};

const pausedSchedule = { ...schedule, id: 9, nextRun: null, paused: true };
const weekly = (id: number) => ({ ...schedule, id, title: `Report ${id}` });

const board = (): Board => ({
	tasks: [
		started("Outline", 1),
		aTask("Daily brief", 2, {
			standing: true,
			nextRun: "2026-12-31T07:30:00Z",
			version: 4,
		}),
		started("Done notes", 1, { status: "completed", version: 3 }),
		started("Old notes", 3, { status: "archived", version: 7 }),
	],
	sources: [
		talk("quill", "Quill", 1),
		talk("keeper", "Keeper", 2, {
			schedules: [weekly(1), weekly(2), weekly(3)],
		}),
		talk("quill", "Quill", 9, {
			current: false,
			readOnly: true,
			preview: "An earlier word",
		}),
	],
	receivers: [
		{
			room: "app:agent.pilot",
			generation: "d".repeat(64),
			kind: "agent",
			name: "pilot",
			displayName: "Pilot",
			helper: false,
			readOnly: true,
			schedules: [pausedSchedule],
		},
	],
	archive: [filed("gone", "Gone knight", 5)],
});

interface Call {
	method: string;
	path: string;
	body: unknown;
}

interface Options {
	purge?: boolean;
	width?: number;
	path?: string;
	/** A knight whose room the page's list does not hold. */
	unlisted?: string;
	/** Answers a write instead of the usual yes. */
	write?: (call: Call) => Response | undefined;
}

const slot = (number: number) => ({
	slot: number,
	recurrence: {
		kind: "weekly" as const,
		time: "09:00",
		weekdays: ["mon" as const],
	},
	timeZone: "UTC",
	paused: false,
	nextRun: "2026-12-31T09:00:00Z",
});
const standingView: StandingView = {
	settings: {
		id: "confirmation",
		taskId: "Daily brief",
		version: 2,
		taskVersion: 3,
		assignmentVersion: 1,
		source: null,
		document: "Say what is new.",
		assignee: "scribe",
		timeZone: "UTC",
		schedules: [slot(0).recurrence, slot(1).recurrence],
	},
	schedules: [slot(0), slot(1)],
	nextRun: "2026-12-31T09:00:00Z",
};

/** The host does what it is told, so the next read shows it. */
function write(data: Board, call: Call, query: URLSearchParams): unknown {
	const { method, path } = call;
	const body = call.body as {
		paused?: boolean;
		change?: { kind: string; title?: string };
	};
	const route = path.split("?")[0] ?? "";
	if (route.endsWith("/start-over")) {
		const room = decodeURIComponent(route.split("/")[2] ?? "");
		data.sources = data.sources?.map((one) =>
			one.room === room && one.current
				? { ...one, current: false, readOnly: true, schedules: [] }
				: one,
		);
		return { ok: true };
	}
	const scheduled = /^api\/schedules\/(\d+)$/.exec(route);
	if (scheduled) {
		const id = Number(scheduled[1]);
		data.sources = data.sources?.map((one) => ({
			...one,
			schedules:
				method === "DELETE"
					? one.schedules.filter((each) => each.id !== id)
					: one.schedules.map((each) =>
							each.id === id ? { ...each, paused: !!body.paused } : each,
						),
		}));
		return { ok: true };
	}
	if (method === "DELETE" && route.startsWith("api/tasks/sources/")) {
		const kept = (one: { segment: number }) =>
			one.segment !== Number(query.get("segment"));
		data.sources = data.sources?.filter(kept);
		data.archive = data.archive?.filter(kept);
		return { ok: true };
	}
	if (route.includes("/standing/schedules/")) {
		const parts = route.split("/");
		return { slot: Number(parts.at(-2)), action: parts.at(-1) };
	}
	const task = /^api\/tasks\/([^/]+)$/.exec(route);
	if (!task) return { ok: true };
	const id = decodeURIComponent(task[1] ?? "");
	const found = data.tasks?.find((one) => one.id === id);
	if (!found) return Response.json({}, { status: 404 });
	if (method === "DELETE") {
		data.tasks = data.tasks?.filter((one) => one !== found);
		return { ok: true };
	}
	const status: Record<string, TaskSummaryView["status"]> = {
		complete: "completed",
		archive: "archived",
		reopen: "open",
	};
	const next: TaskSummaryView = {
		...found,
		status: status[body.change?.kind ?? ""] ?? found.status,
		title: body.change?.title ?? found.title,
		version: found.version + 1,
	};
	data.tasks = data.tasks?.map((one) => (one === found ? next : one));
	return { ...next, history: [] };
}

/** Boots the board against that host, and records what it was told. */
async function boot(data: Board, options: Options = {}) {
	const calls: Call[] = [];
	const read = answering(data);
	await f.boot({
		path: options.path ?? "/app/tasks",
		width: options.width ?? 1440,
		rooms: [
			guide,
			desk,
			...(data.sources ?? [])
				.filter((one) => one.current && one.name !== options.unlisted)
				.map(roomOf),
		],
		answer: (path, query, init) => {
			const method = init?.method ?? "GET";
			if (method !== "GET") {
				const call = {
					method,
					path: path + (query.size ? `?${query}` : ""),
					body: init?.body ? JSON.parse(String(init.body)) : undefined,
				};
				calls.push(call);
				return options.write?.(call) ?? write(data, call, query);
			}
			if (path === "api/schedules")
				return {
					schedules: (data.sources ?? []).flatMap((one) =>
						one.schedules.map((each) => ({
							...each,
							room: one.room,
							channel: one.room,
							label: one.displayName,
							prompt: "Report.",
							createdBy: "Owner",
						})),
					),
				};
			if (path === "api/tasks/Daily%20brief/standing") return standingView;
			const answer = read(path, query);
			return path === "api/tasks" && options.purge
				? { ...(answer as object), purge: true }
				: answer;
		},
	});
	await f.shown(`${SECTIONS} .task-row`, "Outline");
	return calls;
}

const row = (name: string, view = SECTIONS) =>
	f.shown(`${view} .task-row`, name);
const openPast = async () => {
	await f.page.click(await f.shown(".column-past-row"));
	await f.shown(`${PAST} .task-row`);
};

const items = () =>
	[...document.querySelectorAll('[role="menu"] [role^="menuitem"] strong')].map(
		text,
	);
const menuOpen = () => until(() => items().length > 0, "a menu");
const close = async () => {
	await f.page.act(() => closeMenu());
	await pause();
};
const right = (target: HTMLElement) =>
	f.page.act(() => {
		target.dispatchEvent(
			new MouseEvent("contextmenu", {
				bubbles: true,
				cancelable: true,
				clientX: 20,
				clientY: 20,
			}),
		);
	});
const menuKey = (target: HTMLElement) =>
	f.page.act(() => {
		target.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "ContextMenu",
				bubbles: true,
				cancelable: true,
			}),
		);
	});
async function hold(target: HTMLElement) {
	const touch = (type: string) =>
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			clientX: 30,
			clientY: 30,
			pointerId: 1,
			pointerType: "touch",
			isPrimary: true,
		});
	await f.page.act(() => {
		target.dispatchEvent(touch("pointerdown"));
	});
	await pause(520);
	// The lift and the click that follows it.
	await f.page.act(() => {
		target.dispatchEvent(touch("pointerup"));
		target.click();
	});
}
const menuOf = async (target: HTMLElement) => {
	await close();
	await right(target);
	await menuOpen();
	return items();
};
async function choose(label: string) {
	const button = [
		...document.querySelectorAll<HTMLElement>(
			'[role="menu"] [role^="menuitem"]',
		),
	].find((one) => text(one.querySelector("strong")) === label);
	if (!button) throw new Error(`no ${label} in ${items().join()}`);
	await f.page.click(button);
	await pause(60);
}
const dialog = () =>
	[...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);
const button = (label: string) =>
	[...(dialog()?.querySelectorAll("button") ?? [])].find(
		(one) => text(one) === label,
	);
async function press(label: string) {
	await until(() => !!button(label), `the button ${label}`);
	await f.page.click(button(label) ?? null);
	await pause(80);
}
const shows = (words: string) =>
	until(() => text(document.body).includes(words), words);
const writes = (calls: Call[]) =>
	calls.map((one) => `${one.method} ${one.path}`);

const SCHEDULED = [
	"Manage schedules",
	"Pause all",
	"Edit knight",
	"Archive this conversation",
	"End standing",
];
const PLAIN = [
	"Archive this conversation",
	"Hide",
	"Edit knight",
	"Notifications",
];
const OPEN_TASK = [
	"Edit task",
	"Update progress",
	"Reassign",
	"Complete",
	"Archive",
];

test("a right click, the Menu key and a long press open each row's menu, and the hold opens no row", async () => {
	await boot(board());
	const rows: [string, string[]][] = [
		["Keeper", SCHEDULED],
		["Quill", PLAIN],
		["Outline", OPEN_TASK],
		[
			"Pilot",
			["Manage schedules", "Resume all", "Edit knight", "End standing"],
		],
		[
			"Daily brief",
			[
				"Manage schedules",
				"Pause all",
				"Edit task",
				"Update progress",
				"Reassign",
				"Complete",
				"End standing",
				"Archive",
			],
		],
	];
	for (const [name, expected] of rows) {
		expect([name, await menuOf(await row(name))]).toEqual([name, expected]);
		await close();
		await menuKey(await row(name));
		await menuOpen();
		expect([name, items()]).toEqual([name, expected]);
		await close();
		await hold(await row(name));
		await menuOpen();
		expect([name, items(), window.location.pathname]).toEqual([
			name,
			expected,
			"/app/tasks",
		]);
	}
});

test("a long press on a phone opens a sheet and does not also open the row; a tap still opens it", async () => {
	await boot(board(), { width: 390 });
	await hold(await row("Quill"));
	await menuOpen();
	expect(items()).toEqual(PLAIN);
	expect(window.location.pathname).toBe("/app/tasks");
	await close();
	await f.page.click(await row("Quill"));
	await until(() => window.location.pathname !== "/app/tasks", "the row opens");
});

test("every row with a menu has a way in beside it, named for the row", async () => {
	await boot(board());
	await f.page.click(
		await f.shown(`${SECTIONS} [aria-label="Actions for Quill"]`),
	);
	await menuOpen();
	expect(items()).toEqual(PLAIN);
	expect(window.location.pathname).toBe("/app/tasks");
});

test("past and search rows: an ended task, an archived one, and an ended segment, with a host that deletes", async () => {
	await boot(board(), { purge: true });
	await openPast();
	expect(await menuOf(await row("Done notes", PAST))).toEqual([
		"Reopen",
		"Archive",
	]);
	expect(await menuOf(await row("Old notes", PAST))).toEqual([
		"Reopen",
		"Delete for good",
	]);
	expect(await menuOf(await row("An earlier word", PAST))).toEqual([
		"Delete for good",
	]);
	expect(await menuOf(await row("Gone knight", PAST))).toEqual([
		"Delete for good",
	]);
	await close();
	await f.page.click(await f.shown(`${PAST} [aria-label="Back to tasks"]`));
	await f.type(".task-index input", "notes");
	expect(await menuOf(await row("Old notes", FOUND))).toEqual([
		"Reopen",
		"Delete for good",
	]);
});

test("a host that does not delete offers none: an ended segment has no menu, and no way in", async () => {
	await boot(board());
	await openPast();
	expect(await menuOf(await row("Old notes", PAST))).toEqual(["Reopen"]);
	await close();
	await right(await row("An earlier word", PAST));
	await hold(await row("Gone knight", PAST));
	await pause(60);
	expect(items()).toEqual([]);
	expect(window.location.pathname).toBe("/app/tasks");
	expect(f.find(`${PAST} [aria-label="Actions for Gone knight"]`)).toBeNull();
});

test("a conversation is archived after a question that says what is kept, and its row leaves for the past", async () => {
	const calls = await boot(board());
	await menuOf(await row("Quill"));
	await choose("Archive this conversation");
	await shows(
		"The conversation is archived. Memory and schedules are kept, and the next message begins a new one.",
	);
	expect(calls).toEqual([]);
	await press("Archive");
	expect(writes(calls)).toEqual([
		"POST api/rooms/app%3Aagent.quill/start-over",
	]);
	await until(
		() => !text(f.find(SECTIONS)).includes("Quill"),
		"the row leaves its section",
	);
	await openPast();
	await f.shown(`${PAST} .task-row`, "Last word of Quill");
});

test("all schedules are paused, and resumed, from the row", async () => {
	const calls = await boot(board());
	await menuOf(await row("Keeper"));
	await choose("Pause all");
	expect(writes(calls)).toEqual([
		"PATCH api/schedules/1",
		"PATCH api/schedules/2",
		"PATCH api/schedules/3",
	]);
	expect(calls[0]?.body).toEqual({ paused: true });
	await shows("Schedules paused.");
	await until(
		() => text(f.find(SECTIONS)).includes("3 schedules"),
		"the row is read again",
	);
	await pause(80);
	calls.length = 0;
	expect(await menuOf(await row("Keeper"))).toContain("Resume all");
	await choose("Resume all");
	expect(calls.map((one) => one.body)).toEqual([
		{ paused: false },
		{ paused: false },
		{ paused: false },
	]);
});

test("the schedules of a room are managed one by one in their list", async () => {
	const calls = await boot(board());
	await menuOf(await row("Keeper"));
	await choose("Manage schedules");
	await shows("Report 2");
	await f.page.click(
		await f.shown('dialog[open] [aria-label="Cancel Report 2"]'),
	);
	await shows("Cancel this schedule?");
	await press("Cancel schedule");
	expect(writes(calls)).toEqual(["DELETE api/schedules/2"]);
	await until(() => !text(document.body).includes("Report 2"), "dropped");
});

test("ending a room's standing asks, names how many, cancels them all and keeps the conversation", async () => {
	const calls = await boot(board());
	await menuOf(await row("Keeper"));
	await choose("End standing");
	await shows("This cancels all 3 schedules of Keeper.");
	await shows("The conversation stays and moves to Recent conversations.");
	expect(calls).toEqual([]);
	await press("End standing");
	expect(writes(calls)).toEqual([
		"DELETE api/schedules/1",
		"DELETE api/schedules/2",
		"DELETE api/schedules/3",
	]);
	await until(
		() =>
			text(f.find(`${SECTIONS} section[data-section="recent"]`)).includes(
				"Keeper",
			),
		"the conversation moves to the recent ones",
	);
});

test("a schedule that cannot be cancelled stops the ending, which says how far it got", async () => {
	const calls = await boot(board(), {
		write: ({ path }) =>
			path === "api/schedules/2"
				? Response.json({ error: "The store is away." }, { status: 500 })
				: undefined,
	});
	await menuOf(await row("Keeper"));
	await choose("End standing");
	await press("End standing");
	expect(writes(calls)).toEqual([
		"DELETE api/schedules/1",
		"DELETE api/schedules/2",
	]);
	await shows(
		"Cancelled 1 of 3 schedules. The rest are still set: The store is away.",
	);
	await until(
		() => text(f.find(SECTIONS)).includes("2 schedules"),
		"the row is read again",
	);
});

test("ending a standing task removes every schedule and then completes the task", async () => {
	const calls = await boot(board());
	await menuOf(await row("Daily brief"));
	await choose("End standing");
	await shows(
		"This removes all 2 schedules of “Daily brief” and then marks the task completed. A standing task cannot become an ordinary task again.",
	);
	expect(calls).toEqual([]);
	await press("End standing");
	expect(writes(calls)).toEqual([
		"POST api/tasks/Daily%20brief/standing/schedules/0/remove",
		"POST api/tasks/Daily%20brief/standing/schedules/1/remove",
		"POST api/tasks/Daily%20brief",
	]);
	expect(calls[0]?.body).toEqual({ id: "confirmation", taskVersion: 4 });
	expect(calls[2]?.body).toEqual({ version: 4, change: { kind: "complete" } });
	await until(
		() => !text(f.find(SECTIONS)).includes("Daily brief"),
		"the row is gone",
	);
});

test("a standing task whose second schedule cannot be removed stays open, and says so", async () => {
	const calls = await boot(board(), {
		write: ({ path }) =>
			path.endsWith("/schedules/1/remove")
				? Response.json({ error: "Refused." }, { status: 500 })
				: undefined,
	});
	await menuOf(await row("Daily brief"));
	await choose("End standing");
	await press("End standing");
	expect(writes(calls)).toEqual([
		"POST api/tasks/Daily%20brief/standing/schedules/0/remove",
		"POST api/tasks/Daily%20brief/standing/schedules/1/remove",
	]);
	await shows("Removed 1 of 2 schedules. The task is not completed: Refused.");
	await row("Daily brief");
});

test("a stale version says so and reads again, without a second try", async () => {
	const calls = await boot(board(), {
		write: ({ path }) =>
			path === "api/tasks/Outline"
				? Response.json({ error: "Conflict." }, { status: 409 })
				: undefined,
	});
	await menuOf(await row("Outline"));
	const reads = f.reads.length;
	await choose("Complete");
	await shows("This task changed. Check it before trying again.");
	await until(() => f.reads.length > reads, "read again");
	expect(writes(calls)).toEqual(["POST api/tasks/Outline"]);
});

test("the task actions of a row that is not open: edit, progress and archive", async () => {
	const calls = await boot(board());
	await menuOf(await row("Outline"));
	await choose("Edit task");
	await f.type("dialog[open] input", "Outline, again");
	await press("Save");
	expect(calls.at(-1)?.body).toEqual({
		version: 1,
		change: { kind: "edit", title: "Outline, again", description: "" },
	});
	await row("Outline, again");
	expect(window.location.pathname).toBe("/app/tasks");
	await menuOf(await row("Outline, again"));
	await choose("Update progress");
	await f.shown("dialog[open] textarea");
	await f.page.click(f.find('dialog[open] button[aria-label="Close"]'));
	await until(() => !dialog(), "the form closes");
	await menuOf(await row("Outline, again"));
	await choose("Reassign");
	await f.shown('dialog[open] input[type="radio"]');
	await f.page.click(f.find('dialog[open] button[aria-label="Close"]'));
	await until(() => !dialog(), "the sheet closes");
	await menuOf(await row("Outline, again"));
	await choose("Archive");
	await until(
		() => !text(f.find(SECTIONS)).includes("Outline, again"),
		"archived",
	);
});

test("an archived task is deleted after a question that names it, and its open page closes", async () => {
	const calls = await boot(board(), {
		purge: true,
		path: "/app/tasks/task%3AOld%20notes",
	});
	await openPast();
	await menuOf(await row("Old notes", PAST));
	await choose("Delete for good");
	await shows("“Old notes” is removed for good. This cannot be undone.");
	expect(calls).toEqual([]);
	await press("Delete for good");
	expect(calls).toEqual([
		{ method: "DELETE", path: "api/tasks/Old%20notes", body: { version: 7 } },
	]);
	await until(
		() => !text(f.find(PAST)).includes("Old notes"),
		"the row is gone",
	);
	await until(
		() => window.location.pathname === "/app/",
		"the open page closes",
	);
	// The past stays where it was.
	expect(f.find(PAST)).not.toBeNull();
});

test("an ended conversation segment is deleted by its place", async () => {
	const data = board();
	const earlier = data.sources?.find((one) => !one.current);
	const calls = await boot(data, { purge: true });
	await openPast();
	await menuOf(await row("An earlier word", PAST));
	await choose("Delete for good");
	await shows("This cannot be undone.");
	await press("Delete for good");
	expect(writes(calls)).toEqual([
		`DELETE api/tasks/sources/app%3Aagent.quill?generation=${"b".repeat(64)}&segment=${earlier?.segment}`,
	]);
	await until(
		() => !text(f.find(PAST)).includes("An earlier word"),
		"the row is gone",
	);
});

test("a refused delete says the host's reason, and the row stays", async () => {
	const calls = await boot(board(), {
		purge: true,
		write: ({ method }) =>
			method === "DELETE"
				? Response.json({ error: "Still running." }, { status: 409 })
				: undefined,
	});
	await openPast();
	await menuOf(await row("Old notes", PAST));
	await choose("Delete for good");
	await press("Delete for good");
	await shows("Still running.");
	expect(writes(calls)).toEqual(["DELETE api/tasks/Old%20notes"]);
	await row("Old notes", PAST);
});

test("a room the store does not list offers only what works", async () => {
	await boot(board(), { unlisted: "quill" });
	expect(await menuOf(await row("Quill"))).toEqual([
		"Archive this conversation",
		"Hide",
		"Edit knight",
	]);
});

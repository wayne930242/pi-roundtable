// What an independent review of the task page found, each as the person meets it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskStatusCardView, TaskSummaryView } from "../src/api-types.ts";
import { Sheet } from "./components/sheet.tsx";
import { SteadyPane } from "./components/steady-pane.tsx";
import { store } from "./lib/app-store.ts";
import { pocketServer, uuid } from "./pocket-fixture.ts";
import {
	desk,
	guide,
	type SteadyFixture,
	scribe,
	steadyFixture,
} from "./steady-fixture.tsx";
import { aTask, card, started } from "./task-column-fixture.ts";
import {
	approval,
	said,
	settings,
	several,
	standingRequest,
	type TaskBoard,
	taskHost,
} from "./task-page-fixture.ts";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
	await import("./pages/pocket.tsx");
	await import("./components/pocket-editor.tsx");
});
afterEach(async () => {
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

const PAGE = '.steady-pane[data-pane="board"]';
const LEAD = `${PAGE} .page-lead`;
const SHEET = "dialog[open] .new-task";
const text = (node: Element | null | undefined) => node?.textContent ?? "";
const until = async (done: () => unknown, what: string) => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await f.page.act(() => Bun.sleep(10));
	}
};
async function boot(
	board: TaskBoard,
	{ width = 390, path = "/app/tasks", note = false } = {},
) {
	const host = taskHost(board);
	// A note whose task is the board's first one.
	const [first] = board.tasks ?? [];
	const notes = pocketServer(note && first ? [{ tasks: [first] }] : []);
	await f.boot({
		width,
		path,
		rooms: [guide, desk, scribe],
		settings: {
			...settings,
			...(settings.app && { app: { ...settings.app, pocket: true } }),
		},
		answer: async (path, query, init) =>
			path.startsWith("api/pocket")
				? notes.answer(path, query, init)
				: host.answer(path, query, init),
	});
	if (board.approvals)
		await f.page.act(() =>
			store.dispatch({
				type: "ready",
				protocol: 1,
				principal: "owner",
				name: "owner",
				uploads: { perMessage: 3, maxBytes: 1000 },
				approvals: true,
			}),
		);
	return host;
}
const press = async (selector: string, label = "") =>
	f.page.click(await f.shown(selector, label));
const back = () =>
	f.page.act(async () => {
		window.history.back();
		await Bun.sleep(30);
	});
/** The modals of pages out of view: each would hold the whole window. */
const stuck = () =>
	[...f.page.container.querySelectorAll("dialog[open]")].filter((one) =>
		one.closest("[inert]"),
	).length;

// ── F001: a modal of a page that goes out of view ──

for (const width of [390, 1440])
	test(`at ${width} the files opened from the task's menu are not under the menu's modal`, async () => {
		await boot({ tasks: [started("Outline", 1)] }, { width });
		await press(".task-row", "Outline");
		await press(`${LEAD} [aria-label="Task actions"]`);
		await press("dialog[open] .page-menu a", "Files");
		await until(
			() => window.location.pathname === "/app/workspace",
			"the files",
		);
		expect(stuck()).toBe(0);
		// Back at the task its menu is closed, and opens again.
		await back();
		await f.shown(LEAD, "Outline");
		expect(f.find("dialog[open]")).toBe(null);
		await press(`${LEAD} [aria-label="Task actions"]`);
		await f.shown("dialog[open] .page-menu");
	});

test("Back from the new-task sheet leaves no modal over the page before it", async () => {
	await boot({ tasks: [started("Outline", 1)] }, { path: "/app/" });
	await f.go("tasks");
	await press(".task-blank");
	await f.type(`${SHEET} input`, "Sort the maps");
	await back();
	await until(() => window.location.pathname === "/app/", "back");
	expect(stuck()).toBe(0);
	// What was typed is still there.
	await f.go("tasks");
	await press(".task-blank");
	const field = (await f.shown(`${SHEET} input`)) as HTMLInputElement;
	expect(field.value).toBe("Sort the maps");
});

test("Back from the task's menu leaves no modal over the list", async () => {
	await boot({ tasks: [started("Outline", 1)] });
	await press(".task-row", "Outline");
	await press(`${LEAD} [aria-label="Task actions"]`);
	await f.shown("dialog[open] .page-menu");
	await back();
	await until(() => window.location.pathname === "/app/tasks", "back");
	expect(stuck()).toBe(0);
});

test("any sheet closes once with its page, and one its owner keeps open is there again with the page", async () => {
	await boot({});
	let closed = 0;
	const draw = (shown: boolean, close: () => void) =>
		f.page.render(
			<SteadyPane id="any" place="main" shown={shown} follows>
				<Sheet title="Any" open onClose={close}>
					Words
				</Sheet>
			</SteadyPane>,
		);
	const count = () => {
		closed += 1;
	};
	await draw(true, count);
	expect(f.find("dialog")?.hasAttribute("open")).toBe(true);
	await draw(false, count);
	await f.page.act(() => Bun.sleep(300));
	expect(f.find("dialog")?.hasAttribute("open")).toBe(false);
	expect(closed).toBe(1);
	// A sheet that is saving stays its owner's; it must not come back as one nobody can see.
	await draw(true, count);
	expect(f.find("dialog")?.hasAttribute("open")).toBe(true);
	expect(closed).toBe(1);
});

// ── F002: what "Try again" sends ──

test("a failed turn that something else began is not answered with an older instruction", async () => {
	const board: TaskBoard = {
		tasks: [started("Backup", 1)],
		cards: [card("Backup", "blocked")],
		said: {
			"chat:Backup": [
				said("a", "user", "Delete last year's copies"),
				said("b", "assistant", "Deleted."),
				said("c", "handoff", "The nightly report came in"),
			],
		},
	};
	const host = await boot(board);
	await press(".task-row", "Backup");
	const need = await f.shown(`${PAGE} .task-need`, "Stopped by an error");
	expect(text(need)).not.toContain("Try again");
	await press(`${PAGE} .task-need button`, "Say something else");
	expect(host.posted("/send")).toEqual([]);
});

// ── F005: one request id for each sheet ──

for (const [label, end] of [
	["Start", "/start"],
	["Keep for later", ""],
] as const)
	test(`${label} pressed again after a lost answer asks for the same task, not for a second one`, async () => {
		let lost = true;
		const made = new Map<unknown, TaskSummaryView>();
		const board: TaskBoard = {
			tasks: [started("Outline", 1)],
			// The host has the task, and its first answer is lost.
			write: (path, body) => {
				if (path !== "api/tasks") return undefined;
				const id = body.requestId ?? made.size;
				const old = made.get(id);
				const task =
					old ??
					aTask(`made${made.size}`, 0, {
						title: String(body.title),
						assignee: body.assignee as string,
					});
				if (!old) {
					made.set(id, task);
					board.tasks = [task, ...(board.tasks ?? [])];
				}
				if (lost) {
					lost = false;
					return Response.json({}, { status: 502 });
				}
				return { ...task, history: [] };
			},
		};
		const host = await boot(board);
		await press(".task-blank");
		await f.type(`${SHEET} input`, "Sort the maps");
		await press(`${SHEET} button`, "Blue pencil");
		await press(`${SHEET} button`, label);
		await f.shown(`${SHEET} [role="alert"]`, "Check the task list");
		// Closed and opened again it is still the same sheet.
		await press('dialog[open] [aria-label="Close"]');
		await until(() => !f.find(SHEET), "closed");
		await press(".task-blank");
		await press(`${SHEET} button`, label);
		await until(() => !f.find(SHEET), "done");
		expect(made.size).toBe(1);
		const [one, two] = host.posted("api/tasks").map(({ body }) => body);
		expect(one?.requestId).toMatch(/^[0-9a-f-]{36}$/);
		expect(two?.requestId).toBe(one?.requestId);
		if (end) await until(() => host.posted(end).length === 1, "started");
		// The next task is another one.
		await f.go("tasks");
		await press(".task-blank");
		await f.type(`${SHEET} input`, "Fold them");
		await press(`${SHEET} button`, "Keep for later");
		await until(() => host.posted("api/tasks").length === 3, "the next one");
		expect(host.posted("api/tasks")[2]?.body.requestId).not.toBe(
			one?.requestId,
		);
	});

test("a task that was made for nobody is not started when a knight was chosen after the answer was lost", async () => {
	const kept = aTask("made", 0, { title: "Sort the maps", assignee: null });
	const board: TaskBoard = {
		tasks: [started("Outline", 1)],
		write: (path) => {
			if (path !== "api/tasks") return undefined;
			board.tasks = [kept, started("Outline", 1)];
			return { ...kept, history: [] };
		},
	};
	const host = await boot(board);
	await press(".task-blank");
	await f.type(`${SHEET} input`, "Sort the maps");
	await press(`${SHEET} button`, "Blue pencil");
	await press(`${SHEET} button`, "Start");
	// The sheet says that it is there, and its page says how it stands.
	await press(`${SHEET} [role="alert"] button`, "Open that task");
	await f.shown(LEAD, "Unassigned");
	expect(host.posted("/start")).toEqual([]);
});

for (const [change, retyped, starts] of [
	["other words", "Sort the letters", false],
	["only a space at the end", "Sort the maps ", true],
] as const)
	test(`Start after a lost answer and ${change} ${starts ? "starts the task" : "starts nobody on the words that were replaced"}`, async () => {
		let made: TaskSummaryView | undefined;
		const board: TaskBoard = {
			tasks: [started("Outline", 1)],
			// The host keeps the words as they came first, and that answer is lost.
			write: (path, body) => {
				if (path !== "api/tasks") return undefined;
				if (made) return { ...made, history: [] };
				made = aTask("made", 0, {
					title: String(body.title),
					assignee: body.assignee as string,
				});
				board.tasks = [made, started("Outline", 1)];
				return Response.json({}, { status: 502 });
			},
		};
		const host = await boot(board);
		await press(".task-blank");
		await f.type(`${SHEET} input`, "Sort the maps");
		await press(`${SHEET} button`, "Blue pencil");
		await press(`${SHEET} button`, "Start");
		await f.shown(`${SHEET} [role="alert"]`, "Check the task list");
		await f.type(`${SHEET} input`, retyped);
		await press(`${SHEET} button`, "Start");
		if (starts) {
			await until(() => !f.find(SHEET), "done");
			await f.shown(LEAD, "Sort the maps");
			await until(() => host.posted("/start").length === 1, "started");
			return;
		}
		// The sheet keeps the new words and says that the first task is there.
		await f.shown(
			`${SHEET} [role="alert"]`,
			"“Sort the maps” was already made",
		);
		const field = (await f.shown(`${SHEET} input`)) as HTMLInputElement;
		expect(field.value).toBe(retyped);
		await press(`${SHEET} [role="alert"] button`, "Open that task");
		await f.shown(LEAD, "Sort the maps");
		await f.shown(LEAD, "Not started");
		expect(host.posted("/start")).toEqual([]);
	});

// ── F008: one word for how a task stands ──

const gone = { ...card("Backup", "reassigned"), readOnly: true };
const STANDS: [
	name: string,
	task: TaskSummaryView,
	cards: TaskStatusCardView[],
	word: string,
	over: Partial<TaskBoard>,
][] = [
	[
		"stopped by the person",
		started("Backup", 1),
		[card("Backup", "stopped")],
		"Idle",
		{},
	],
	[
		"completed",
		started("Backup", 1, { status: "completed" }),
		[card("Backup", "done")],
		"Completed",
		{},
	],
	[
		"waiting for an answer",
		started("Backup", 1),
		[card("Backup", "waiting")],
		"Waiting for your answer",
		{},
	],
	[
		"waiting for an approval",
		started("Backup", 1),
		[card("Backup", "waiting")],
		"Waiting for your approval",
		{ approvals: [approval("Backup")] },
	],
	[
		"a standing request to decide",
		started("Backup", 1, { standingPending: true, standingDecision: true }),
		[{ ...card("Backup", "idle"), standingDecision: true }],
		"Your decision",
		{ requests: [standingRequest("Backup")] },
	],
	[
		"given to another knight who has not started",
		started("Backup", 1, { assignee: "quill", assignmentVersion: 2 }),
		[gone],
		"Not started",
		{},
	],
];
for (const [name, task, cards, word, over] of STANDS)
	test(`the column, the head, the card and the note's chip say the same of a task ${name}`, async () => {
		const board: TaskBoard = { tasks: [task], cards, ...over };
		await boot(board, { width: 1440, path: "/app/", note: true });
		// The card of a conversation that was taken away says that; the others say how the task stands.
		const said = cards[0] === gone ? "Reassigned" : word;
		// What waits for an approval is read after the cards.
		await f.shown(".task-status .task-state", said);
		if (task.status === "open")
			expect(text(await f.shown(".task-row", "Backup"))).toContain(word);
		await f.go("tasks", "task:Backup");
		await f.shown(LEAD, "Backup");
		await until(() => text(f.find(`${LEAD} small`)).includes("·"), "the head");
		expect(text(f.find(`${LEAD} small`))).toEndWith(` · ${word}`);
		await f.go("pocket");
		await f.shown(`.pocket-item[data-note="${uuid(1)}"]`);
		expect(text(await f.shown(".pocket-chip"))).toBe(word);
	});

// ── F009: the conversation that asks ──

for (const [status, word] of [
	["waiting", "Waiting for your answer"],
	["blocked", "Stopped by an error"],
] as const)
	test(`a row that says "${word}" opens the conversation that does, not the newest`, async () => {
		await boot(
			{ tasks: [several("Outline", 3)], cards: [card("Outline", status)] },
			{ note: true },
		);
		await press(".task-row", word);
		await f.shown(`${PAGE} .task-need`, word);
		expect(text(f.find(`${PAGE} .page-switch`))).toContain("Conversation 1");
		expect(text(f.find(`${LEAD} small`))).toBe(`Blue pencil · ${word}`);
		// The same from the note it came from.
		await f.go("pocket", uuid(1));
		await press(".pocket-editor a.pocket-chip", word);
		await f.shown(`${PAGE} .task-need`, word);
	});

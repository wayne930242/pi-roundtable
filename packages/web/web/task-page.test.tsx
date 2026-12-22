import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { pocketServer } from "./pocket-fixture.ts";
import {
	desk,
	guide,
	type SteadyFixture,
	scribe,
	steadyFixture,
} from "./steady-fixture.tsx";
import { aTask, card, started, talk } from "./task-column-fixture.ts";
import {
	approval,
	said,
	settings,
	several,
	standingRequest,
	standingTask,
	type TaskBoard,
	taskHost,
} from "./task-page-fixture.ts";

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
const LEAD = `${PAGE} .page-lead`;
const LOG = `${PAGE} .turns`;
const text = (node: Element | null | undefined) => node?.textContent ?? "";
const settle = (ms = 20) => f.page.act(() => Bun.sleep(ms));
const until = async (done: () => unknown, what: string) => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(`never: ${what}\n${text(f.find(PAGE)).slice(0, 600)}`);
		await settle(10);
	}
};
type Boot = Parameters<SteadyFixture["boot"]>[0];
async function boot(board: TaskBoard, options: Boot = {}) {
	const host = taskHost(board);
	const notes = pocketServer();
	await f.boot({
		width: 390,
		path: "/app/tasks",
		rooms: [guide, desk, scribe],
		settings,
		...options,
		answer: async (path, query, init) =>
			(await options.answer?.(path, query, init)) ??
			(path.startsWith("api/pocket")
				? notes.answer(path, query, init)
				: host.answer(path, query, init)),
	});
	return host;
}
const open = async (title: string) => {
	await f.page.click(await f.shown(".task-row", title));
	return f.shown(LEAD, title);
};
const all = (selector: string) => [
	...f.page.container.querySelectorAll<HTMLElement>(selector),
];
const state = () => text(f.find(`${LEAD} small`));
/** The one action of the present state. */
const action = () => text(f.find(`${LEAD} .lead-act`));
const bubbles = () => all(`${LOG} .bubble`).map(text);
const press = async (selector: string, label: string) =>
	f.page.click(await f.shown(`${selector} button`, label));
const menu = async () => {
	await f.page.click(await f.shown(`${LEAD} [aria-label="Task actions"]`));
	return f.shown("dialog[open] .page-menu");
};
const changed = () => f.page.act(() => tapFrame({ type: "changed" }));

test("a task opens as its conversation, drawn as the coordinator's, with the box to go on under it", async () => {
	const host = await boot({ tasks: [started("Outline", 1)] });
	const lead = await open("Outline");
	await f.shown(`${LOG} .message`, "Did Outline");
	expect(bubbles()).toEqual(["Do Outline", "Did Outline"]);
	const [mine, theirs] = all(`${LOG} .message`);
	expect(mine?.dataset.mine).toBe("true");
	expect(theirs?.dataset.mine).toBeUndefined();
	expect(theirs?.querySelector("strong strong, .prose strong")).toBeTruthy();
	expect(theirs?.querySelector(".message-avatar .av-host")).toBeTruthy();
	expect(text(lead.querySelector("h2"))).toBe("Outline");
	expect(state()).toBe("Blue pencil · Idle");
	const box = (await f.shown(
		`${PAGE} .composer textarea`,
	)) as HTMLTextAreaElement;
	expect(box.placeholder).toBe("Go on…");
	await f.type(`${PAGE} .composer textarea`, "And the ending?");
	await f.page.click(await f.shown(`${PAGE} .composer-send`));
	await until(() => host.posted("/send").length, "sent");
	expect(host.posted("/send")[0]?.body).toMatchObject({
		text: "And the ending?",
	});
	// The parts that describe the task are a tab away, not above what was said.
	expect(text(f.find(PAGE))).not.toContain("Task history");
});

test("the newest messages come first, and scrolling up reads the older ones", async () => {
	const talkOf = Array.from({ length: 60 }, (_, at) =>
		said(`m${at}`, at % 2 ? "assistant" : "user", `Word ${at}`),
	);
	await boot({
		tasks: [started("Outline", 1)],
		said: { "chat:Outline": talkOf },
	});
	await open("Outline");
	await f.shown(`${LOG} .bubble`, "Word 59");
	const reads = () => f.reads.filter((path) => path.includes("/history"));
	expect(reads()).toHaveLength(1);
	expect(reads()[0]).toContain("latest=1");
	const first = bubbles();
	expect(first).not.toContain("Word 0");
	const scroller = await f.shown(`${PAGE} .room-scroll`);
	const top = async () => {
		await f.page.act(() => {
			scroller.scrollTop = 0;
			scroller.dispatchEvent(new Event("scroll"));
		});
		await settle();
	};
	await top();
	await until(() => bubbles().length > first.length, "an older page");
	expect(bubbles().slice(-first.length)).toEqual(first);
	await top();
	await until(() => bubbles()[0] === "Word 0", "the first word");
	expect(bubbles()).toEqual(talkOf.map((one) => one.text));
	expect((await f.shown(`${PAGE} .room-scroll`)) === scroller).toBe(true);
});

test("the header and the box stand before the first word is read, and stay the same nodes", async () => {
	const gate = Promise.withResolvers<void>();
	await boot(
		{ tasks: [started("Outline", 1)] },
		{
			answer: async (path) => {
				if (/tasks\/Outline(\/|$)/.test(path)) await gate.promise;
				return undefined;
			},
		},
	);
	const lead = await open("Outline");
	const box = await f.shown(`${PAGE} .composer textarea`);
	expect(state()).toBe("Blue pencil · Idle");
	expect(text(f.find(PAGE))).not.toContain("Task unavailable");
	expect(all(`${PAGE} .message`)).toEqual([]);
	await f.page.act(() => gate.resolve());
	await f.shown(`${LOG} .bubble`, "Did Outline");
	expect((await f.shown(LEAD)) === lead).toBe(true);
	expect((await f.shown(`${PAGE} .composer textarea`)) === box).toBe(true);
});

for (const [name, board, says, act] of [
	["Outline", { cards: ["running"] }, "Blue pencil · In progress", "Stop"],
	["Outline", {}, "Blue pencil · Idle", "Complete"],
	["Loose", {}, "Unassigned", "Assign knight"],
	["Folded", {}, "Blue pencil · Not started", "Start"],
	["Weekly", {}, /^Blue pencil · next /, "Start a campaign"],
	["Over", {}, "Blue pencil · Completed", "Reopen"],
] as const)
	test(`the header of a task reads "${says}" and offers only: ${act}`, async () => {
		const task = {
			Outline: started("Outline", 1),
			Loose: aTask("Loose", 1, { assignee: null }),
			Folded: aTask("Folded", 1),
			Weekly: standingTask("Weekly"),
			Over: started("Over", 1, { status: "completed" }),
		}[name];
		const cards = ("cards" in board ? board.cards : []).map((status) => ({
			...card(name, status),
			requestId: crypto.randomUUID(),
		}));
		await boot(
			{ tasks: [task], cards },
			{ path: `/app/tasks/${encodeURIComponent(`task:${name}`)}` },
		);
		await f.shown(LEAD, name);
		await until(
			() =>
				(typeof says === "string" ? state() === says : says.test(state())) &&
				action() === act,
			`${says} with ${act}: ${state()} with ${action()}`,
		);
		expect(all(`${LEAD} button`).map(text).filter(Boolean)).toEqual([act]);
	});

test("everything else a task can do is in the menu, in groups", async () => {
	await boot({ tasks: [started("Outline", 1)] });
	await open("Outline");
	await f.shown(`${LOG} .message`);
	const items = [...(await menu()).querySelectorAll("button, a")].map(text);
	for (const label of [
		"New conversation",
		"Create branch task",
		"Select original text",
		"Edit task",
		"Update progress",
		"Assign knight",
		"Webhook",
		"Files",
		"Archive",
	])
		expect(items).toContain(label);
	expect(items).not.toContain("Complete");
	expect(all("dialog[open] .page-menu section").length).toBeGreaterThanOrEqual(
		3,
	);
	await press("dialog[open]", "Update progress");
	await f.shown("dialog[open] textarea");
});

test("the tabs under the header hold the overview, the campaigns and what is completed, each at its own address", async () => {
	await boot({
		tasks: [
			started("Outline", 1, {
				description: "Two chapters",
				handoff: "Mind the names",
				progress: "Half way",
			}),
		],
	});
	const lead = await open("Outline");
	const tabs = () => all(`${PAGE} .page-tabs button`);
	const current = () =>
		text(tabs().find((tab) => tab.getAttribute("aria-current") === "page"));
	expect(current()).toBe("Conversation");
	await until(
		() =>
			tabs().map(text).join() ===
			"Conversation,Task overview,Campaigns,Completed 4",
		"the tabs with their count",
	);
	await press(`${PAGE} .page-tabs`, "Task overview");
	const about = text(await f.shown(`${PAGE} .task-content`));
	for (const part of ["Two chapters", "Mind the names", "Half way"])
		expect(about).toContain(part);
	expect(about).toContain("Conversation 1");
	expect((await f.shown(LEAD)) === lead).toBe(true);
	const address = window.location.pathname;
	await press(`${PAGE} .page-tabs`, "Campaigns");
	await f.shown(`${PAGE} .campaign-list`);
	expect(current()).toBe("Campaigns");
	expect(all(`${PAGE} h2`).map(text)).toEqual(["Outline"]);
	await f.go("tasks", "completed-todos:Outline");
	await f.shown(`${PAGE} .todo-results`);
	expect(current()).toBe("Completed 4");
	expect((await f.shown(LEAD)) === lead).toBe(true);
	await f.reset();
	await boot(
		{ tasks: [started("Outline", 1, { description: "Two chapters" })] },
		{ path: address },
	);
	expect(
		text(await f.shown(`${PAGE} .task-content`, "Two chapters")),
	).toBeTruthy();
});

test("an approval stands at the end of the conversation and is answered there", async () => {
	const ask = approval("Parcel");
	const host = await boot({
		tasks: [started("Parcel", 1)],
		cards: [card("Parcel", "waiting")],
		approvals: [ask],
	});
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
	const row = await f.shown(".task-row", "Waiting for your approval");
	await f.page.click(row);
	const need = await f.shown(`${PAGE} .task-need`, "Send the parcel");
	expect(state()).toBe("Blue pencil · Waiting for your approval");
	const last = all(`${LOG} .message`).at(-1);
	expect(
		!!last &&
			!!(last.compareDocumentPosition(need) & Node.DOCUMENT_POSITION_FOLLOWING),
	).toBe(true);
	await press(`${PAGE} .task-need`, "Approve once");
	await until(() => host.posted("/decision").length, "the decision");
	expect(host.posted("/decision")[0]?.body).toMatchObject({
		choice: "approve",
	});
});

test("a request to make it a standing task waits for the decision at the end of the conversation", async () => {
	await boot({
		tasks: [
			started("Drafts", 1, { standingPending: true, standingDecision: true }),
		],
		requests: [standingRequest("Drafts")],
	});
	await f.page.click(await f.shown(".task-row", "Your decision"));
	const need = await f.shown(`${PAGE} .task-need`, "The same check every week");
	expect(state()).toBe("Blue pencil · Your decision");
	expect(text(need)).toContain("Review and confirm");
	expect(text(need)).toContain("Keep as a regular task");
});

test("a turn that ended with an error reads the same everywhere, says why, and is tried again in place", async () => {
	const FAILED = "Stopped by an error";
	const board: TaskBoard = {
		tasks: [started("Backup", 1)],
		cards: [card("Backup", "blocked")],
		said: { "chat:Backup": [said("a", "user", "Copy it all")] },
	};
	const host = await boot(board, { width: 1440, path: "/app/" });
	const row = await f.shown(".task-row", "Backup");
	const waiting = row.closest("section");
	expect(text(waiting?.querySelector("h2"))).toStartWith("Needs you");
	expect(text(row)).toContain(FAILED);
	expect(text(await f.shown(".task-status", "Backup"))).toContain(FAILED);
	await f.page.click(row);
	const need = await f.shown(`${PAGE} .task-need`);
	expect(state()).toBe(`Blue pencil · ${FAILED}`);
	for (const place of [".task-index", LEAD, `${PAGE} .task-need`])
		expect(text(f.find(place))).not.toContain("Waiting for your answer");
	expect(text(need)).toContain("nothing was answered");
	const [failed] = board.cards ?? [];
	if (!failed) throw new Error("no card");
	board.cards = [
		{ ...failed, revision: 2, failure: "timeout" } as typeof failed,
	];
	await changed();
	await f.shown(`${PAGE} .task-need`, "time limit");
	await press(`${PAGE} .task-need`, "Try again");
	await until(() => host.posted("/send").length, "sent again");
	expect(host.posted("/send")[0]?.body).toMatchObject({ text: "Copy it all" });
});

test("the open conversation is named where a task has several, and the switch opens another", async () => {
	await boot({ tasks: [several("Outline", 3)] });
	await open("Outline");
	const chooser = await f.shown(`${PAGE} .page-switch`);
	expect(text(chooser)).toContain("Conversation 3");
	await f.page.click(chooser);
	await press("dialog[open]", "Conversation 2");
	await until(
		() => text(f.find(`${PAGE} .page-switch`)).includes("Conversation 2"),
		"the other one",
	);
	expect(decodeURIComponent(window.location.pathname)).toEndWith(
		"chat:Outline:2",
	);
	// The task keeps the one that was chosen.
	await f.go("tasks");
	await open("Outline");
	expect(text(f.find(`${PAGE} .page-switch`))).toContain("Conversation 2");
});

test("back names where it goes: the tasks, the conversation or the notebook", async () => {
	await boot(
		{ tasks: [started("Outline", 1)], cards: [card("Outline", "idle")] },
		{
			settings: {
				...settings,
				app: { ...settings.app, pocket: true } as never,
			},
		},
	);
	const back = async () => f.shown(`${LEAD} .page-back`);
	const named = async () => (await back()).getAttribute("aria-label");
	await open("Outline");
	expect(await named()).toBe("Back to Tasks");
	await f.page.click(await back());
	expect(window.location.pathname).toBe("/app/tasks");
	await f.go("");
	await f.page.click(await f.shown(".task-status a"));
	await f.shown(LEAD, "Outline");
	expect(await named()).toBe("Back to The guide");
	// Another tab of the task is no other place to have come from.
	await press(`${PAGE} .page-tabs`, "Task overview");
	expect(await named()).toBe("Back to The guide");
	await f.page.click(await back());
	expect(window.location.pathname).toBe("/app/");
	await f.go("pocket");
	await f.shown(".pocket-wall");
	await f.go("tasks", "task:Outline");
	await f.shown(LEAD, "Outline");
	expect(await named()).toBe("Back to Notebook");
	await f.page.click(await back());
	expect(window.location.pathname).toBe("/app/pocket");
});

test("a knight's own conversation has the same header, portrait and bubbles", async () => {
	const quill = talk("quill", "Quill", 1);
	const say = (id: number, kind: "owner" | "agent", words: string) => ({
		id,
		room: quill.room,
		kind,
		...(kind === "agent" && { agent: "quill" }),
		author: kind === "agent" ? "Quill" : "owner",
		text: words,
		at: quill.at,
		files: [],
	});
	await boot(
		{ tasks: [started("Outline", 1)], sources: [quill] },
		{
			answer: (path) =>
				path === `api/tasks/sources/${encodeURIComponent(quill.room)}`
					? {
							...quill,
							messages: [
								say(quill.segment, "owner", "Any ink left?"),
								say(quill.segment + 1, "agent", "Two **jars**"),
							],
							more: false,
							newer: false,
						}
					: undefined,
		},
	);
	const row = await f.shown(".task-row", "Quill");
	const face = row.querySelector(".av-host")?.innerHTML;
	await f.page.click(row);
	const lead = await f.shown(LEAD, "Quill");
	expect(lead.querySelector("small")?.textContent).toBe("Conversation");
	const head = lead.querySelector(".av-host");
	expect(head?.getAttribute("class")).toBe(
		row.querySelector(".av-host")?.getAttribute("class") ?? "",
	);
	expect(!!face).toBe(true);
	await f.shown(`${PAGE} .message .bubble`, "Two jars");
	expect(all(`${PAGE} .message`).map((one) => one.dataset.mine)).toEqual([
		"true",
		undefined,
	]);
	expect(
		((await f.shown(`${PAGE} .composer textarea`)) as HTMLTextAreaElement)
			.placeholder,
	).toBe("Go on…");
});

const SHEET = "dialog[open] .new-task";
const newTask = async (board: TaskBoard = {}, options: Boot = {}) => {
	const host = await boot(
		{ tasks: [started("Outline", 1)], ...board },
		options,
	);
	await f.page.click(await f.shown(".task-blank"));
	await f.shown(SHEET);
	return host;
};

for (const width of [390, 1440])
	test(`at ${width} a new task is a short sheet, and keeping it for later starts nobody`, async () => {
		const host = await newTask({}, { width });
		const who = all(`${SHEET} [role="radio"]`);
		expect(who.map(text)).toEqual(["Nobody yet", "Blue pencil", "Quill"]);
		expect(who[0]?.getAttribute("aria-checked")).toBe("true");
		await f.type(`${SHEET} input`, "Sort the maps");
		await press(SHEET, "Keep for later");
		await f.shown(".task-row", "Sort the maps");
		expect(host.writes.map(({ path }) => path)).toEqual(["api/tasks"]);
		expect(host.writes[0]?.body).toMatchObject({
			title: "Sort the maps",
			assignee: null,
		});
	});

test("Start gives a new task to its knight, and asks for one first", async () => {
	const host = await newTask();
	await f.type(`${SHEET} input`, "Sort the maps");
	await press(SHEET, "Start");
	await f.shown(`${SHEET} [role="alert"]`, "Choose a knight");
	expect(host.writes).toEqual([]);
	await press(SHEET, "Blue pencil");
	await press(SHEET, "Start");
	await until(() => host.posted("/start").length, "started");
	expect(host.posted("api/tasks")[0]?.body).toMatchObject({
		title: "Sort the maps",
		assignee: "scribe",
	});
});

test("what was typed in the sheet is still there after it closed by accident", async () => {
	await newTask();
	await f.type(`${SHEET} input`, "Sort the maps");
	await press(SHEET, "Blue pencil");
	await f.page.click(await f.shown('dialog[open] [aria-label="Close"]'));
	await until(() => !f.find(SHEET), "closed");
	await f.page.click(await f.shown(".task-blank"));
	expect(((await f.shown(`${SHEET} input`)) as HTMLInputElement).value).toBe(
		"Sort the maps",
	);
	expect(text(f.find(`${SHEET} [aria-checked="true"]`))).toBe("Blue pencil");
});

test("without a title Start opens an empty conversation, and a handoff document can be written first", async () => {
	const host = await newTask();
	await press(SHEET, "Blue pencil");
	await press(SHEET, "Start");
	const box = (await f.shown(
		`${PAGE} .composer textarea`,
	)) as HTMLTextAreaElement;
	expect(text(await f.shown(LEAD))).toContain("Blue pencil");
	expect(host.writes).toEqual([]);
	expect(box.placeholder).toBe("Send the first message…");
	await f.reset();
	await newTask();
	await press(SHEET, "Write a handoff first");
	await f.shown(`${PAGE} .handoff-editor textarea`);
});

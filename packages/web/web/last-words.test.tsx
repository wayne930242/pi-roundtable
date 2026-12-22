// The last words on a step that did not happen: each is told where the person looks for it, once it is
// done after all it is told no more, and what was typed for it or for the next one is still there.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskSummaryView } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { onBoard } from "./on-board-fixture.ts";
import { type SteadyFixture, steadyFixture } from "./steady-fixture.tsx";
import { aTask, started } from "./task-column-fixture.ts";
import { said, type TaskBoard } from "./task-page-fixture.ts";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
});
afterEach(async () => {
	await f.reset();
	window.getSelection()?.removeAllRanges();
	localStorage.clear();
});
afterAll(() => f.close());

const PAGE = '.steady-pane[data-pane="board"]';
const LEAD = `${PAGE} .page-lead`;
const SHEET = "dialog[open] .new-task";
const ALERT = `${SHEET} [role="alert"]`;
const BRANCH = "dialog[open] .branch-editor";
const FIELD = `${BRANCH} textarea`;
const HANDOFF = `${PAGE} .handoff-editor`;
const DOCUMENT = `${HANDOFF} textarea[name=document]`;
const WARNING = `${PAGE} .task-warning`;
const LOOK = "Check the task before trying again.";
const LIST = "Check the task list";
const GONE = "The selected passage is gone";
const { text, settle, until, press, words, back, ...page } = onBoard(() => f);
const { changed, lost, menu, row, open, boot, close } = page;

/** One answer that waits until the test lets it go. */
function gate() {
	const { promise, resolve } = Promise.withResolvers<void>();
	return { promise, open: () => f.page.act(() => resolve()) };
}
const two = () => [started("Outline", 1), started("Letters", 2)];
/** What the page says over itself, and how often it says `what`. */
const warned = () => text(f.find(WARNING));
const times = (all: string, what: string) => all.split(what).length - 1;

// ── F004: a quoted message that is deleted ──

/** Opens a branch that takes along the first word of the knight's message. */
async function branch() {
	const line = await f.shown(`${PAGE} [data-branch-message]`, "Did");
	const found = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
	let node = found.nextNode();
	while (node && !node.textContent?.includes("Did")) node = found.nextNode();
	if (!node) throw new Error("nothing to quote");
	window.getSelection()?.setBaseAndExtent(node, 0, node, 3);
	await menu("Create branch task");
	expect(await words(FIELD)).toBe("Did");
	window.getSelection()?.removeAllRanges();
}
const quoting = async () => {
	const board: TaskBoard = { tasks: two() };
	const host = await boot(board);
	await row("Outline");
	await branch();
	/** The host has the quoted message no more. */
	const remove = async () => {
		board.said = { "chat:Outline": [said("new", "assistant", "Done anew")] };
		await changed();
	};
	return { host, remove };
};
const mode = (label: string) => press(`${BRANCH} .branch-mode button`, label);

test("a deleted message takes its quote from a branch and leaves what was typed, which is saved without it", async () => {
	const { host, remove } = await quoting();
	await f.type(`${BRANCH} input`, "Maps");
	await f.type(FIELD, "Fold the maps by county");
	await remove();
	await f.shown(`${BRANCH} [role="status"]`, GONE);
	expect(await words(FIELD)).toBe("Fold the maps by county");
	expect(await words(`${BRANCH} input`)).toBe("Maps");
	await press(`${BRANCH} button`, "Save branch draft");
	await until(() => host.posted("api/tasks").length, "sent");
	expect(host.posted("api/tasks")[0]?.body).toMatchObject({
		title: "Maps",
		description: "Fold the maps by county",
		work: { source: { kind: "task", conversationId: "chat:Outline" } },
	});
	expect(host.posted("api/tasks")[0]?.body.work).not.toHaveProperty(
		"selection",
	);
});

test("a branch started blank stays when the passage it did not use is gone", async () => {
	const { remove } = await quoting();
	await mode("Start blank");
	await f.type(FIELD, "Sort the letters");
	await remove();
	await f.shown(`${BRANCH} [role="status"]`, GONE);
	expect(await words(FIELD)).toBe("Sort the letters");
});

test("what was typed both blank and over the passage is there after the passage is gone", async () => {
	const { remove } = await quoting();
	await f.type(FIELD, "Fold the maps");
	await mode("Start blank");
	await f.type(FIELD, "Sort the letters");
	await remove();
	await f.shown(`${BRANCH} [role="status"]`, GONE);
	expect(await words(FIELD)).toBe("Sort the letters");
	await mode("Use selected text");
	expect(await words(FIELD)).toBe("Fold the maps");
	await mode("Start blank");
	expect(await words(FIELD)).toBe("Sort the letters");
});

test("a passage nothing was typed over goes with its message, and the title stays", async () => {
	const { remove } = await quoting();
	await f.type(`${BRANCH} input`, "Maps");
	await remove();
	await f.shown(`${BRANCH} [role="status"]`, GONE);
	expect(await words(FIELD)).toBe("");
	expect(await words(`${BRANCH} input`)).toBe("Maps");
});

test("a message deleted while the person is elsewhere takes no word of the branch either", async () => {
	const { remove } = await quoting();
	await f.type(FIELD, "Fold the maps by county");
	await back();
	await remove();
	await row("Outline");
	await f.shown(`${PAGE} .bubble`, "Done anew");
	await settle(300);
	if (!f.find(BRANCH)) await menu("Create branch task");
	expect(await words(FIELD)).toBe("Fold the maps by county");
	await f.shown(`${BRANCH} [role="status"]`, GONE);
});

for (const [name, refused] of [
	["refused", true],
	["saved", false],
] as const)
	test(`a message deleted while its branch is on its way leaves the words of one that is ${name}`, async () => {
		const { board, answer } = making(refused ? "refused" : "made");
		const host = await boot(board);
		await row("Outline");
		await branch();
		await f.type(FIELD, "Fold the maps by county");
		await press(`${BRANCH} button`, "Save branch draft");
		await until(() => host.posted("api/tasks").length, "sent");
		board.said = { "chat:Outline": [said("new", "assistant", "Done anew")] };
		await changed();
		await f.shown(`${PAGE} .bubble`, "Done anew");
		await answer();
		if (!refused) {
			await until(() => !f.find(BRANCH), "saved");
			await f.go("tasks", "chat:Outline");
			await f.shown(`${PAGE} .bubble`, "Done anew");
			await menu("Create branch task");
			expect(await words(FIELD)).toBe("");
			return;
		}
		await f.shown(`${BRANCH} [role="status"]`, GONE);
		expect(await words(FIELD)).toBe("Fold the maps by county");
		await press(`${BRANCH} button`, "Save branch draft");
		await until(() => host.posted("api/tasks").length === 2, "sent again");
		const sent = host.posted("api/tasks").map(({ body }) => body);
		expect(sent[0]?.work).toHaveProperty("selection");
		expect(sent[1]?.work).not.toHaveProperty("selection");
		expect(sent[1]?.requestId).toBe(sent[0]?.requestId);
	});

// ── F001c: Start on a handoff, and then leaving ──

for (const [name, review] of [
	["says that it is saved", undefined],
	["asks for a review", "a".repeat(64)],
] as const)
	test(`Start on a standing handoff that was left says to look when the answer ${name}`, async () => {
		const answer = gate();
		const task = aTask("Weekly", 1, {
			standing: true,
			description: "Read the maps",
			work: {},
		});
		const board: TaskBoard = { tasks: [task] };
		board.write = (path, body) => {
			if (path !== "api/tasks/Weekly") return undefined;
			return answer.promise.then(() => {
				const { description } = body.change as { description: string };
				const next: TaskSummaryView = {
					...task,
					description,
					version: 2,
					...(review && { standingReview: review }),
				};
				board.tasks = [next];
				return { ...next, history: [] };
			});
		};
		const host = await boot(board);
		await row("Weekly");
		await f.type(DOCUMENT, "Read the letters");
		await press(`${HANDOFF} button`, "Start");
		await until(() => host.writes.length, "sent");
		await back();
		await answer.open();
		await settle();
		await row("Weekly");
		expect(await words(DOCUMENT)).toBe("Read the letters");
		await f.shown(WARNING, LOOK);
		// Nobody was started.
		expect(host.writes).toHaveLength(1);
	});

// ── F001a, F002, F003: a new task whose answer comes after the person left ──

/** A host whose first new task waits for the test, and is refused or made then; later ones are made at once. */
function making(first: "refused" | "made") {
	const answer = gate();
	const board: TaskBoard = { tasks: two() };
	let left = 1;
	const make = (body: Record<string, unknown>) => {
		const { requestId, ...fields } = body;
		const made = aTask(String(requestId), 0, fields);
		board.tasks = [made, ...(board.tasks ?? [])];
		return { ...made, history: [] };
	};
	board.write = (path, body) => {
		if (path !== "api/tasks") return undefined;
		return left-- > 0
			? answer.promise.then(() => (first === "made" ? make(body) : lost(500)))
			: make(body);
	};
	return { board, answer: answer.open };
}
const blank = () => press(".task-blank");
const keep = () => press(`${SHEET} button`, "Keep for later");
/** Opens the task, goes to the list from it, and there keeps a new one and goes back to the task. */
async function keepAndLeave(first: "refused" | "made", width = 390) {
	const { board, answer } = making(first);
	const host = await boot(board, { width, path: "/app/tasks/chat%3AOutline" });
	await f.shown(`${PAGE} .bubble`, "Did");
	await f.go("tasks");
	await blank();
	await f.type(`${SHEET} input`, "Sort the maps");
	await keep();
	await until(() => host.posted("api/tasks").length, "sent");
	await back();
	await f.shown(LEAD, "Outline");
	return { host, answer };
}

for (const width of [390, 1440])
	test(`at ${width} a new task that failed after the person left says why with its words`, async () => {
		const { host, answer } = await keepAndLeave("refused", width);
		await answer();
		await settle();
		// It is not the task's that is open.
		expect(!!f.find(WARNING)).toBe(false);
		await f.go("tasks");
		await settle();
		await blank();
		expect(await words(`${SHEET} input`)).toBe("Sort the maps");
		await f.shown(ALERT, LIST);
		// Closed and opened again they are still not known to be saved.
		await close();
		await blank();
		await f.shown(ALERT, LIST);
		await keep();
		await until(() => !f.find(SHEET), "kept");
		const ids = host.posted("api/tasks").map(({ body }) => body.requestId);
		expect(ids).toEqual([ids[0], ids[0]]);
		await blank();
		expect(await words(`${SHEET} input`)).toBe("");
		expect(!!f.find(ALERT)).toBe(false);
	});

test("a new task cut off by a reconnect says why with its words", async () => {
	const { answer } = await keepAndLeave("made");
	await f.ready();
	await answer();
	await settle();
	await f.go("tasks");
	await blank();
	expect(await words(`${SHEET} input`)).toBe("Sort the maps");
	await f.shown(ALERT, LIST);
});

test("words typed over a new task that then fails leave that task's name with the reason", async () => {
	const { host, answer } = await keepAndLeave("refused");
	await f.go("tasks");
	await blank();
	await f.type(`${SHEET} input`, "Fold the letters");
	await answer();
	await f.shown(ALERT, "“Sort the maps” may not have been saved");
	await f.type(`${SHEET} input`, "Fold the letters by county");
	await f.shown(ALERT, "“Sort the maps” may not have been saved");
	await keep();
	await until(() => !f.find(SHEET), "kept");
	const sent = host.posted("api/tasks").map(({ body }) => body);
	expect(sent.map(({ title }) => title)).toEqual([
		"Sort the maps",
		"Fold the letters by county",
	]);
	expect(sent[1]?.requestId).not.toBe(sent[0]?.requestId);
	await blank();
	expect(!!f.find(ALERT)).toBe(false);
});

for (const width of [390, 1440])
	test(`at ${width} a handoff that failed after the person left says so when it is opened again, not in the list`, async () => {
		const { board, answer } = making("refused");
		const host = await boot(board, {
			width,
			path: "/app/tasks/chat%3AOutline",
		});
		await f.shown(`${PAGE} .bubble`, "Did");
		await f.go("tasks");
		await blank();
		await press(`${SHEET} button`, "Write a handoff first");
		await f.type(DOCUMENT, "Read the maps");
		await press(`${HANDOFF} button`, "Save draft");
		await until(() => host.posted("api/tasks").length, "sent");
		await back();
		await f.shown(LEAD, "Outline");
		await answer();
		await settle();
		expect(!!f.find(WARNING)).toBe(false);
		await f.go("tasks");
		await settle();
		// Another new task is not the one that failed.
		await blank();
		await press(`${SHEET} button`, "Write a handoff first");
		await f.shown(DOCUMENT);
		expect(!!f.find(WARNING)).toBe(false);
		await f.go("tasks", "chat:Letters");
		await f.go("tasks");
		await blank();
		await press(".work-recovery", "Read the maps");
		expect(await words(DOCUMENT)).toBe("Read the maps");
		await f.shown(WARNING, LOOK);
	});

test("the next task needs one press after the answer to the last one", async () => {
	const { host, answer } = await keepAndLeave("made");
	await f.go("tasks");
	await blank();
	expect(await words(`${SHEET} input`)).toBe("Sort the maps");
	await answer();
	await f.shown(".task-row", "Sort the maps");
	await f.type(`${SHEET} input`, "Fold");
	await f.type(`${SHEET} input`, "Fold the letters");
	await keep();
	await until(() => !f.find(SHEET), "kept");
	const sent = host.posted("api/tasks").map(({ body }) => body);
	expect(sent.map(({ title }) => title)).toEqual([
		"Sort the maps",
		"Fold the letters",
	]);
	expect(sent[1]?.requestId).not.toBe(sent[0]?.requestId);
});

test("the same words sent once more after the answer make no second task", async () => {
	const { host, answer } = await keepAndLeave("made");
	await f.go("tasks");
	await blank();
	await answer();
	await f.shown(".task-row", "Sort the maps");
	await keep();
	await until(() => host.posted("api/tasks").length === 2, "sent again");
	const ids = host.posted("api/tasks").map(({ body }) => body.requestId);
	expect(ids[1]).toBe(ids[0]);
});

test("a new task that is made after all leaves no warning on the page it was first sent from", async () => {
	const { board, answer } = making("refused");
	const host = await boot(board, { width: 1440 });
	await open("chat:Outline");
	await open("chat:Letters");
	await blank();
	await f.type(`${SHEET} input`, "Sort the maps");
	await keep();
	await until(() => host.posted("api/tasks").length, "sent");
	await back();
	await f.shown(LEAD, "Outline");
	await answer();
	await settle();
	await blank();
	await keep();
	await until(() => !f.find(SHEET), "kept");
	await open("chat:Letters");
	await settle();
	expect(!!f.find(WARNING)).toBe(false);
});

// ── F001d: two failures on one page ──

const BOX = `${PAGE} .composer textarea`;
const NOTE = "Check the conversation before trying again.";
const CHANGED = "This task changed.";
const OUTLINE = "api/tasks/Outline";

for (const last of ["the message", "the step"])
	test(`a message and a step that both failed are both told when ${last} failed last`, async () => {
		const [sent, done] = [gate(), gate()];
		const board: TaskBoard = { tasks: two() };
		board.write = (path) =>
			path.endsWith("/send")
				? sent.promise.then(() => lost(500))
				: done.promise.then(() => lost(500));
		const host = await boot(board);
		await open("chat:Outline");
		await f.type(BOX, "Go on");
		await press(`${PAGE} .composer-send`);
		await menu("Complete");
		await until(() => host.writes.length === 2, "sent");
		await open("chat:Letters");
		for (const one of last === "the message" ? [done, sent] : [sent, done]) {
			await one.open();
			await settle();
		}
		expect(!!f.find(WARNING)).toBe(false);
		await open("chat:Outline");
		await f.shown(`${PAGE} .composer [role="alert"]`, NOTE);
		expect(await words(BOX)).toBe("Go on");
		await f.shown(WARNING, LOOK);
		// Seen, both are over once the person goes elsewhere.
		await open("chat:Letters");
		await open("chat:Outline");
		await settle();
		expect(!!f.find(WARNING)).toBe(false);
	});

for (const [name, status, lines] of [
	["of two kinds are one line each", 409, [LOOK, CHANGED]],
	["of one kind are one line", 500, [LOOK]],
] as const)
	test(`two steps that failed on one page ${name}`, async () => {
		const answer = gate();
		const board: TaskBoard = { tasks: two() };
		board.write = (path) =>
			answer.promise.then(() => lost(path === OUTLINE ? status : 500));
		const host = await boot(board);
		await open("chat:Outline");
		await press(`${LEAD} button`, "Complete");
		await menu("New conversation");
		await until(() => host.writes.length === 2, "sent");
		await open("chat:Letters");
		await answer.open();
		await settle();
		await open("chat:Outline");
		for (const line of lines) await f.shown(WARNING, line);
		expect(times(warned(), "trying again")).toBe(lines.length);
		expect(f.page.container.querySelectorAll(WARNING)).toHaveLength(1);
	});

// ── F001b: a write that a reconnect cut off ──

const reconnecting = () =>
	f.page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
const STEP = { id: "a", label: "A", required: true, open: { page: "a" } };
const gated = (steps: (typeof STEP)[]) =>
	f.page.act(() => store.dispatch({ type: "gate", steps }));

/** Presses Complete, whose answer the test holds, and leaves unless it `stays`. */
async function completing(stays = false) {
	const answer = gate();
	const board: TaskBoard = { tasks: two() };
	board.write = (path) =>
		path === OUTLINE ? answer.promise.then(() => lost(500)) : undefined;
	const host = await boot(board);
	await open("chat:Outline");
	await press(`${LEAD} button`, "Complete");
	await until(() => host.writes.length, "sent");
	if (!stays) await open("chat:Letters");
	return { board, answer: answer.open };
}

for (const stays of [false, true])
	for (const when of ["during", "after"])
		test(`a step cut off by a reconnect says to look when its answer is lost ${when} it and the person ${stays ? "stays" : "left"}`, async () => {
			const { answer } = await completing(stays);
			await reconnecting();
			if (when === "during") await answer();
			await settle();
			await f.ready();
			if (when === "after") await answer();
			await settle();
			if (!stays) {
				expect(!!f.find(WARNING)).toBe(false);
				await open("chat:Outline");
			}
			await f.shown(WARNING, LOOK);
			await open("chat:Letters");
			await open("chat:Outline");
			await settle();
			expect(!!f.find(WARNING)).toBe(false);
		});

for (const [name, between] of [
	[
		"another login",
		async () => {
			await f.ready("another");
			await settle();
		},
	],
	[
		"a gate",
		async () => {
			await gated([STEP]);
			await settle();
			await gated([]);
		},
	],
] as const)
	for (const when of ["before", "after"])
		test(`a step cut off by ${name} says nothing, with its answer lost ${when} it`, async () => {
			const { answer } = await completing();
			await reconnecting();
			if (when === "before") await answer();
			await between();
			if (when === "after") await answer();
			await f.ready();
			await settle();
			await f.go("tasks");
			await open("chat:Outline");
			await settle();
			expect(!!f.find(WARNING)).toBe(false);
		});

test("a step cut off by a reconnect says nothing of a task that was revoked meanwhile", async () => {
	const { board, answer } = await completing(true);
	const { tasks = [] } = board;
	await reconnecting();
	await answer();
	board.tasks = tasks.filter(({ id }) => id !== "Outline");
	await f.ready();
	await f.shown(LEAD, "Task unavailable.");
	await settle();
	expect(warned()).not.toContain(LOOK);
	board.tasks = tasks;
	await f.go("tasks", "chat:Letters");
	await changed();
	await open("chat:Outline");
	await settle();
	expect(!!f.find(WARNING)).toBe(false);
});

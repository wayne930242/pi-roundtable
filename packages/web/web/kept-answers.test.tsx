// An answer that comes after the person left ends the words it was sent with, and nothing else.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskSummaryView } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { onBoard } from "./on-board-fixture.ts";
import { type SteadyFixture, steadyFixture } from "./steady-fixture.tsx";
import { aTask, started } from "./task-column-fixture.ts";
import { said, several, type TaskBoard } from "./task-page-fixture.ts";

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
const SHEET = "dialog[open] .new-task";
const FIELD = "dialog[open] .branch-editor textarea";
const HANDOFF = `${PAGE} .handoff-editor`;
const WARNING = `${PAGE} .task-warning`;
const { text, settle, until, press, words, back, changed, ...page } = onBoard(
	() => f,
);
const { menu, row, open, boot } = page;

/** A board whose first write waits until the test lets it go. */
function held(tasks: TaskSummaryView[], first: TaskBoard["write"]) {
	const gate = Promise.withResolvers<void>();
	let left = 1;
	const board: TaskBoard = { tasks };
	board.write = (path, body) =>
		left-- > 0 ? gate.promise.then(() => first?.(path, body)) : undefined;
	return { board, answer: () => f.page.act(() => gate.resolve()) };
}

/** A handoff on its own page, whose changes the host keeps. */
function handoff() {
	const gate = Promise.withResolvers<void>();
	const board: TaskBoard = {
		tasks: [aTask("Outline", 1, { description: "Read the maps", work: {} })],
	};
	board.write = (path, body) => {
		if (path !== "api/tasks/Outline") return undefined;
		return gate.promise.then(() => {
			const [old] = board.tasks ?? [];
			const change = body.change as { kind: string; agent?: string };
			const { kind, agent, ...fields } = change;
			const version = (old?.version ?? 0) + 1;
			const next = {
				...(old as TaskSummaryView),
				...fields,
				version,
				...(kind === "assign" && {
					assignee: agent ?? null,
					assignmentVersion: version,
				}),
			};
			board.tasks = [next];
			return { ...next, history: [] };
		});
	};
	return { board, answer: () => f.page.act(() => gate.resolve()) };
}
const document = `${HANDOFF} textarea[name=document]`;

test("a handoff left between the steps of its save is saved to the end", async () => {
	const { board, answer } = handoff();
	const host = await boot(board);
	await row("Outline");
	await f.type(document, "Read the letters");
	const select = (await f.shown(`${HANDOFF} select`)) as HTMLSelectElement;
	await f.page.act(() => {
		select.value = "quill";
		select.dispatchEvent(new Event("change", { bubbles: true }));
	});
	await press(`${HANDOFF} button`, "Save draft");
	await until(() => host.writes.length, "sent");
	await back();
	await answer();
	await until(() => host.writes.length === 2, "assigned");
	await settle();
	expect(window.location.pathname).toBe("/app/tasks");
	expect(board.tasks?.[0]).toMatchObject({
		description: "Read the letters",
		assignee: "quill",
	});
	await row("Outline");
	expect(await words(document)).toBe("Read the letters");
	expect(text(f.find(`${HANDOFF} .handoff-buttons small`))).toBe("Saved");
	expect(!!f.find(WARNING)).toBe(false);
});

test("Start on a changed handoff that was left is saved, starts nobody, and its page says to look", async () => {
	const { board, answer } = handoff();
	const host = await boot(board);
	await row("Outline");
	await f.type(document, "Read the letters");
	await press(`${HANDOFF} button`, "Start");
	await until(() => host.writes.length, "sent");
	await back();
	await answer();
	await settle();
	await row("Outline");
	expect(await words(document)).toBe("Read the letters");
	expect(text(f.find(`${HANDOFF} .handoff-buttons small`))).toBe("Saved");
	await f.shown(WARNING, "Check the task before trying again.");
	expect(host.writes).toHaveLength(1);
});

test("a task that an earlier request had made leaves the words typed for the next one", async () => {
	const { board, answer } = held([started("Outline", 1)], () => ({
		...aTask("made", 0, { title: "Something else", assignee: null }),
		history: [],
	}));
	const host = await boot(board, { path: "/app/tasks/chat%3AOutline" });
	await f.shown(`${PAGE} .bubble`, "Did");
	await f.go("tasks");
	await press(".task-blank");
	await f.type(`${SHEET} input`, "Sort the maps");
	await press(`${SHEET} button`, "Keep for later");
	await until(() => host.writes.length, "sent");
	await back();
	await f.go("tasks");
	await press(".task-blank");
	await f.type(`${SHEET} input`, "Fold the letters");
	await answer();
	await settle();
	await page.close();
	await press(".task-blank");
	expect(await words(`${SHEET} input`)).toBe("Fold the letters");
});

test("a branch that is saved closes no form of another conversation", async () => {
	const { board, answer } = held([several("Outline", 2)], (_, body) => ({
		...aTask("made", 0, { ...body, title: "", work: {} }),
		history: [],
	}));
	const host = await boot(board);
	await open("chat:Outline");
	await menu("Create branch task");
	await f.type(FIELD, "Fold the maps");
	await press("dialog[open] button", "Save branch draft");
	await until(() => host.writes.length, "sent");
	await open("chat:Outline:2");
	await menu("Create branch task");
	await f.shown(FIELD);
	await answer();
	await settle();
	await f.type(FIELD, "Fold the letters");
	expect(await words(FIELD)).toBe("Fold the letters");
	await open("chat:Outline");
	await settle(300);
	expect(!!f.find("dialog[open]")).toBe(false);
	expect(!!f.find(WARNING)).toBe(false);
});

test("a branch stays while the quoted message is there in other words", async () => {
	const board: TaskBoard = { tasks: [started("Outline", 1)] };
	await boot(board);
	await open("chat:Outline");
	const node = (
		await f.shown(`${PAGE} [data-branch-message]`, "Did")
	).querySelector("p")?.firstChild;
	if (!node) throw new Error("nothing to quote");
	window.getSelection()?.selectAllChildren(node.parentElement ?? node);
	window.getSelection()?.setBaseAndExtent(node, 0, node, 3);
	await menu("Create branch task");
	expect(await words(FIELD)).toBe("Did");
	await f.type(FIELD, "Fold the maps");
	board.said = {
		"chat:Outline": [said("chat:Outline:2", "assistant", "Done anew")],
	};
	await changed();
	await f.shown(`${PAGE} .bubble`, "Done anew");
	expect(await words(FIELD)).toBe("Fold the maps");
});

test("what went wrong is not over while the page says that it reconnects", async () => {
	const { board, answer } = held(
		[started("Outline", 1), started("Letters", 2)],
		() => Response.json({}, { status: 500 }),
	);
	const host = await boot(board);
	await open("chat:Outline");
	await press(`${PAGE} .page-lead button`, "Complete");
	await until(() => host.writes.length, "sent");
	await open("chat:Letters");
	await answer();
	await settle();
	await f.page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
	await f.go("tasks", "chat:Outline");
	await f.shown(`${PAGE} [role=status]`, "Reconnecting");
	await f.go("tasks");
	await f.ready();
	await open("chat:Outline");
	await f.shown(WARNING, "Check the task before trying again.");
});

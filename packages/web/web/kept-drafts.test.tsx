// What was typed outlasts whatever is not the person's own act: a conversation that is not read yet, a
// reconnect, the way back to the list, an answer to other words. And what went wrong after the person
// left is said once, by whichever address they come back.
import {
	afterAll,
	afterEach,
	beforeAll,
	expect,
	type Mock,
	spyOn,
	test,
} from "bun:test";
import type { TaskSummaryView } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { connectorsApi } from "./lib/connectors-api.ts";
import { segmentKey } from "./lib/work-segment.ts";
import { onBoard } from "./on-board-fixture.ts";
import { uuid } from "./pocket-fixture.ts";
import { type SteadyFixture, steadyFixture } from "./steady-fixture.tsx";
import { aTask, card, started, talk } from "./task-column-fixture.ts";
import {
	said,
	settings,
	several,
	standingTask,
	type TaskBoard,
} from "./task-page-fixture.ts";

let f: SteadyFixture;
const spies: Mock<never>[] = [];
beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./pages/connectors.tsx"),
	]);
});
afterEach(async () => {
	await f.reset();
	for (const spy of spies.splice(0)) spy.mockRestore();
	window.getSelection()?.removeAllRanges();
	localStorage.clear();
});
afterAll(() => f.close());

const PAGE = '.steady-pane[data-pane="board"]';
const LEAD = `${PAGE} .page-lead`;
const SHEET = "dialog[open] .new-task";
const BRANCH = "dialog[open] .branch-editor";
const HANDOFF = `${PAGE} .handoff-editor`;
const WARNING = `${PAGE} .task-warning`;
const LOOK = "Check the task before trying again.";
const {
	text,
	settle,
	until,
	press,
	words,
	back,
	close,
	changed,
	lost,
	menu,
	row,
	open,
	boot,
} = onBoard(() => f);

// ── F001: a draft that quotes a passage ──

/** Selects the first words of the knight's message, as a person does before opening the menu. */
async function quote() {
	const line = await f.shown(`${PAGE} [data-branch-message]`, "Did");
	const words = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
	let node = words.nextNode();
	while (node && !node.textContent?.includes("Did")) node = words.nextNode();
	if (!node) throw new Error("nothing to quote");
	const range = document.createRange();
	range.setStart(node, 0);
	range.setEnd(node, 3);
	window.getSelection()?.removeAllRanges();
	window.getSelection()?.addRange(range);
}
const FIELD = `${BRANCH} textarea`;
const branch = async (what: string) => {
	await quote();
	await menu("Create branch task");
	expect(await words(FIELD)).toBe("Did");
	window.getSelection()?.removeAllRanges();
	await f.type(FIELD, what);
};
/** The words of the branch once its page is there again, whether or not the form came back by itself. */
const branched = async () => {
	await f.shown(`${PAGE} .bubble`, "Did");
	await settle(300);
	if (!f.find(BRANCH)) await menu("Create branch task");
	return words(FIELD);
};

test("a branch that quotes a knight's own conversation keeps its words over another page", async () => {
	const quill = talk("quill", "Quill", 1);
	await boot(
		{ tasks: [started("Outline", 1)], sources: [quill] },
		{
			answer: (path) =>
				path === `api/tasks/sources/${encodeURIComponent(quill.room)}`
					? {
							...quill,
							messages: [
								{
									id: quill.segment,
									room: quill.room,
									kind: "agent",
									agent: "quill",
									author: "Quill",
									text: "Did the ink",
									at: quill.at,
									files: [],
								},
							],
							more: false,
							newer: false,
						}
					: undefined,
		},
	);
	const { room, generation, segment } = quill;
	const key = segmentKey({ kind: "room", room, generation, segment });
	await open(key);
	await branch("Mix the ink by county");
	await back();
	await open("chat:Outline");
	await back();
	await f.go("tasks", key);
	expect(await branched()).toBe("Mix the ink by county");
});

for (const away of [false, true])
	test(`a reconnect ${away ? "after the person left" : "with the form open"} keeps a branch that quotes a passage`, async () => {
		await boot({ tasks: [started("Outline", 1)] });
		await row("Outline");
		await f.shown(`${PAGE} .bubble`, "Did");
		await branch("Fold the maps by county");
		if (away) await back();
		await f.ready();
		await settle(100);
		if (away) await row("Outline");
		expect(await branched()).toBe("Fold the maps by county");
	});

test("a passage picked in one conversation does not delete the branch written in another", async () => {
	await boot({ tasks: [several("Outline", 2)] });
	await open("chat:Outline:2");
	await menu("Create branch task");
	await f.type(FIELD, "Fold the maps");
	await open("chat:Outline");
	await quote();
	await menu("Create branch task");
	expect(await words(FIELD)).toBe("Did");
	await back();
	await until(
		() => text(f.find(`${PAGE} .page-switch`)).includes("Conversation 2"),
		"the other one",
	);
	expect(await branched()).toBe("Fold the maps");
});

test("a branch keeps its words, and only its quote goes, once its conversation was read and has the quoted message no more", async () => {
	const board: TaskBoard = { tasks: [started("Outline", 1)] };
	await boot(board);
	await row("Outline");
	await f.shown(`${PAGE} .bubble`, "Did");
	await branch("Fold the maps by county");
	board.said = { "chat:Outline": [said("new", "assistant", "Did it anew")] };
	await changed();
	await f.shown(`${PAGE} .bubble`, "anew");
	await f.shown(`${BRANCH} [role="status"]`, "The selected passage is gone");
	expect(await branched()).toBe("Fold the maps by county");
});

// ── F002: what went wrong after the person left ──

/** Holds the answer of one write until the test lets it go, and then refuses it. */
function refusing(held: string, over: Partial<TaskBoard> = {}) {
	const gate = Promise.withResolvers<void>();
	const board: TaskBoard = {
		tasks: [started("Outline", 1), started("Letters", 2), started("Maps", 3)],
		write: (path) =>
			path === held ? gate.promise.then(() => lost(500)) : undefined,
		...over,
	};
	return { board, fail: () => f.page.act(() => gate.resolve()) };
}
const elsewhere = {
	"a message in another task": async () => {
		await f.type(`${PAGE} .composer textarea`, "Go on");
		await press(`${PAGE} .composer-send`);
	},
	"a new task": async () => {
		await f.go("tasks");
		await press(".task-blank");
		await f.type(`${SHEET} input`, "Sort the maps");
		await press(`${SHEET} button`, "Keep for later");
		await until(() => !f.find(SHEET), "kept");
	},
};
for (const width of [390, 1440])
	for (const [name, write] of Object.entries(elsewhere))
		test(`at ${width} ${name} leaves what went wrong with a task to be said on its page`, async () => {
			const { board, fail } = refusing("api/tasks/Outline");
			const host = await boot(board, { width });
			await open("chat:Outline");
			await press(`${LEAD} button`, "Complete");
			await until(() => host.writes.length, "sent");
			await open("chat:Letters");
			await fail();
			await settle();
			expect(!!f.find(WARNING)).toBe(false);
			await write();
			await until(() => host.writes.length > 1, "written");
			await settle();
			await open("chat:Outline");
			await f.shown(WARNING, LOOK);
			// Seen, it is over once the person goes elsewhere.
			await open("chat:Letters");
			expect(!!f.find(WARNING)).toBe(false);
			await open("chat:Outline");
			await settle();
			expect(!!f.find(WARNING)).toBe(false);
		});

test("two tasks that went wrong while the person was elsewhere each say so", async () => {
	const { board, fail } = refusing("api/tasks/Outline");
	const first = board.write;
	board.write = (path, body) =>
		path === "api/tasks/Letters"
			? first?.("api/tasks/Outline", body)
			: first?.(path, body);
	const host = await boot(board, { width: 1440 });
	for (const title of ["Outline", "Letters"]) {
		await open(`chat:${title}`);
		await press(`${LEAD} button`, "Complete");
	}
	await open("chat:Maps");
	await until(() => host.writes.length === 2, "sent");
	await fail();
	await settle();
	for (const title of ["Outline", "Letters"]) {
		await open(`chat:${title}`);
		await f.shown(WARNING, LOOK);
	}
	expect(f.page.container.querySelectorAll(WARNING)).toHaveLength(1);
});

/** Starts a new task and goes back to the conversation before `fails` answers. */
async function startAndLeave(fails: "/sessions" | "/start") {
	const gate = Promise.withResolvers<void>();
	const board: TaskBoard = { tasks: [started("Outline", 1)] };
	board.write = (path) => {
		if (!path.endsWith(fails)) return undefined;
		// The conversation is made, and only the answer is lost.
		if (fails === "/sessions")
			board.tasks = board.tasks?.map((one) =>
				path.includes(one.id)
					? { ...started(one.id, 0), title: one.title, version: 2 }
					: one,
			);
		return gate.promise.then(() => lost());
	};
	const host = await boot(board, { path: "/app/" });
	await f.go("tasks");
	await press(".task-blank");
	await f.type(`${SHEET} input`, "Sort the maps");
	await press(`${SHEET} button`, "Blue pencil");
	await press(`${SHEET} button`, "Start");
	await until(() => host.posted(fails).length, "sent");
	await back();
	await f.page.act(() => gate.resolve());
	await settle();
	expect(window.location.pathname).not.toContain("made1");
	await f.go("tasks");
}

test("a start whose conversation was made and whose answer was lost says so on the row's page", async () => {
	await startAndLeave("/sessions");
	await row("Sort the maps");
	await f.shown(LEAD, "Sort the maps");
	expect(window.location.pathname).toContain("chat");
	await f.shown(WARNING, LOOK);
});

for (const key of ["task:made1", "chat:made1:1"])
	test(`a start that was refused after the person left says so at ${key}`, async () => {
		await startAndLeave("/start");
		await f.go("tasks", key);
		await f.shown(LEAD, "Sort the maps");
		await f.shown(WARNING, LOOK);
		await f.go("tasks");
		await f.go("tasks", key);
		await settle();
		expect(!!f.find(WARNING)).toBe(false);
	});

// ── F003: the forms of a task ──

const FORM = "dialog[open] form";
const FORMS = [
	["Edit task", `${FORM} textarea`, "Every county, by river", "Save"],
	["Edit task", `${FORM} input`, "The outline of maps", "Save"],
	["Update progress", `${FORM} textarea`, "Two counties done", "Save"],
	["Assign knight", `${FORM} textarea`, "The north is done", "Assign"],
] as const;

for (const width of [390, 1440])
	for (const [form, field, what] of FORMS)
		test(`at ${width} "${form}" keeps "${what}" over Back to the list, until it is dismissed`, async () => {
			await boot({ tasks: [started("Outline", 1)] }, { width });
			const begin = async () => {
				await row("Outline");
				await f.shown(`${PAGE} .bubble`, "Did");
				await menu(form);
			};
			await begin();
			await f.type(field, what);
			await back();
			await until(() => !f.find("dialog[open]"), "the list");
			await begin();
			expect(await words(field)).toBe(what);
			await close();
			await menu(form);
			expect(await words(field)).not.toBe(what);
		});

test("the knight chosen in Assign is kept with the words, and a saved form is over", async () => {
	const host = await boot({ tasks: [started("Outline", 1)] });
	const begin = async () => {
		await row("Outline");
		await f.shown(`${PAGE} .bubble`, "Did");
		await menu("Assign knight");
	};
	await begin();
	await f.type(`${FORM} textarea`, "The north is done");
	const quill = await f.shown(`${FORM} fieldset label`, "Quill");
	await f.page.click(quill.querySelector("input"));
	await back();
	await begin();
	await press(`${FORM} button`, "Assign");
	await until(() => !f.find("dialog[open]"), "saved");
	expect(host.posted("api/tasks/Outline")[0]?.body.change).toEqual({
		kind: "assign",
		agent: "quill",
		handoff: "The north is done",
	});
	await f.shown(LEAD, "Outline");
	await menu("Assign knight");
	expect(await words(`${FORM} textarea`)).toBe("");
});

test("each task and each form keeps its own words", async () => {
	await boot({ tasks: [started("Outline", 1), started("Letters", 2)] });
	const write = async (title: string, form: string, what: string) => {
		await row(title);
		await f.shown(LEAD, title);
		await menu(form);
		const now = await words(`${FORM} textarea`);
		await f.type(`${FORM} textarea`, what);
		await back();
		return now;
	};
	for (const [before, after] of [
		["", "1"],
		["1", "2"],
	] as const)
		for (const title of ["Outline", "Letters"])
			for (const form of ["Edit task", "Update progress"])
				expect(await write(title, form, `${title} ${form} ${after}`)).toBe(
					before && `${title} ${form} ${before}`,
				);
});

test("words written for a task that was changed since are still there, and saved only when looked at", async () => {
	const board: TaskBoard = { tasks: [started("Outline", 1)] };
	const host = await boot(board);
	await row("Outline");
	await f.shown(LEAD, "Outline");
	await menu("Edit task");
	await f.type(`${FORM} textarea`, "Every county");
	await back();
	board.tasks = [
		started("Outline", 1, { version: 2, description: "Another's words" }),
	];
	await changed();
	await row("Outline");
	await f.shown(LEAD, "Outline");
	await menu("Edit task");
	await f.shown(`${FORM} [role="alert"]`, "This task changed.");
	expect(text(f.find(FORM))).toContain("Another's words");
	expect(await words(`${FORM} textarea`)).toBe("Every county");
	await press(`${FORM} button`, "Save");
	expect(host.writes).toEqual([]);
	await press(`${FORM} button`, "Save");
	expect(host.writes[0]?.body).toMatchObject({
		version: 2,
		change: { kind: "edit", description: "Every county" },
	});
});

for (const [name, status] of [
	["saved", 200],
	["refused", 500],
] as const)
	test(`a form left while it is saved, and then ${name}, loses no words`, async () => {
		const gate = Promise.withResolvers<void>();
		const board: TaskBoard = { tasks: [started("Outline", 1)] };
		const saved = started("Outline", 1, {
			version: 2,
			description: "Every county",
		});
		board.write = () =>
			gate.promise.then(() => {
				if (status !== 200) return lost(status);
				board.tasks = [saved];
				return { ...saved, history: [] };
			});
		const host = await boot(board);
		await row("Outline");
		await f.shown(LEAD, "Outline");
		await menu("Edit task");
		await f.type(`${FORM} textarea`, "Every county");
		await press(`${FORM} button`, "Save");
		await until(() => host.writes.length, "sent");
		await back();
		await f.page.act(() => gate.resolve());
		await settle();
		await row("Outline");
		await f.shown(LEAD, "Outline");
		expect(!!f.find(WARNING)).toBe(status !== 200);
		await menu("Edit task");
		expect(await words(`${FORM} textarea`)).toBe("Every county");
		expect(!!f.find(`${FORM} [role="alert"]`)).toBe(false);
		await f.type(`${FORM} textarea`, "Every river");
		await press(`${FORM} button`, "Save");
		expect(host.writes[1]?.body.version).toBe(status === 200 ? 2 : 1);
	});

for (const end of ["a revoked task", "another login"])
	test(`the words of a form go with ${end}`, async () => {
		const board: TaskBoard = { tasks: [started("Outline", 1)] };
		const tasks = board.tasks;
		await boot(board);
		await row("Outline");
		await f.shown(LEAD, "Outline");
		await menu("Edit task");
		await f.type(`${FORM} textarea`, "Every county");
		if (end === "another login") {
			await back();
			await f.ready("another");
			await f.ready();
		} else {
			board.tasks = [];
			await changed();
			await settle();
			expect(text(f.page.container)).not.toContain("Every county");
			await back();
			board.tasks = tasks;
			await changed();
		}
		await row("Outline");
		await f.shown(LEAD, "Outline");
		await menu("Edit task");
		expect(await words(`${FORM} textarea`)).toBe("");
	});

// ── F004: the next task typed while the last one is saved ──

test("the answer to one new task leaves the words of the next", async () => {
	const board: TaskBoard = { tasks: [started("Outline", 1)] };
	const gate = Promise.withResolvers<void>();
	const make = (body: Record<string, unknown>) => {
		const { requestId, ...words } = body;
		const made = aTask(String(requestId), 0, words);
		board.tasks = [made, ...(board.tasks ?? [])];
		return { ...made, history: [] };
	};
	board.write = (path, body) =>
		path === "api/tasks" ? gate.promise.then(() => make(body)) : undefined;
	const host = await boot(board, { path: "/app/tasks/chat%3AOutline" });
	await f.shown(`${PAGE} .bubble`, "Did");
	await f.go("tasks");
	await press(".task-blank");
	await f.type(`${SHEET} input`, "Sort the maps");
	await press(`${SHEET} button`, "Keep for later");
	await until(() => host.posted("api/tasks").length, "sent");
	await back();
	await f.go("tasks");
	await press(".task-blank");
	await f.type(`${SHEET} input`, "Fold the letters");
	await f.page.act(() => gate.resolve());
	await f.shown(".task-row", "Sort the maps");
	expect(await words(`${SHEET} input`)).toBe("Fold the letters");
	await close();
	await press(".task-blank");
	expect(await words(`${SHEET} input`)).toBe("Fold the letters");
	// It is a task of its own.
	await press(`${SHEET} button`, "Keep for later");
	await until(() => !f.find(SHEET), "kept");
	const sent = host.posted("api/tasks").map(({ body }) => body);
	expect(sent[1]?.title).toBe("Fold the letters");
	expect(sent[1]?.requestId).not.toBe(sent[0]?.requestId);
	await press(".task-blank");
	expect(await words(`${SHEET} input`)).toBe("");
});

// ── F005: a good answer after the person left ──

/** Makes and saves tasks once the test lets the answers go. */
function saving(first: TaskSummaryView) {
	const gate = Promise.withResolvers<void>();
	const board: TaskBoard = { tasks: [first] };
	board.write = (path, body) =>
		gate.promise.then(() => {
			const fields = (body.change ?? body) as Partial<TaskSummaryView>;
			const old = board.tasks?.find((one) => path.endsWith(one.id));
			const next = aTask(old?.id ?? "made", 0, {
				...old,
				title: fields.title ?? "",
				description: fields.description ?? "",
				assignee: fields.assignee ?? old?.assignee ?? null,
				version: (old?.version ?? 0) + 1,
				work: {},
			});
			board.tasks = [next, ...(board.tasks ?? []).filter((one) => one !== old)];
			return { ...next, history: [] };
		});
	return { board, answer: () => f.page.act(() => gate.resolve()) };
}
const quiet = async () => {
	await settle(300);
	expect(window.location.pathname).toBe("/app/tasks");
	expect(!!f.find("dialog[open]")).toBe(false);
	expect(!!f.find(HANDOFF)).toBe(false);
};

test("a branch saved after the person left is done with, and nobody is taken to it", async () => {
	const { board, answer } = saving(started("Outline", 1));
	const host = await boot(board);
	await row("Outline");
	await f.shown(`${PAGE} .bubble`, "Did");
	await branch("Fold the maps by county");
	await press(`${BRANCH} button`, "Save branch draft");
	await until(() => host.posted("api/tasks").length, "sent");
	await back();
	await answer();
	await quiet();
	expect(board.tasks).toHaveLength(2);
	await row("Outline");
	await f.shown(`${PAGE} .bubble`, "Did");
	await settle(300);
	expect(!!f.find("dialog[open]")).toBe(false);
	expect(!!f.find(WARNING)).toBe(false);
	expect(await branched()).toBe("");
	expect(host.posted("api/tasks")).toHaveLength(1);
});

test("a handoff saved after the person left is done with", async () => {
	const { board, answer } = saving(started("Outline", 1));
	const host = await boot(board, { path: "/app/" });
	await f.go("tasks");
	await press(".task-blank");
	await press(`${SHEET} button`, "Write a handoff first");
	await f.type(`${HANDOFF} textarea[name=document]`, "Read the maps");
	await press(`${HANDOFF} button`, "Save draft");
	await until(() => host.posted("api/tasks").length, "sent");
	await back();
	await answer();
	await settle();
	expect(window.location.pathname).toBe("/app/");
	await f.go("tasks");
	await quiet();
	await press(".task-blank");
	await f.shown(SHEET);
	expect(!!f.find(".work-recovery")).toBe(false);
});

test("a changed handoff saved after the person left is done with", async () => {
	const { board, answer } = saving(
		aTask("Outline", 1, { description: "Read the maps", work: {} }),
	);
	const host = await boot(board);
	await row("Outline");
	await f.type(`${HANDOFF} textarea[name=document]`, "Read the letters");
	await press(`${HANDOFF} button`, "Save draft");
	await until(() => host.writes.length, "sent");
	await back();
	await answer();
	await settle();
	expect(window.location.pathname).toBe("/app/tasks");
	await row("Outline");
	expect(await words(`${HANDOFF} textarea[name=document]`)).toBe(
		"Read the letters",
	);
	expect(text(f.find(`${HANDOFF} .handoff-buttons small`))).toBe("Saved");
	expect(!!f.find(WARNING)).toBe(false);
	expect(!!f.find(`${HANDOFF} [role=alert]`)).toBe(false);
});

// ── F006: a URL that is shown once ──

test("the URL that is shown only once comes back with its page, and never after another login", async () => {
	const STEP = { id: "a", label: "A", required: true, open: { page: "a" } };
	const URL_ONCE = "https://bot.example.test/mcp/SECRET";
	spies.push(
		spyOn(connectorsApi, "grants").mockImplementation(async () => ({
			operations: [],
			channels: [],
			bundles: [{ name: "ops", grants: [] }],
		})) as unknown as Mock<never>,
		spyOn(connectorsApi, "rotate").mockImplementation(async (bundle) => ({
			bundle,
			url: URL_ONCE,
		})) as unknown as Mock<never>,
	);
	await boot(
		{},
		{
			settings: {
				...settings,
				panes: [...settings.panes, "connectors"],
				connectorParts: { grants: true },
			},
		},
	);
	const kept = () =>
		JSON.stringify([
			{ ...localStorage },
			{ ...sessionStorage },
			window.history.state,
		]);
	const URL_FIELD = "dialog[open] input.mcp-url";
	const make = async () => {
		await f.go("connectors");
		await press(".bundle-card button", "New URL");
		await press("dialog[open] button", "Replace URL");
		expect(await words(URL_FIELD)).toBe(URL_ONCE);
	};
	await make();
	await back();
	await settle(300);
	expect(!!f.find("dialog[open]")).toBe(false);
	await f.go("connectors");
	expect(await words(URL_FIELD)).toBe(URL_ONCE);
	expect(kept()).not.toContain("SECRET");
	await press("dialog[open] button", "Done");
	await settle(300);
	expect(document.documentElement.outerHTML).not.toContain("SECRET");
	for (const leave of [
		() => f.ready("another"),
		() => f.page.act(() => store.dispatch({ type: "gate", steps: [STEP] })),
	]) {
		await f.ready();
		await make();
		await back();
		await leave();
		await settle();
		const fields = [...document.querySelectorAll("input")];
		expect(fields.map(({ value }) => value).join()).not.toContain("SECRET");
		await f.page.act(() => store.dispatch({ type: "gate", steps: [] }));
		await f.ready();
		await f.go("connectors");
		await settle(300);
		expect(!!f.find("dialog[open]")).toBe(false);
	}
});

// ── F007: one run, one hour ──

test("the row, the page, the card and the chip tell the next run in the task's own time zone", async () => {
	const nextRun = "2026-12-28T07:30:00Z";
	const nextRunZone = "Asia/Tokyo";
	const counts = { scheduleCount: 1, outstandingCount: 0 };
	const standingSummary = { ...counts, timeZone: nextRunZone };
	const next = { nextRun, nextRunZone, standingSummary };
	const task = { ...standingTask("Weekly"), ...next };
	await boot(
		{
			tasks: [task],
			cards: [{ ...card("Weekly", "idle"), nextRun, nextRunZone }],
		},
		{ width: 1440, path: "/app/", note: true },
	);
	const says = text(await f.shown(".task-status .task-state"));
	expect(says).toContain("16:30");
	expect(text(await f.shown(".task-row", "Weekly"))).toContain(says);
	await f.go("tasks", "task:Weekly");
	await until(() => text(f.find(`${LEAD} small`)).includes(says), "the head");
	await f.go("pocket");
	await f.shown(`.pocket-item[data-note="${uuid(1)}"]`);
	expect(text(await f.shown(".pocket-chip"))).toBe(says);
});

// A sheet of a kept page and what was typed in it: leaving the page is not dismissing the sheet, a
// retry after a lost answer makes one task, and what went wrong is said on its own page only.
import {
	afterAll,
	afterEach,
	beforeAll,
	expect,
	type Mock,
	spyOn,
	test,
} from "bun:test";
import type { ReactNode } from "react";
import type { TaskSummaryView } from "../src/api-types.ts";
import { Sheet } from "./components/sheet.tsx";
import { SkillEditor } from "./components/skill-editor.tsx";
import { SteadyPane } from "./components/steady-pane.tsx";
import { ConfigContext } from "./lib/config.ts";
import { editApi } from "./lib/edit-api.ts";
import { PromptsPage } from "./pages/prompts.tsx";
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
	settings,
	several,
	standingTask,
	type TaskBoard,
	taskHost,
} from "./task-page-fixture.ts";

let f: SteadyFixture;
const spies: Mock<never>[] = [];
beforeAll(async () => {
	f = await steadyFixture();
	await import("./pages/pocket.tsx");
	await import("./components/pocket-editor.tsx");
});
afterEach(async () => {
	await f.reset();
	for (const spy of spies.splice(0)) spy.mockRestore();
	localStorage.clear();
});
afterAll(() => f.close());

const PAGE = '.steady-pane[data-pane="board"]';
const LEAD = `${PAGE} .page-lead`;
const SHEET = "dialog[open] .new-task";
const BRANCH = "dialog[open] .branch-editor";
const HANDOFF = `${PAGE} .handoff-editor`;
const BOX = `${PAGE} .composer textarea`;
const WARNING = `${PAGE} .task-warning`;
const MADE = "was already made";
const text = (node: Element | null | undefined) => node?.textContent ?? "";
const settle = (ms = 40) => f.page.act(() => Bun.sleep(ms));
const until = async (done: () => unknown, what: string) => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(
				`never: ${what}\n${text(f.page.container).slice(0, 800)}`,
			);
		await settle(10);
	}
};
const press = async (selector: string, label = "") =>
	f.page.click(await f.shown(selector, label));
const words = async (selector: string) =>
	((await f.shown(selector)) as HTMLInputElement).value;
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
const close = async () => {
	await press('dialog[open] [aria-label="Close"]');
	await until(() => !f.find("dialog[open]"), "closed");
};
const lost = (status = 502) => Response.json({}, { status });

async function boot(
	board: TaskBoard,
	{ width = 390, path = "/app/tasks", note = false } = {},
) {
	const host = taskHost(board);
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
	return host;
}

/** A host that makes one task of each request id, and loses the answers of the first `losses`. */
function remembering(losses = 1) {
	const made = new Map<unknown, string>();
	let left = losses;
	const board: TaskBoard = {
		tasks: [started("Outline", 1)],
		write: (path, body) => {
			if (path !== "api/tasks") return undefined;
			const key = body.requestId ?? `none:${made.size}`;
			let id = made.get(key);
			if (!id) {
				id = `made${made.size}`;
				made.set(key, id);
				const task = aTask(id, 0, {
					title: String(body.title ?? ""),
					description: String(body.description ?? ""),
					assignee: (body.assignee as string | null) ?? null,
					...(!!body.work && { work: {} }),
				});
				board.tasks = [task, ...(board.tasks ?? [])];
			}
			if (left-- > 0) return lost();
			const task = board.tasks?.find((one) => one.id === id);
			return { ...task, history: [] };
		},
	};
	/** Something else has happened to a task since. */
	const change = (id: string, over: Partial<TaskSummaryView>) => {
		board.tasks = board.tasks?.map((one) =>
			one.id === id ? { ...one, ...over } : one,
		);
	};
	return { board, made, change };
}
const fill = async (title: string, who = "Blue pencil") => {
	await press(".task-blank");
	await f.type(`${SHEET} input`, title);
	await press(`${SHEET} button`, who);
};

// ── F001: the new-task sheet left while it saves ──

for (const width of [390, 1440]) {
	test(`at ${width} the new-task sheet left while it saves is gone once the task is there`, async () => {
		const answer = Promise.withResolvers<void>();
		const { board } = remembering(0);
		const make = board.write;
		board.write = (path, body) => {
			// The turn itself never ends here: the sheet does not wait for it.
			if (path.endsWith("/start")) return new Promise(() => undefined);
			if (path !== "api/tasks") return undefined;
			return answer.promise.then(() => make?.(path, body));
		};
		const host = await boot(board, { width, path: "/app/" });
		await f.go("tasks");
		await fill("Sort the maps");
		await press(`${SHEET} button`, "Start");
		await until(() => host.posted("api/tasks").length, "sent");
		await back();
		await until(() => window.location.pathname === "/app/", "back");
		await f.page.act(() => answer.resolve());
		await until(() => host.posted("/start").length, "started");
		await settle();
		expect(!!f.find("dialog[open]")).toBe(false);
		// Nobody is taken to the task they walked away from.
		expect(window.location.pathname).toBe("/app/");
		await f.go("tasks");
		await f.shown(".task-row", "Sort the maps");
		await settle();
		expect(!!f.find("dialog[open]")).toBe(false);
		await press(".task-blank");
		expect(await words(`${SHEET} input`)).toBe("");
	});

	test(`at ${width} the words are still in the sheet when saving fails after the person left, and it closes`, async () => {
		const answer = Promise.withResolvers<void>();
		const host = await boot(
			{
				tasks: [started("Outline", 1)],
				write: (path) =>
					path === "api/tasks"
						? answer.promise.then(() => lost(500))
						: undefined,
			},
			{ width, path: "/app/" },
		);
		await f.go("tasks");
		await fill("Sort the maps");
		await press(`${SHEET} button`, "Start");
		await until(() => host.posted("api/tasks").length, "sent");
		await back();
		await f.page.act(() => answer.resolve());
		await settle();
		expect(stuck()).toBe(0);
		await f.go("tasks");
		await f.shown(`${SHEET} [role="alert"]`, "Check the task list");
		expect(await words(`${SHEET} input`)).toBe("Sort the maps");
		await close();
	});
}

// ── F002: a page out of view is not a dismissed sheet ──

for (const width of [390, 1440])
	for (const to of ["the conversation", "the list"] as const)
		test(`at ${width} Back to ${to} keeps a handoff being written in "Create branch task"`, async () => {
			const list = to === "the list";
			await boot(
				{ tasks: [started("Outline", 1)] },
				{ width, path: list ? "/app/tasks" : "/app/" },
			);
			const open = () =>
				list ? press(".task-row", "Outline") : f.go("tasks", "chat:Outline");
			const form = async () => {
				await press(`${LEAD} [aria-label="Task actions"]`);
				await press("dialog[open] .page-menu button", "Create branch task");
				await f.shown(BRANCH);
			};
			await open();
			await f.shown(`${PAGE} .bubble`, "Did");
			await form();
			await f.type(`${BRANCH} textarea`, "Fold the maps by county");
			await back();
			await until(
				() =>
					window.location.pathname === (list ? "/app/tasks" : "/app/") &&
					!f.find("dialog[open]"),
				"back",
			);
			await open();
			await f.shown(`${PAGE} .bubble`, "Did");
			await settle(300);
			if (!f.find(BRANCH)) await form();
			expect(await words(`${BRANCH} textarea`)).toBe("Fold the maps by county");
			// Dismissed by the person it is given up, as before.
			await close();
			await form();
			expect(await words(`${BRANCH} textarea`)).toBe("");
		});

test("a branch being written in one conversation does not open over another one of the task", async () => {
	await boot({ tasks: [several("Outline", 2)] });
	await f.go("tasks", "chat:Outline");
	await f.shown(`${PAGE} .bubble`, "Did");
	await press(`${LEAD} [aria-label="Task actions"]`);
	await press("dialog[open] .page-menu button", "Create branch task");
	await f.type(`${BRANCH} textarea`, "Fold the maps");
	await f.go("tasks", "chat:Outline:2");
	await until(
		() => text(f.find(`${PAGE} .page-switch`)).includes("Conversation 2"),
		"the other one",
	);
	await settle();
	expect(!!f.find("dialog[open]")).toBe(false);
	await f.go("tasks", "chat:Outline");
	expect(await words(`${BRANCH} textarea`)).toBe("Fold the maps");
});

/** A page of the steady shell, in view or not, with nothing else around it. */
const pane = (shown: boolean, children: ReactNode) =>
	f.page.render(
		<ConfigContext.Provider value={settings}>
			<SteadyPane id="any" place="main" shown={shown} follows>
				{children}
			</SteadyPane>
		</ConfigContext.Provider>,
	);

test("a sheet that holds words goes out of view with its page and comes back, and only the person closes it", async () => {
	await boot({});
	let closed = 0;
	const sheet = (
		<Sheet title="Any" open holdsWords onClose={() => (closed += 1)}>
			<input defaultValue="" />
		</Sheet>
	);
	const open = () => !!f.find("dialog[open]");
	await pane(true, sheet);
	expect(open()).toBe(true);
	const field = f.find("dialog input") as HTMLInputElement;
	field.value = "Words";
	await pane(false, sheet);
	await settle(300);
	expect([open(), closed]).toEqual([false, 0]);
	await pane(true, sheet);
	expect(open()).toBe(true);
	expect((f.find("dialog input") as HTMLInputElement).value).toBe("Words");
	// Its page can be dropped while it is out of view.
	await pane(false, sheet);
	await f.page.render(null);
	await settle(300);
	expect(closed).toBe(0);
	await pane(true, sheet);
	await press('dialog[open] [aria-label="Close"]');
	await settle(300);
	expect([open(), closed]).toEqual([false, 1]);
	// Dismissed just before its page goes, it is dismissed.
	await f.page.render(null);
	await pane(true, sheet);
	await press('dialog[open] [aria-label="Close"]');
	await pane(false, sheet);
	expect([open(), closed]).toEqual([false, 2]);
});

test("the prompt and skill editors keep their text while their page is out of view", async () => {
	await boot({});
	const prompt = {
		id: "shared",
		label: "Shared prompt",
		differs: false,
		text: "Be kind.",
		fileText: "Be kind.",
		maxChars: 20_000,
	};
	spies.push(
		spyOn(editApi, "prompts").mockImplementation(async () => ({
			documents: [prompt],
		})) as unknown as Mock<never>,
		spyOn(editApi, "prompt").mockImplementation(
			async () => prompt,
		) as unknown as Mock<never>,
	);
	const EDITOR = "dialog[open] textarea";
	for (const page of [
		<PromptsPage key="prompts" />,
		<SkillEditor
			key="skill"
			name={undefined}
			onSaved={() => undefined}
			onClose={() => pane(true, null)}
		/>,
	]) {
		await pane(true, page);
		if (page.key === "prompts") await press("article button", "Edit");
		await f.type(EDITOR, "Be kind, and be brief.");
		await pane(false, page);
		await settle(300);
		expect(!!f.find("dialog[open]")).toBe(false);
		await pane(true, page);
		expect(await words(EDITOR)).toBe("Be kind, and be brief.");
	}
});

// ── F005: other words after a lost answer ──

for (const [label, change] of [
	["Start", "words"],
	["Keep for later", "words"],
	["Start", "knight"],
] as const)
	test(`${label} after a lost answer with another ${change} says that the first task is there, and keeps what was typed`, async () => {
		const { board, made } = remembering();
		const host = await boot(board);
		await fill("Sort the maps");
		await press(`${SHEET} button`, label);
		await f.shown(`${SHEET} [role="alert"]`, "Check the task list");
		const title = change === "words" ? "Fold the letters" : "Sort the maps";
		if (change === "words") await f.type(`${SHEET} input`, title);
		else await press(`${SHEET} button`, "Quill");
		await press(`${SHEET} button`, label);
		const told = await f.shown(`${SHEET} [role="alert"]`, MADE);
		expect(text(told)).toContain("Sort the maps");
		expect(await words(`${SHEET} input`)).toBe(title);
		expect(host.posted("/start")).toEqual([]);
		expect(made.size).toBe(1);
		// Sent again it is a task of its own.
		await press(`${SHEET} button`, label);
		await until(() => !f.find(SHEET), "done");
		expect(made.size).toBe(2);
		expect(board.tasks?.[0]).toMatchObject({
			title,
			assignee: change === "words" ? "scribe" : "quill",
		});
		const ids = host.posted("api/tasks").map(({ body }) => body.requestId);
		expect(ids[1]).toBe(ids[0]);
		expect(ids[2]).not.toBe(ids[0]);
		if (label === "Start")
			await until(() => host.posted("/start").length === 1, "started");
	});

test("the task that was made first is opened from the sheet, and the other words wait in it", async () => {
	const { board } = remembering();
	await boot(board);
	await fill("Sort the maps");
	await press(`${SHEET} button`, "Start");
	await f.shown(`${SHEET} [role="alert"]`, "Check the task list");
	await f.type(`${SHEET} input`, "Fold the letters");
	await press(`${SHEET} button`, "Start");
	await press(`${SHEET} [role="alert"] button`, "Open that task");
	await f.shown(LEAD, "Sort the maps");
	expect(!!f.find("dialog[open]")).toBe(false);
	await f.go("tasks");
	await press(".task-blank");
	expect(await words(`${SHEET} input`)).toBe("Fold the letters");
});

// ── F006: the first message and the handoff document ──

const speak = async (what: string) => {
	await press(".task-blank");
	await press(`${SHEET} button`, "Blue pencil");
	await press(`${SHEET} button`, "Start");
	await f.type(BOX, what);
	await press(`${PAGE} .composer-send`);
};
const failed = () =>
	until(
		() => (f.find(BOX) as HTMLTextAreaElement | null)?.value,
		"the words are back",
	);

test("a first message sent again after a lost answer makes one task", async () => {
	const { board, made } = remembering();
	const host = await boot(board);
	await speak("Start with the maps");
	await failed();
	// Even when the message was cleared and written anew.
	await f.type(BOX, "");
	await f.type(BOX, "Start with the letters");
	await press(`${PAGE} .composer-send`);
	await until(() => host.posted("/send").length, "sent");
	expect(made.size).toBe(1);
	const [one, two] = host.posted("api/tasks").map(({ body }) => body);
	expect(one?.requestId).toMatch(/^[0-9a-f-]{36}$/);
	expect(two).toEqual(one);
	expect(host.posted("/send")[0]?.body.text).toBe("Start with the letters");
});

test("a first message is not written into a task that was started since, and the next try makes another", async () => {
	const { board, made, change } = remembering();
	const host = await boot(board);
	await speak("Start with the maps");
	await failed();
	change("made0", { ...started("made0", 0), title: "", version: 2 });
	await press(`${PAGE} .composer-send`);
	await f.shown(`${PAGE} [role="alert"]`, MADE);
	expect(host.posted("/sessions")).toEqual([]);
	expect(await words(BOX)).toBe("Start with the maps");
	await press(`${PAGE} .composer-send`);
	await until(() => host.posted("/send").length, "sent");
	expect(made.size).toBe(2);
});

const write = async (what: string) => {
	await press(".task-blank");
	await press(`${SHEET} button`, "Write a handoff first");
	await f.type(`${HANDOFF} textarea[name=document]`, what);
};
const handedOver = (host: { posted(end: string): unknown[] }) =>
	until(
		() => host.posted("api/tasks").length && f.find(`${HANDOFF} [role=alert]`),
		"told",
	);

test("a handoff saved again after a lost answer makes one task", async () => {
	const { board, made } = remembering();
	const host = await boot(board);
	await write("Read the maps");
	await press(`${HANDOFF} button`, "Save draft");
	await handedOver(host);
	await press(`${HANDOFF} button`, "Save draft");
	await until(() => window.location.pathname.includes("made0"), "opened");
	expect(made.size).toBe(1);
	const [one, two] = host.posted("api/tasks").map(({ body }) => body);
	expect(one?.requestId).toMatch(/^[0-9a-f-]{36}$/);
	expect(two).toEqual(one);
	// The next handoff is another one.
	await f.go("tasks");
	await write("Read the letters");
	await press(`${HANDOFF} button`, "Save draft");
	await until(() => made.size === 2, "the next one");
});

for (const [what, since] of [
	["was changed since", { version: 2, description: "Someone else's words" }],
	["is still as it was, but the words are not", undefined],
] as const)
	test(`a handoff is not written over a task that ${what}`, async () => {
		const { board, made, change } = remembering();
		const host = await boot(board);
		await write("Read the maps");
		await press(`${HANDOFF} button`, "Save draft");
		await handedOver(host);
		if (since) change("made0", since);
		else await f.type(`${HANDOFF} textarea[name=document]`, "Read it all");
		await press(`${HANDOFF} button`, "Save draft");
		await f.shown(`${HANDOFF} [role=alert]`, MADE);
		// Only the task itself was asked for, and nothing written to it.
		expect(host.writes.map(({ path }) => path)).toEqual([
			"api/tasks",
			"api/tasks",
		]);
		await press(`${HANDOFF} button`, "Save draft");
		await until(() => made.size === 2, "another one");
		expect(board.tasks?.[0]?.description).toBe(
			since ? "Read the maps" : "Read it all",
		);
	});

test("a branch saved as it was opened, and again after a lost answer, makes one task", async () => {
	const { board, made } = remembering();
	const host = await boot(board, { path: "/app/tasks/chat%3AOutline" });
	await f.shown(`${PAGE} .bubble`, "Did");
	await press(`${LEAD} [aria-label="Task actions"]`);
	await press("dialog[open] .page-menu button", "Create branch task");
	await press(`${BRANCH} button`, "Save branch draft");
	await f.shown(`${BRANCH} [role=alert]`);
	await press(`${BRANCH} button`, "Save branch draft");
	await until(() => window.location.pathname.includes("made0"), "opened");
	expect(made.size).toBe(1);
	expect(host.posted("api/tasks")).toHaveLength(2);
});

test("a host that does not know the request id makes nothing, and the words stay", async () => {
	const board: TaskBoard = {
		tasks: [started("Outline", 1)],
		write: (path, body) =>
			path === "api/tasks" && "requestId" in body ? lost(400) : undefined,
	};
	await boot(board);
	await speak("Start with the maps");
	await failed();
	await f.shown(`${PAGE} [role="alert"]`, "before trying again");
	expect(await words(BOX)).toBe("Start with the maps");
	await f.reset();
	await boot(board);
	await write("Read the maps");
	await press(`${HANDOFF} button`, "Save draft");
	await f.shown(`${HANDOFF} [role=alert]`, "before trying again");
	expect(await words(`${HANDOFF} textarea[name=document]`)).toBe(
		"Read the maps",
	);
});

// ── F011: a standing task ──

for (const [nextRun, status, word] of [
	["2026-12-28T07:30:00Z", "idle", "next "],
	[null, "idle", "No next run"],
	["2026-12-28T07:30:00Z", "running", "In progress"],
] as const)
	test(`a standing task reads "${word.trim()}" in its row, its head, its card and its chip`, async () => {
		const task = { ...standingTask("Weekly"), nextRun };
		await boot(
			{ tasks: [task], cards: [{ ...card("Weekly", status), nextRun }] },
			{ width: 1440, path: "/app/", note: true },
		);
		const says = text(await f.shown(".task-status .task-state"));
		expect(says).toStartWith(word);
		expect(text(await f.shown(".task-row", "Weekly"))).toContain(says);
		await f.go("tasks", "task:Weekly");
		await until(() => text(f.find(`${LEAD} small`)).includes(says), "the head");
		await f.go("pocket");
		await f.shown(`.pocket-item[data-note="${uuid(1)}"]`);
		expect(text(await f.shown(".pocket-chip"))).toBe(says);
	});

// ── F012: opened again while it still slides away ──

test("a sheet opened again within its closing animation stays open", async () => {
	await boot({});
	let closed = 0;
	const draw = (open: boolean) =>
		pane(
			true,
			<Sheet title="Any" open={open} onClose={() => (closed += 1)}>
				Words
			</Sheet>,
		);
	await draw(true);
	await draw(false);
	await settle(60);
	await draw(true);
	await settle(300);
	const dialog = f.find("dialog");
	expect(dialog?.hasAttribute("open")).toBe(true);
	expect(dialog?.dataset.state).toBe("open");
	expect(closed).toBe(0);
	// It still closes when it is asked to.
	await draw(false);
	await settle(300);
	expect(dialog?.hasAttribute("open")).toBe(false);
});

// ── F014: what went wrong is said on the page it went wrong on ──

const refusing = (over: Partial<TaskBoard> = {}): TaskBoard => ({
	tasks: [several("Outline", 2), started("Letters", 2)],
	write: (path) => (path === "api/tasks/Outline" ? lost(500) : undefined),
	...over,
});
const complete = async () => {
	await f.go("tasks", "chat:Outline");
	await press(`${LEAD} button`, "Complete");
};

for (const [name, leave] of [
	["another task", () => press(".task-row", "Letters")],
	["another conversation", () => f.go("tasks", "chat:Outline:2")],
	["the list", () => f.go("tasks")],
	["a note", () => f.go("pocket", uuid(1))],
] as const)
	test(`the warning of a write that went wrong is gone with ${name}, and does not come back`, async () => {
		await boot(refusing(), { width: 1440, note: true });
		await complete();
		await f.shown(WARNING, "Check the task before trying again.");
		await leave();
		await settle();
		expect(!!f.find(WARNING)).toBe(false);
		await f.go("tasks", "chat:Outline");
		await f.shown(`${PAGE} .bubble`, "Did");
		await settle();
		expect(!!f.find(WARNING)).toBe(false);
	});

test("the warning stays on the other tabs of its task", async () => {
	await boot(refusing(), { width: 1440 });
	await complete();
	await f.shown(WARNING);
	await press(`${PAGE} .page-tabs button`, "Task overview");
	await f.shown(`${PAGE} .task-content`);
	await f.shown(WARNING, "Check the task before trying again.");
});

test("a write that goes wrong after the person left says so on its own page, once", async () => {
	const answer = Promise.withResolvers<void>();
	const host = await boot(
		refusing({
			write: (path) =>
				path === "api/tasks/Outline"
					? answer.promise.then(() => lost(500))
					: undefined,
		}),
		{ width: 1440 },
	);
	await complete();
	await until(() => host.writes.length, "sent");
	await press(".task-row", "Letters");
	await f.shown(LEAD, "Letters");
	await f.page.act(() => answer.resolve());
	await settle();
	expect(!!f.find(WARNING)).toBe(false);
	await f.go("tasks", "chat:Outline");
	await f.shown(WARNING, "Check the task before trying again.");
	await press(".task-row", "Letters");
	await f.go("tasks", "chat:Outline");
	await settle();
	expect(!!f.find(WARNING)).toBe(false);
});

test("a new task that could not be started says so on the page that opens for it, until the person leaves", async () => {
	const { board } = remembering(0);
	const make = board.write;
	board.write = (path, body) =>
		path.endsWith("/sessions") ? lost(500) : make?.(path, body);
	await boot(board, { width: 1440 });
	await fill("Sort the maps");
	await press(`${SHEET} button`, "Start");
	await f.shown(LEAD, "Sort the maps");
	await f.shown(WARNING, "Check the task before trying again.");
	await press(".task-row", "Outline");
	await f.shown(LEAD, "Outline");
	expect(!!f.find(WARNING)).toBe(false);
});

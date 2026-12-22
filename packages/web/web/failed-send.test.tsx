// A turn that fails after its message was sent: once the conversation the host returns holds the
// words, only the failure card speaks. Where that is not certain, the words are back in the box.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskSessionView, TaskSummaryView } from "../src/api-types.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import {
	desk,
	guide,
	type SteadyFixture,
	scribe,
	steadyFixture,
} from "./steady-fixture.tsx";
import { aTask, card, daysAgo, started } from "./task-column-fixture.ts";
import {
	said,
	settings,
	several,
	standingTask,
	type TaskBoard,
	taskHost,
} from "./task-page-fixture.ts";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
});
afterEach(async () => {
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

const PAGE = '.steady-pane[data-pane="board"]';
const BOX = `${PAGE} .composer textarea`;
const FAILED = "Stopped by an error";
const text = (node: Element | null | undefined) => node?.textContent ?? "";
const all = (selector: string) => [
	...f.page.container.querySelectorAll<HTMLElement>(selector),
];
const settle = (ms = 40) => f.page.act(() => Bun.sleep(ms));
const until = async (done: () => unknown, what: string) => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(`never: ${what}\n${text(f.find(PAGE)).slice(0, 800)}`);
		await settle(10);
	}
};
const words = (selector = BOX) =>
	(f.find(selector) as HTMLTextAreaElement | null)?.value;
/** Every message that tells the person to look before sending again: over the page or at the box. */
const notes = () =>
	all(`${PAGE} [role="alert"]`)
		.map(text)
		.filter((one) => one.includes("before trying again"));
const mine = () => all(`${PAGE} .turns .message[data-mine]`).map(text);
const press = async (selector: string, label: string) =>
	f.page.click(await f.shown(`${selector} button`, label));
const send = async (what: string) => {
	await f.type(BOX, what);
	await f.page.click(await f.shown(`${PAGE} .composer-send`));
};
const again = () => press(`${PAGE} .task-need`, "Try again");
const changed = () => f.page.act(() => tapFrame({ type: "changed" }));

type Kind = "send" | "resume" | "start" | "followup" | "again";
interface Turn {
	kind: Kind;
	link: TaskSessionView;
	body: Record<string, unknown>;
	/** Records the words in the conversation, as a host does before the turn runs. */
	keep(link?: TaskSessionView): void;
	/** The turn's end: its status card, and what the request is answered with. */
	fail(link?: TaskSessionView): unknown;
}

type Boot = NonNullable<Parameters<SteadyFixture["boot"]>[0]>;
/** A host whose turns end with an error once the words are saved, unless the test says otherwise. */
async function boot(
	board: TaskBoard,
	turn: (one: Turn) => unknown = ({ keep, fail }) => {
		keep();
		return fail();
	},
	options: Boot = {},
) {
	let ids = 0;
	board.said ??= {};
	const lines = board.said;
	board.write = (path, body) => {
		const [, id, cid, kind] =
			/^api\/tasks\/([^/]+)\/(?:sessions|campaign-history)\/([^/]+)\/(send|resume|start|followup|again)$/.exec(
				path,
			) ?? [];
		const task = board.tasks?.find((one) => one.id === id);
		const link = task?.sessions.find(
			(one) => one.conversationId === decodeURIComponent(cid ?? ""),
		);
		if (!task || !link) return;
		return turn({
			kind: kind as Kind,
			link,
			body,
			keep: (to = link) => {
				lines[to.conversationId] = [
					...(lines[to.conversationId] ?? []),
					said(
						`new${++ids}`,
						kind === "start" ? "handoff" : "user",
						String(body.text ?? `Task: ${task.title}`),
					),
				];
			},
			fail: (to = link) => {
				board.tasks = board.tasks?.map((one) =>
					one.id === id ? { ...one, status: "open" } : one,
				);
				board.cards = [
					{
						...card(task.id, "blocked"),
						conversationId: to.conversationId,
						revision: ++ids + 1,
					},
				];
				const now = board.tasks?.find((one) => one.id === id) ?? task;
				return { version: now.version, session: to, status: "failed" };
			},
		});
	};
	const host = taskHost(board);
	await f.boot({
		width: 390,
		path: "/app/tasks",
		rooms: [guide, desk, scribe],
		settings,
		...options,
		answer: async (path, query, init) =>
			(await options.answer?.(path, query, init)) ??
			host.answer(path, query, init),
	});
	return host;
}
const open = async (title: string) => {
	await f.page.click(await f.shown(".task-row", title));
	await f.shown(`${PAGE} .page-lead`, title);
};
const chat = (id = "Outline"): TaskBoard => ({
	tasks: [started(id, 1)],
	said: {
		[`chat:${id}`]: [
			said("a", "user", "Copy it all"),
			said("b", "assistant", "Which region?"),
		],
	},
});
/** Only the failure card speaks. */
const quiet = async (held = "") => {
	// The host tells of the ended turn.
	await changed();
	await f.shown(`${PAGE} .task-need`, FAILED);
	await settle();
	expect(notes()).toEqual([]);
	expect(words()).toBe(held);
	expect(text(f.find(PAGE))).not.toContain("First message draft");
};
const refused = (status = 500) => Response.json({}, { status });
/** How a request can end once the host has the words: a proxy ends one that waits too long. */
const ENDS = [
	["fails", (view: unknown) => view],
	["outlasts the proxy", () => refused(524)],
	["loses its answer", () => Promise.reject(new TypeError("lost"))],
] as const;

for (const [how, end] of ENDS)
	test(`a message that was saved before its turn ${how} leaves the box, and only the failure card speaks`, async () => {
		const host = await boot(chat(), ({ keep, fail }) => {
			keep();
			return end(fail());
		});
		await open("Outline");
		await f.shown(`${PAGE} .bubble`, "Which region?");
		await send("The north one");
		await quiet();
		expect(mine().filter((one) => one.includes("The north one"))).toHaveLength(
			1,
		);
		expect(host.posted("/send")).toHaveLength(1);
		// Another tab of the task says nothing over its head either.
		await press(`${PAGE} .page-tabs`, "Task overview");
		await f.shown(`${PAGE} .task-content`);
		expect(notes()).toEqual([]);
	});

test("Try again sends once, and when it fails again only the card says so, on every tab", async () => {
	const board = chat();
	board.said = { "chat:Outline": [said("a", "user", "Copy it all")] };
	board.cards = [card("Outline", "blocked")];
	const gate = Promise.withResolvers<void>();
	const host = await boot(board, async ({ keep, fail }) => {
		keep();
		await gate.promise;
		return fail();
	});
	await open("Outline");
	await again();
	const button = all(`${PAGE} .task-need button`)[0];
	if (button) await f.page.click(button);
	await f.page.act(() => gate.resolve());
	await quiet();
	expect(host.posted("/send").map(({ body }) => body.text)).toEqual([
		"Copy it all",
	]);
	await press(`${PAGE} .page-tabs`, "Task overview");
	await f.shown(`${PAGE} .task-content`);
	expect(notes()).toEqual([]);
});

test("what was typed beside Try again stays in the box as it is", async () => {
	const board = chat();
	board.said = { "chat:Outline": [said("a", "user", "Copy it all")] };
	board.cards = [card("Outline", "blocked")];
	const host = await boot(board);
	await open("Outline");
	await f.type(BOX, "And the photos");
	await again();
	await until(() => host.posted("/send").length, "sent again");
	await quiet("And the photos");
});

test("what was typed in another conversation while a send failed stays there, and nothing is said over it", async () => {
	const gate = Promise.withResolvers<void>();
	await boot(
		{
			tasks: [several("Outline", 2)],
			said: {
				"chat:Outline:2": [said("a", "assistant", "Which region?")],
			},
		},
		async ({ keep, fail }) => {
			await gate.promise;
			keep();
			return fail();
		},
		{ path: `/app/tasks/${encodeURIComponent("chat:Outline:2")}` },
	);
	await f.shown(`${PAGE} .bubble`, "Which region?");
	await send("The north one");
	await f.go("tasks", "chat:Outline");
	await until(() => words() === "", "the other box");
	await f.type(BOX, "Something of its own");
	await f.page.act(() => gate.resolve());
	await settle(80);
	expect(words()).toBe("Something of its own");
	expect(notes()).toEqual([]);
	await f.go("tasks", "chat:Outline:2");
	await quiet();
});

test("the second of two equal messages is told from the first by what is new in the conversation", async () => {
	const board = chat();
	board.said = {
		"chat:Outline": [
			said("a", "user", "Go on"),
			said("b", "assistant", "Went on"),
		],
	};
	await boot(board);
	await open("Outline");
	await f.shown(`${PAGE} .bubble`, "Went on");
	await send("Go on");
	await quiet();
	expect(mine().filter((one) => one.includes("Go on"))).toHaveLength(2);
});

test("the first message of a task without a conversation follows the same rule", async () => {
	const host = await boot({
		tasks: [aTask("Folded", 1)],
		said: { "chat:Folded:1": [] },
	});
	await open("Folded");
	await send("Start with the maps");
	await quiet();
	expect(host.posted("/send")).toHaveLength(1);
	expect(mine()).toHaveLength(1);
});

test("the first message to a knight, which makes the task, follows the same rule", async () => {
	const host = await boot({
		tasks: [started("Outline", 1)],
		said: { "chat:made1:1": [] },
	});
	await f.page.click(await f.shown(".task-blank"));
	await press("dialog[open] .new-task", "Blue pencil");
	await press("dialog[open] .new-task", "Start");
	await f.shown(BOX);
	await send("Start with the maps");
	await quiet();
	expect(host.posted("/send")).toHaveLength(1);
});

test("a new task whose first turn failed opens with the failure card alone", async () => {
	const host = await boot({
		tasks: [started("Outline", 1)],
		said: { "chat:made1:1": [] },
	});
	await f.page.click(await f.shown(".task-blank"));
	await f.type("dialog[open] .new-task input", "Sort the maps");
	await press("dialog[open] .new-task", "Blue pencil");
	await press("dialog[open] .new-task", "Start");
	await until(() => host.posted("/start").length, "started");
	await quiet();
});

test("a message that reopens an ended task follows the same rule", async () => {
	const board = chat();
	board.tasks = [started("Outline", 1, { status: "completed" })];
	const host = await boot(board);
	await f.go("tasks", "task:Outline");
	await f.shown(`${PAGE} .composer-hint`, "reopens");
	await send("One more thing");
	await quiet();
	expect(host.posted("/resume")).toHaveLength(1);
});

test("a message into the running campaign of a standing task follows the same rule", async () => {
	const board = chat("Weekly");
	board.tasks = [standingTask("Weekly")];
	await boot(board);
	await open("Weekly");
	await f.shown(`${PAGE} .bubble`, "Which region?");
	await send("Skip the north");
	await quiet();
});

/** A standing task whose last campaign is closed, so its box asks what a message is for. */
const closed = () => {
	const task = standingTask("Weekly");
	const [link] = task.sessions as [TaskSessionView];
	const board = { ...chat("Weekly"), tasks: [task] };
	const record = {
		...link,
		startedAt: daysAgo(2),
		number: 1,
		total: 1,
		closed: true,
		preview: "",
		closing: {
			...link,
			closedAt: daysAgo(1),
			result: "Checked",
			evidence: "",
			unfinished: [],
		},
	};
	const answer: Boot["answer"] = (path, query, init) => {
		if (init?.method === "POST") return;
		if (path === "api/tasks/Weekly/campaign-history/chat%3AWeekly")
			return record;
		if (path === "api/tasks/Weekly/sessions/chat%3AWeekly/history")
			return {
				session: link,
				campaignClosed: true,
				messages: board.said?.["chat:Weekly"]?.slice(
					-Number(query.get("limit") ?? 25),
				),
			};
	};
	return { board, answer };
};
const ASK = `${PAGE} .campaign-footer textarea`;
const ask = async (mode: string, what: string) => {
	await press(`${PAGE} .campaign-mode`, mode);
	await f.type(ASK, what);
	await f.page.click(await f.shown(`${PAGE} .campaign-footer [type="submit"]`));
};

for (const [how, end] of ENDS)
	test(`a follow-up in a closed campaign whose turn ${how} follows the same rule, and is tried again as one`, async () => {
		const { board, answer } = closed();
		const host = await boot(
			board,
			({ keep, fail }) => {
				keep();
				return end(fail());
			},
			{ answer },
		);
		await open("Weekly");
		await ask("Follow up", "Why the north?");
		await until(() => host.posted("/followup").length, "asked");
		await changed();
		await f.shown(`${PAGE} .task-need`, FAILED);
		await settle();
		expect(notes()).toEqual([]);
		expect(words(ASK)).toBe("");
		await again();
		await until(() => host.posted("/followup").length === 2, "asked again");
		await settle();
		expect(host.posted("/followup")[1]?.body.text).toBe("Why the north?");
		expect(notes()).toEqual([]);
		expect(host.posted("/send")).toEqual([]);
	});

for (const [how, end] of ENDS)
	test(`a campaign done again whose turn ${how} opens its own conversation, with the words in it`, async () => {
		const { board, answer } = closed();
		const [task] = board.tasks ?? [];
		const [link] = task?.sessions ?? [];
		if (!task || !link) throw new Error("no campaign");
		const next = { ...link, conversationId: "chat:Weekly:2" };
		const host = await boot(
			board,
			({ keep, fail }) => {
				board.tasks = [{ ...task, version: 2, sessions: [link, next] }];
				keep(next);
				return end(fail(next));
			},
			{ answer },
		);
		await open("Weekly");
		await ask("Do it again", "The south this time");
		await until(() => host.posted("/again").length, "asked");
		await f.shown(`${PAGE} .bubble`, "The south this time");
		await quiet();
		expect(decodeURIComponent(window.location.pathname)).toEndWith(
			"chat:Weekly:2",
		);
	});

test("changing a question that is back in a closed campaign's box ends what was said of it", async () => {
	const { board, answer } = closed();
	await boot(board, () => refused(), { answer });
	await open("Weekly");
	await ask("Follow up", "Why the north?");
	await until(() => words(ASK) === "Why the north?", "the words are back");
	await f.type(ASK, "Why the north, then?");
	await settle();
	expect(notes()).toEqual([]);
});

for (const [name, over, at, begin] of [
	[
		"a handoff",
		{ sessions: [], description: "Read the maps", work: {} },
		"start",
		`${PAGE} .handoff-editor`,
	],
	[
		"a campaign started by hand",
		{
			standing: true,
			work: {
				initial: {
					version: 1,
					assignmentVersion: 1,
					conversationId: "chat:Weekly",
					agent: "scribe",
					document: "Read the maps",
				},
			},
		},
		"standing/start",
		`${PAGE} .page-lead`,
	],
] as const)
	for (const [how, end] of ENDS)
		test(`${name} whose turn ${how} opens with the failure card alone`, async () => {
			const task = started("Weekly", 1, over as Partial<TaskSummaryView>);
			const board: TaskBoard = { tasks: [task], said: {} };
			const session: TaskSessionView = {
				taskId: "Weekly",
				agent: "scribe",
				conversationId: "chat:Weekly:next",
				assignmentVersion: 1,
				createdAt: daysAgo(0),
			};
			let begun = 0;
			await boot(board, undefined, {
				answer: (path, _query, init) => {
					if (init?.method !== "POST" || path !== `api/tasks/Weekly/${at}`)
						return;
					begun++;
					board.tasks = [
						{
							...task,
							version: 2,
							sessions: [...task.sessions, session],
							work: task.work?.initial
								? task.work
								: {
										initial: {
											...session,
											version: 1,
											document: "Read the maps",
										},
									},
						},
					];
					board.said = {
						...board.said,
						"chat:Weekly:next": [said("h", "handoff", "Read the maps")],
					};
					board.cards = [
						{
							...card("Weekly", "blocked"),
							conversationId: "chat:Weekly:next",
						},
					];
					return end({ version: 2, session, status: "failed" });
				},
			});
			await open("Weekly");
			await press(begin, "Start");
			await until(() => begun, "begun");
			await quiet();
			expect(begun).toBe(1);
		});

test("words back in the box are explained once", async () => {
	await boot(chat(), () => refused());
	await open("Outline");
	await f.shown(`${PAGE} .bubble`, "Which region?");
	await send("The north one");
	await until(() => words() === "The north one", "the words are back");
	await settle();
	expect(notes()).toHaveLength(1);
	// Beside the conversation the box is out of view, so the page itself says it.
	await press(`${PAGE} .page-tabs`, "Task overview");
	await f.shown(`${PAGE} .task-content`);
	expect(notes()).toHaveLength(1);
});

test("changing words that are back in the box ends what was said of them", async () => {
	await boot(chat(), () => refused());
	await open("Outline");
	await f.shown(`${PAGE} .bubble`, "Which region?");
	await send("The north one");
	await until(() => words() === "The north one", "the words are back");
	await f.type(BOX, "The north one, please");
	await settle();
	expect(notes()).toEqual([]);
});

test("a first message that could not go out is explained once", async () => {
	const board: TaskBoard = { tasks: [aTask("Folded", 1)] };
	await boot(board, undefined, {
		answer: (path, _query, init) =>
			init?.method === "POST" && path.endsWith("/sessions")
				? refused()
				: undefined,
	});
	await open("Folded");
	await send("Start with the maps");
	await until(() => words() === "Start with the maps", "the words are back");
	await settle();
	expect(notes()).toHaveLength(1);
});

test("the words go from the box as soon as a later read of the conversation has them", async () => {
	let down = false;
	await boot(
		chat(),
		({ keep, fail }) => {
			keep();
			down = true;
			return fail();
		},
		{
			answer: (path) =>
				down && path.endsWith("/history") ? refused() : undefined,
		},
	);
	await open("Outline");
	await f.shown(`${PAGE} .bubble`, "Which region?");
	await send("The north one");
	await until(() => words() === "The north one", "the words are back");
	expect(notes().length).toBeGreaterThan(0);
	down = false;
	await changed();
	await f.shown(`${PAGE} .bubble`, "The north one");
	await quiet();
});

// ── The safeguards: as before, whatever is not known to be saved is back in the box ──

for (const [name, turn] of [
	["was refused", () => refused()],
	["met a changed task", () => refused(409)],
	["was refused though a message like it came in", refusedBeside],
	["lost its answer", () => Promise.reject(new TypeError("lost"))],
	["failed and is not in the conversation", ({ fail }: Turn) => fail()],
] as const)
	test(`the words of a send that ${name} are back in the box, and the page says to look first`, async () => {
		const host = await boot(chat(), turn);
		await open("Outline");
		await f.shown(`${PAGE} .bubble`, "Which region?");
		await send("Copy it all");
		await until(() => host.posted("/send").length, "sent");
		await until(() => words() === "Copy it all", "the words are back");
		await settle();
		expect(words()).toBe("Copy it all");
		expect(notes().length).toBeGreaterThan(0);
	});

/** Another device sent the same words, which is why this request was turned away. */
function refusedBeside({ keep }: Turn) {
	keep();
	return refused(409);
}

test("the words of a send whose conversation cannot be read are back in the box", async () => {
	let down = false;
	await boot(
		chat(),
		({ keep, fail }) => {
			keep();
			down = true;
			return fail();
		},
		{
			answer: (path) =>
				down && path.endsWith("/history") ? refused() : undefined,
		},
	);
	await open("Outline");
	await f.shown(`${PAGE} .bubble`, "Which region?");
	await send("The north one");
	await until(() => words() === "The north one", "the words are back");
	expect(notes().length).toBeGreaterThan(0);
	// Changed since, they are another message, which no later read takes away.
	await f.type(BOX, "The north one, and the south");
	down = false;
	await changed();
	await f.shown(`${PAGE} .bubble`, "The north one");
	await settle();
	expect(words()).toBe("The north one, and the south");
});

test("an equal message read in by scrolling up is not taken for one that is not in the conversation", async () => {
	const gate = Promise.withResolvers<void>();
	await boot(
		{
			tasks: [started("Outline", 1)],
			said: {
				"chat:Outline": Array.from({ length: 40 }, (_, at) =>
					said(`m${at}`, at % 2 ? "assistant" : "user", `Word ${at}`),
				),
			},
		},
		async ({ fail }) => {
			await gate.promise;
			return fail();
		},
	);
	await open("Outline");
	await f.shown(`${PAGE} .bubble`, "Word 39");
	expect(all(`${PAGE} .bubble`).map(text)).not.toContain("Word 2");
	await send("Word 2");
	const scroller = await f.shown(`${PAGE} .room-scroll`);
	await f.page.act(() => {
		scroller.scrollTop = 0;
		scroller.dispatchEvent(new Event("scroll"));
	});
	await f.shown(`${PAGE} .bubble`, "Word 0");
	await f.page.act(() => gate.resolve());
	await until(() => words() === "Word 2", "the words are back");
	await settle();
	expect(words()).toBe("Word 2");
	expect(notes().length).toBeGreaterThan(0);
});

test("the words of a send stopped before it was saved are back in the box", async () => {
	await boot(chat(), ({ link }) => ({
		version: 1,
		session: link,
		status: "stopped",
		unsaved: true,
	}));
	await open("Outline");
	await f.shown(`${PAGE} .bubble`, "Which region?");
	await send("The north one");
	await until(() => words() === "The north one", "the words are back");
	expect(notes()).toEqual([]);
});

test("Try again that is turned away says so, and the words stay in the conversation", async () => {
	const board = chat();
	board.said = { "chat:Outline": [said("a", "user", "Copy it all")] };
	board.cards = [card("Outline", "blocked")];
	await boot(board, () => refused());
	await open("Outline");
	await again();
	await until(() => notes().length === 1, "said once");
	expect(mine()).toHaveLength(1);
	await f.shown(`${PAGE} .task-need`, FAILED);
});

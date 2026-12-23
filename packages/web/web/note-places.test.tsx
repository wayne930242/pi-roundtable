// The cards of the notes away from the knight's own room: below the answers of a task's conversation,
// and, for a turn on Discord, on a line of their own in the coordinator's.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { PocketActChange, RoomMessage } from "../src/api-types.ts";
import { campaignKey } from "./lib/campaign-link.ts";
import { frameListeners, tapFrame } from "./lib/frame-taps.ts";
import { type PocketServer, pocketServer, uuid } from "./pocket-fixture.ts";
import {
	desk,
	guide,
	type SteadyFixture,
	scribe,
	steadyFixture,
} from "./steady-fixture.tsx";
import { card, daysAgo, started } from "./task-column-fixture.ts";
import {
	said,
	settings,
	standingTask,
	type TaskBoard,
	taskHost,
} from "./task-page-fixture.ts";

let f: SteadyFixture;
let server: PocketServer;
const day = new Date().toISOString().slice(0, 10);
const at = (minute: number) =>
	`${day}T00:${String(minute).padStart(2, "0")}:00.000Z`;

/** Closes the page. The store outlives it, so another login takes the messages out of it. */
const leave = async () => {
	await f.reset();
	await f.ready("nobody");
};
beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/note-turn.tsx"),
	]);
});
afterEach(async () => {
	await leave();
	localStorage.clear();
});
afterAll(() => f.close());

const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 2500;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(`never: ${what}: ${JSON.stringify(rows())}`);
		await f.page.act(() => Bun.sleep(5));
	}
};
const settled = () => f.page.act(() => Bun.sleep(60));
const tell = async (...ids: string[]) => {
	await f.page.act(() => {
		for (const listen of [...frameListeners])
			listen({ type: "pocket", ids, acts: true });
	});
	await f.page.act(() => Bun.sleep(220));
};
/** What the conversation shows, in order: the messages by their ids, and the cards by how many. */
const rows = () =>
	[
		...f.page.container.querySelectorAll<HTMLElement>(
			".steady-pane:not([inert]) .messages > :is(.message, .note-turn)",
		),
	].map((row) =>
		row.dataset.notes
			? `${row.dataset.alone ? "alone" : "card"}:${row.querySelectorAll(".note-slot").length}`
			: row.dataset.mid,
	);
const reads = (what: string) => f.reads.filter((path) => path.includes(what));
/** What a knight does during a turn, at a minute. */
const did = (
	minute: number,
	n: number,
	body: string,
	more: Partial<PocketActChange>,
) =>
	Object.assign(server.knight("edit", uuid(n), { body }, more), more, {
		at: at(minute),
	});
const on = { ...settings, app: settings.app && { ...settings.app } };
if (on.app) on.app.pocket = true;

// ── A task's conversation ──

const TASK = "agenttask:chat:Outline";
const inTask = { agent: "scribe", place: TASK };
const say = (
	id: string,
	role: Parameters<typeof said>[1],
	minute: number,
	turnId: string,
) => said(id, role, `Says ${id}`, { at: at(minute), turnId });
/** What the host keeps as the answer of a run that had nothing to say. */
const nothing = (id: string, minute: number, turnId: string) =>
	said(id, "assistant", "", { at: at(minute), turnId });
let board: TaskBoard;
/** While set, a reading of the messages is under way: it says what stood when it was asked for. */
let reading: Promise<void> | undefined;
/** The messages cannot be read. */
let broken: boolean;
interface Opening {
	/** The host has the notebook. */
	pocket?: boolean;
	/** What the address names. */
	key?: string;
	/** What the host says of the campaign it names. */
	record?: object;
}
async function openTask(
	over: Partial<TaskBoard> = {},
	{ pocket = true, key = "chat:Outline", record }: Opening = {},
) {
	board = { tasks: [started("Outline", 1)], ...over };
	reading = undefined;
	broken = false;
	const host = taskHost(board);
	await f.boot({
		path: `/app/tasks/${encodeURIComponent(key)}`,
		rooms: [guide, desk, scribe],
		settings: pocket ? on : settings,
		answer: async (path, query, init) => {
			if (record && path.includes("/campaign-history/")) return record;
			const note = await server.answer(path, query, init);
			if (note) return note;
			const wait = path.endsWith("/history") ? reading : undefined;
			const answer =
				broken && path.endsWith("/history")
					? Response.json({ error: "Bad gateway" }, { status: 502 })
					: await host.answer(path, query, init);
			await wait;
			return answer;
		},
	});
	await f.shown(":is(.turns .message, .campaign-message)");
}
const changed = () => f.page.act(() => tapFrame({ type: "changed" }));

test("in a task's conversation the card stands below the answer of its own turn, also under a later one, and a quiet run is a line", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }, { body: "Tea" }]);
	// Kept after the next turn had answered: only the turn says where it belongs.
	did(9, 1, "Two", { ...inTask, turnId: "t1" });
	did(20, 2, "Green tea", {
		...inTask,
		turnId: "t3",
		reply: null,
		cause: "schedule",
		caller: "Morning",
	});
	await openTask({
		said: {
			"chat:Outline": [
				say("q1", "user", 1, "t1"),
				say("a1", "assistant", 5, "t1"),
				say("q2", "user", 6, "t2"),
				say("a2", "assistant", 8, "t2"),
				say("q3", "handoff", 19, "t3"),
				nothing("a3", 21, "t3"),
			],
		},
	});
	await until(() => rows().length === 7, "both cards");
	expect(rows()).toEqual(["q1", "a1", "card:1", "q2", "a2", "q3", "alone:1"]);
	const alone = (await f.shown("[data-alone]")).textContent;
	expect(alone).toContain("Schedule “Morning”");
	expect(alone).toContain("00:20");
	expect(reads(`place=${encodeURIComponent(TASK)}`)).not.toEqual([]);

	const first = await f.shown(".note-turn .note-pen");
	expect(first.closest(".note-turn")?.textContent).toContain("Two");
	await f.page.click(await f.shown(".note-turn [data-undo]"));
	await until(() => server.notes.get(uuid(1))?.body === "One", "undone");
	expect(rows()).toHaveLength(7);
});

test("two quiet turns of a task are two lines, however close, and one turn is one line, however long", async () => {
	server = pocketServer([{ body: "A" }, { body: "B" }, { body: "C" }]);
	const quiet = { ...inTask, reply: null };
	did(3, 1, "A2", { ...quiet, turnId: "t1" });
	did(4, 2, "B2", { ...quiet, turnId: "t2" });
	did(30, 3, "C2", { ...quiet, turnId: "t2" });
	await openTask({
		said: {
			"chat:Outline": [
				say("q1", "handoff", 1, "t1"),
				nothing("a1", 5, "t1"),
				nothing("a2", 31, "t2"),
			],
		},
	});
	await until(() => rows().length === 3, "both lines");
	expect(rows()).toEqual(["q1", "alone:1", "alone:2"]);
});

test("an answer that is only a file is an answer, and has the card below it", async () => {
	server = pocketServer([{ body: "One" }]);
	did(2, 1, "Two", { ...inTask, turnId: "t1" });
	const file = { id: "f1", name: "stock.csv", size: 12 };
	await openTask({
		said: {
			"chat:Outline": [
				say("q1", "user", 1, "t1"),
				{ ...nothing("a1", 5, "t1"), files: [file] },
			],
		},
	});
	await until(() => rows().length === 3, "the card");
	expect(rows()).toEqual(["q1", "a1", "card:1"]);
});

test("while the knight works in the task its card waits, and it comes in below the answer once that is there", async () => {
	server = pocketServer([{ body: "One" }]);
	const talk = [say("q1", "user", 1, "t1")];
	await openTask({
		cards: [card("Outline", "running")],
		said: { "chat:Outline": talk },
	});
	did(2, 1, "Two", { ...inTask, turnId: "t1" });
	await tell(uuid(1));
	expect(rows()).toEqual(["q1"]);
	talk.push(say("a1", "assistant", 5, "t1"));
	board.cards = [card("Outline", "idle")];
	await changed();
	await until(() => rows().length === 3, "the card");
	expect(rows()).toEqual(["q1", "a1", "card:1"]);
});

/** The messages are read slowly, until the function it returns is called. */
const readSlowly = () => {
	const gate = Promise.withResolvers<void>();
	reading = gate.promise;
	return () => {
		reading = undefined;
		gate.resolve();
	};
};

for (const [how, status] of [
	["gave an answer", "idle"],
	["failed", "blocked"],
	["was stopped", "idle"],
	["ended while the messages cannot be read", "idle"],
] as const)
	test(`a turn of a task that ${how} is no line before that is known, and what it is then it stays`, async () => {
		server = pocketServer([{ body: "One" }]);
		const talk = [say("q1", "user", 1, "t1")];
		await openTask({
			cards: [card("Outline", "running")],
			said: { "chat:Outline": talk },
		});
		did(2, 1, "Two", { ...inTask, turnId: "t1" });
		await tell(uuid(1));
		const arrive = readSlowly();
		const answered = how === "gave an answer";
		if (answered) talk.push(say("a1", "assistant", 5, "t1"));
		broken = how.includes("cannot");
		board.cards = [card("Outline", status)];
		await changed();
		await settled();
		expect(rows()).toEqual(["q1"]);
		arrive();
		const after = answered ? ["q1", "a1", "card:1"] : ["q1", "alone:1"];
		await until(() => rows().length === after.length, "what it was");
		expect(rows()).toEqual(after);
		await changed();
		await settled();
		expect(rows()).toEqual(after);
	});

test("a turn of a task that the page did not see run has its messages read before its card is drawn", async () => {
	server = pocketServer([{ body: "One" }]);
	const talk = [say("q1", "user", 1, "t1")];
	await openTask({ said: { "chat:Outline": talk } });
	const arrive = readSlowly();
	talk.push(say("a1", "assistant", 5, "t1"));
	did(2, 1, "Two", { ...inTask, turnId: "t1" });
	await tell(uuid(1));
	expect(rows()).toEqual(["q1"]);
	arrive();
	await until(() => rows().length === 3, "the card");
	expect(rows()).toEqual(["q1", "a1", "card:1"]);
});

test("a campaign's own page has the cards as the task's conversation has them, and no empty answer", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }, { body: "Tea" }]);
	const there = { agent: "scribe", place: "agenttask:talk-1" };
	did(3, 1, "Two", { ...there, turnId: "t1" });
	did(20, 2, "Green tea", { ...there, turnId: "t2", reply: null });
	const weekly = standingTask("Weekly");
	const sessions = weekly.sessions.map((one) => ({
		...one,
		conversationId: "talk-1",
	}));
	await openTask(
		{
			tasks: [{ ...weekly, sessions }],
			said: {
				"talk-1": [
					say("q1", "user", 1, "t1"),
					say("a1", "assistant", 5, "t1"),
					say("q2", "handoff", 19, "t2"),
					nothing("a2", 21, "t2"),
				],
			},
		},
		{
			key: campaignKey("Weekly", "talk-1"),
			record: {
				...sessions[0],
				startedAt: daysAgo(2),
				number: 1,
				total: 1,
				closed: false,
				preview: "",
			},
		},
	);
	const drawn = () =>
		[
			...f.page.container.querySelectorAll<HTMLElement>(
				".campaign-thread :is(.campaign-message, .note-turn)",
			),
		].map((row) =>
			row.dataset.notes
				? row.dataset.alone
					? "alone"
					: "card"
				: (row.textContent.match(/Says (\w+)/)?.[1] ?? "empty"),
		);
	await f.page.act(() => Bun.sleep(300));
	expect(drawn()).toEqual(["q1", "a1", "card", "q2", "alone"]);
	await f.page.click(await f.shown(".campaign-thread [data-undo]"));
	await until(() => server.notes.get(uuid(1))?.body === "One", "undone");
	expect(drawn()).toHaveLength(5);
});

test("a card whose turn is further back comes with the older messages of the task", async () => {
	server = pocketServer([{ body: "One" }]);
	did(1, 1, "Two", { ...inTask, turnId: "t0" });
	const talk = Array.from({ length: 40 }, (_, n) =>
		say(`m${n}`, n % 2 ? "assistant" : "user", n, `t${Math.floor(n / 2)}`),
	);
	await openTask({ said: { "chat:Outline": talk } });
	await settled();
	expect(f.find(".turns .note-turn")).toBeNull();
	await f.page.click(await f.shown(".turns .older"));
	await until(() => rows().includes("card:1"), "the older card");
	expect(rows().slice(0, 4)).toEqual(["m0", "m1", "card:1", "m2"]);
});

test("another login and a host without the notebook have no card in a task's conversation", async () => {
	server = pocketServer([{ body: "Private" }]);
	did(2, 1, "Private too", { ...inTask, turnId: "t1" });
	const talk = {
		"chat:Outline": [
			say("q1", "user", 1, "t1"),
			say("a1", "assistant", 5, "t1"),
		],
	};
	await openTask({ said: talk }, { pocket: false });
	await settled();
	expect(rows()).toEqual(["q1", "a1"]);
	expect(reads("api/pocket")).toEqual([]);
	await leave();
	await openTask({ said: talk });
	await until(() => rows().length === 3, "his own");
	server.down = true;
	await f.ready("someone else");
	await settled();
	expect(f.page.container.textContent).not.toContain("Private");
	expect(f.find(".note-turn")).toBeNull();
});

// ── Discord ──

const post = (
	id: number,
	kind: "owner" | "agent",
	room = guide,
): RoomMessage => ({
	id,
	room: room.key,
	kind,
	...(kind === "agent" && { agent: room.name }),
	author: kind === "agent" ? room.displayName : "owner",
	text: `Says ${id}`,
	files: [],
	at: at(id),
});
const away = { agent: "guide", place: null };
async function openRoom({ room = guide, more = false, first = 1 } = {}) {
	await f.boot({
		path:
			room === guide ? "/app/" : `/app/room/${encodeURIComponent(room.key)}`,
		settings: on,
		answer: (path, query, init) =>
			path === `api/rooms/${encodeURIComponent(room.key)}/messages`
				? query.has("before")
					? { messages: [post(1, "owner")], more: false, cards: [] }
					: {
							messages: [post(first, "owner", room), post(9, "agent", room)],
							more,
							cards: [],
						}
				: server.answer(path, query, init),
	});
	await f.shown(".message", "Says 9");
}

test("a turn on Discord is a line of its own in the coordinator's conversation, never below an answer there", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }, { body: "Tea" }]);
	did(4, 1, "Two", { ...away, surface: "discord" });
	did(20, 2, "Green tea", { ...away, surface: "discord", reply: null });
	await openRoom();
	await until(() => rows().length === 4, "both lines");
	expect(rows()).toEqual(["1", "alone:1", "9", "alone:1"]);
	const line = await f.shown("[data-alone] .note-by");
	expect(line.textContent).toBe("The guideDiscord00:04");
	expect(line.querySelector(".av-host")).toBeTruthy();
	expect((await f.shown("[data-alone]")).textContent).toContain("Two");
});

test("a turn elsewhere, which the web does not show, has the same line without a cause", async () => {
	server = pocketServer([{ body: "One" }]);
	did(4, 1, "Two", { ...away, agent: "scribe", surface: "agenttask" });
	await openRoom();
	const line = await f.shown("[data-alone] .note-by");
	expect(line.textContent).toBe("Blue pencil00:04");
	expect(rows()).toEqual(["1", "alone:1", "9"]);
});

test("only the coordinator's conversation asks for what was done elsewhere, and what is older than its messages waits for them", async () => {
	server = pocketServer([{ body: "One" }]);
	did(4, 1, "Two", { ...away, surface: "discord" });
	await openRoom({ room: scribe });
	await settled();
	expect(reads("place=main")).toEqual([]);
	expect(rows()).toEqual(["1", "9"]);
	await leave();
	await openRoom({ more: true, first: 7 });
	await until(() => reads("place=main").length > 0, "asked");
	await settled();
	expect(rows()).toEqual(["7", "9"]);
	await f.page.click(await f.shown("button.older"));
	await until(() => rows().length === 4, "the older line");
	expect(rows()).toEqual(["1", "alone:1", "7", "9"]);
});

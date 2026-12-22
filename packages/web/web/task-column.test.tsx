import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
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
	card,
	daysAgo,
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
afterEach(() => f.reset());
afterAll(() => f.close());

const SECTIONS = '.work-scroll[data-view="sections"]';
const FOUND = '.work-scroll[data-view="found"]';
const PAST = ".column-past";
const text = (node: Element | null | undefined) => node?.textContent ?? "";
const title = (row: Element) => text(row.querySelector("strong"));

/** The lists top to bottom: each heading with the titles of the rows under it. */
function outline(selector = SECTIONS) {
	const groups: string[][] = [];
	for (const node of f.find(selector)?.querySelectorAll("h2, .task-row") ?? [])
		if (node.matches("h2")) groups.push([text(node.firstChild as Element)]);
		else (groups.at(-1) ?? groups[groups.push([]) - 1])?.push(title(node));
	return groups;
}
const rows = (selector: string) =>
	[...(f.find(selector)?.querySelectorAll(".task-row") ?? [])].map(title);
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(`${what}: ${text(f.find(".task-index")).slice(0, 400)}`);
		await f.page.act(() => Bun.sleep(10));
	}
};
const boot = (board: Board, options: { width?: number; path?: string } = {}) =>
	f.boot({
		path: "/app/tasks",
		width: 390,
		rooms: [guide, desk, ...(board.sources ?? []).filter(listed).map(roomOf)],
		answer: answering(board),
		...options,
	});
const listed = (entry: { room: string; current: boolean }) =>
	entry.current && ![guide.key, desk.key].includes(entry.room);
const changed = () => f.page.act(() => tapFrame({ type: "changed" }));
const openPast = async () => {
	await f.page.click(await f.shown(".column-past-row"));
	await f.shown(`${PAST} .task-row`);
};
const more = async () => f.page.click(await f.shown(`${PAST} .column-more`));

const full = (): Board => ({
	tasks: [
		started("Pick a store", 2),
		aTask("Weekly digest", 3, {
			standingPending: true,
			standingDecision: true,
		}),
		started("Outline", 1, { progress: "Sorting the **second** chapter" }),
		started("Photo layouts", 4),
		aTask("Receipts", 5, { assignee: null }),
		aTask("Monthly sums", 6, { standingPending: true }),
		aTask("Daily brief", 7, {
			standing: true,
			nextRun: "2026-12-23T07:30:00Z",
		}),
		started("Old notes", 1, { status: "completed" }),
	],
	cards: [card("Pick a store", "waiting"), card("Outline", "running")],
	sources: [
		talk("guide", "The guide", 0),
		talk("desk", "Desk", 0),
		talk("quill", "Quill", 1, { unread: 2 }),
		talk("keeper", "Keeper", 40, { schedules: [schedule], unread: 1 }),
		talk("mason", "Mason", 0.5),
		talk("cook", "Cook", 31),
		talk("nurse", "Nurse", 1, { hidden: true }),
		talk("quill", "Quill", 9, { current: false, readOnly: true }),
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
			schedules: [schedule],
		},
		{
			room: guide.key,
			generation: "e".repeat(64),
			kind: "agent",
			name: "guide",
			displayName: "The guide",
			helper: false,
			readOnly: true,
			schedules: [schedule],
		},
	],
});
const ask = (room: string) =>
	f.page.act(() =>
		store.dispatch({
			type: "prompt",
			room,
			prompt: {
				id: "ask-1",
				kind: "ask",
				title: "Which stone?",
				question: "Which stone?",
				options: [],
				multi: false,
				allowOther: true,
			},
		}),
	);

test("each row stands once, in the first section that fits it, and a fixed entry never does", async () => {
	await boot(full());
	await f.shown(".task-row", "Quill");
	await ask("app:agent.mason");
	expect(outline()).toEqual([
		["Needs you", "Mason", "Pick a store", "Weekly digest"],
		["In progress", "Outline", "Photo layouts"],
		["Set aside", "Receipts", "Monthly sums"],
		["Standing tasks", "Daily brief", "Keeper", "Pilot"],
		["Recent conversations", "Quill"],
	]);
	// The room holds the card, so the row goes to the room and not to its stored messages.
	await f.page.click(await f.shown(".task-row", "Mason"));
	expect(window.location.pathname).toBe("/app/room/app%3Aagent.mason");
});

test("a row says who and how it stands, in one line, with its time and what is unread", async () => {
	await boot(full());
	const line = async (name: string) =>
		text((await f.shown(".task-row", name)).querySelector("small"));
	expect(await line("Pick a store")).toBe(
		"Blue pencil · Waiting for your answer",
	);
	expect(await line("Weekly digest")).toBe("Blue pencil · Your decision");
	expect(await line("Monthly sums")).toBe(
		"Blue pencil · Standing request pending",
	);
	expect(await line("Outline")).toBe(
		"Blue pencil · Sorting the second chapter",
	);
	expect(await line("Photo layouts")).toBe(
		"Blue pencil · Idle · Last word of Photo layouts",
	);
	expect(await line("Receipts")).toBe("Unassigned");
	expect(await line("Daily brief")).toStartWith("Blue pencil · next ");
	expect(await line("Quill")).toBe("Last word of Quill");
	const waiting = await f.shown(".task-row", "Pick a store");
	expect(waiting.dataset.tone).toBe("waiting");
	const running = await f.shown(".task-row", "Outline");
	expect(!!running.querySelector("[data-live]")).toBe(true);
	expect(!!waiting.querySelector("[data-live]")).toBe(false);
	const quill = await f.shown(".task-row", "Quill");
	expect(text(quill.querySelector("time"))).toBe("Yesterday");
	await until(
		() => text(quill.querySelector(".work-unread")) === "2",
		"unread",
	);
});

test("a card of a fixed entry waits behind a button, for the entry has no row", async () => {
	await boot(full());
	await f.shown(".task-row", "Quill");
	await ask(desk.key);
	const waiting = await f.shown(`${SECTIONS} .waiting-button`);
	expect(text(waiting)).toContain("1 card to approve");
	expect(outline()[0]).toEqual(["Needs you", "Pick a store", "Weekly digest"]);
	expect(rows(SECTIONS)).not.toContain("Desk");
	await f.page.click(waiting);
	await f.page.act(() => Bun.sleep(20));
	expect(window.location.pathname).toBe("/app/room/app%3Aagent.desk");
});

test("a link to a conversation of a finished task opens it, though the column reads open tasks only", async () => {
	await boot(
		{
			...full(),
			page: 3,
		},
		{ path: "/app/tasks/chat%3AOld%20notes" },
	);
	expect(text(await f.shown(".page-lead"))).toContain("Old notes");
});

test("a list that cannot be read says so and keeps the rows it had", async () => {
	const board = full();
	const answer = answering(board);
	let broken = false;
	await f.boot({
		path: "/app/tasks",
		width: 390,
		rooms: [guide, desk],
		answer: (path, query) =>
			broken && path === "api/tasks/sources"
				? Response.json({}, { status: 500 })
				: answer(path, query),
	});
	await f.shown(".task-row", "Quill");
	const before = rows(SECTIONS);
	broken = true;
	await changed();
	const alert = await f.shown(".task-column [role=alert]");
	expect(rows(SECTIONS)).toEqual(before);
	broken = false;
	await f.page.click(alert.querySelector("button"));
	await until(() => !f.find(".task-column [role=alert]"), "the alert goes");
	expect(rows(SECTIONS)).toEqual(before);
});

test("without anything to list there is a short line and a way to a new task", async () => {
	await boot({ sources: [talk("cook", "Cook", 31)] });
	const empty = await f.shown(".column-empty");
	expect(outline()).toEqual([]);
	expect(text(empty)).toContain("Nothing on the list yet.");
	await f.page.click(empty.querySelector("button"));
	await f.shown("dialog[open]");
});

test("the column reads every page its sections need before it draws, and offers no button for more", async () => {
	const board: Board = {
		page: 2,
		tasks: Array.from({ length: 7 }, (_, i) => aTask(`Task ${i}`, i + 1)),
		sources: Array.from({ length: 5 }, (_, i) =>
			talk(`hand${i}`, `Hand ${i}`, i + 1),
		),
	};
	const last = Promise.withResolvers<void>();
	const answer = answering(board);
	await f.boot({
		path: "/app/tasks",
		width: 390,
		rooms: [guide, desk],
		answer: async (path, query) => {
			if (path === "api/tasks/sources" && query.get("cursor") === "4")
				await last.promise;
			return answer(path, query);
		},
	});
	await until(
		() => f.reads.some((read) => /sources.*cursor=4/.test(read)),
		"the last page",
	);
	expect(rows(SECTIONS)).toEqual([]);
	await f.page.act(() => last.resolve());
	await f.shown(".task-row", "Hand 4");
	expect(rows(SECTIONS)).toHaveLength(12);
	expect(text(f.find(".task-index"))).not.toContain("Load more");
	// Older segments and finished tasks are not read before someone asks for them.
	// (The store still names the last test's rooms until this one's are here, which mounts another shell.)
	const start = f.reads.findIndex((read) => read.includes("status=open"));
	const lists = f.reads
		.slice(start)
		.filter((read) => /^api\/(tasks(\/sources)?\?|archive)/.test(read));
	expect(lists.length).toBeGreaterThan(3);
	expect(
		lists.filter((read) => !/status=open|sources\?.*current=1/.test(read)),
	).toEqual([]);
});

test("the past is a layer of its own: one heading, newest first, and more rows at each press", async () => {
	const board: Board = {
		...full(),
		archive: Array.from({ length: 30 }, (_, i) =>
			filed(`gone${i}`, `Gone ${i}`, 50 + i),
		),
	};
	board.tasks?.push(
		...Array.from({ length: 40 }, (_, i) =>
			aTask(`Done ${i}`, 10 + i, { status: i % 2 ? "completed" : "archived" }),
		),
	);
	await boot(board);
	await f.shown(".task-row", "Quill");
	await openPast();
	expect(f.page.container.querySelectorAll(`${PAST} h1`)).toHaveLength(1);
	expect(text(await f.shown(`${PAST} h1`))).toBe("Past and archived");
	expect((await f.shown(PAST)).querySelectorAll("h2")).toHaveLength(0);
	const first = rows(PAST);
	// A hidden conversation and an earlier segment are here; what the sections hold is not.
	expect(first.slice(0, 4)).toEqual(["Old notes", "Nurse", "Quill", "Done 0"]);
	expect(first).toContain("Cook");
	for (const held of ["Photo layouts", "Keeper", "Mason", "The guide"])
		expect(first).not.toContain(held);
	await more();
	await until(() => rows(PAST).length > first.length, "more rows");
	const second = rows(PAST);
	expect(second.slice(0, first.length)).toEqual(first);
	while (f.find(`${PAST} .column-more`)) await more();
	const all = rows(PAST);
	expect(all.at(-1)).toBe("Gone 29");
	expect(new Set(all).size).toBe(all.length);
	expect(all).toHaveLength(4 + 40 + 30);
	await f.page.click(
		await f.shown(`${PAST} button[aria-label="Back to tasks"]`),
	);
	await f.shown(".task-row", "Photo layouts");
});

test("a record opened from the past comes back to it; another root comes back to the sections", async () => {
	await boot(full());
	await f.shown(".task-row", "Quill");
	await openPast();
	const layer = await f.shown(`${PAST} .work-scroll`);
	layer.scrollTop = 40;
	await f.page.click(await f.shown(`${PAST} .task-row`, "Old notes"));
	expect(window.location.pathname).toBe("/app/tasks/chat%3AOld%20notes");
	await f.shown(".task-detail");
	await f.go("tasks");
	expect((await f.shown(`${PAST} .work-scroll`)) === layer).toBe(true);
	expect(layer.scrollTop).toBe(40);
	await f.go("");
	await f.shown(".room");
	await f.go("tasks");
	await f.shown(`${SECTIONS} .task-row`, "Quill");
	expect(f.find(PAST)?.closest("[inert]") !== null).toBe(true);
});

test("on a wide screen a move to another conversation leaves the past", async () => {
	await boot(full(), { width: 1440, path: "/app/" });
	await f.shown(".task-row", "Quill");
	await openPast();
	await f.page.click(await f.shown(`${PAST} .task-row`, "Old notes"));
	await f.shown(`${PAST} .task-row[aria-current]`, "Old notes");
	await f.go("room", "app:agent.quill");
	await f.shown(`${SECTIONS} .task-row[aria-current]`, "Quill");
});

test("a search covers both layers, says which are past, and clears to the same place", async () => {
	const board = full();
	board.archive = [filed("gone", "Gone quill", 60)];
	await boot(board);
	const list = await f.shown(SECTIONS);
	await f.shown(".task-row", "Quill");
	list.scrollTop = 77;
	await f.type(".task-index input", "quill");
	await f.shown(`${FOUND} .task-row`, "Gone quill");
	expect(rows(FOUND)).toEqual(["Quill", "Quill", "Gone quill"]);
	const past = [...(f.find(FOUND)?.querySelectorAll(".task-row") ?? [])].map(
		(row) => text(row.querySelector(".row-past")),
	);
	expect(past).toEqual(["", "Past", "Past"]);
	expect(text(f.find(FOUND))).toContain("3 results");
	// The count stands there while there is more to read, so its line moves no row when all of it is.
	board.page = 1;
	const count = f.find(`${FOUND} [role=status]`);
	await changed();
	await until(() => text(count).startsWith("3 results"), "all pages");
	expect(f.find(`${FOUND} [role=status]`) === count).toBe(true);
	board.page = 25;
	// The entry's own name finds nothing; what was said in it does.
	await f.type(".task-index input", "word of the guide");
	await until(() => rows(FOUND).join() === "The guide", "a hit in an entry");
	await f.type(".task-index input", "zebra");
	await until(() => text(f.find(FOUND)).includes("No matching tasks."), "none");
	await f.type(".task-index input", "");
	expect((await f.shown(SECTIONS)) === list).toBe(true);
	expect(list.scrollTop).toBe(77);
});

test("new data moves rows in place: nothing shown goes and comes back", async () => {
	const board = full();
	await boot(board, { width: 1440, path: "/app/" });
	const quill = await f.shown(".task-row", "Quill");
	const taken: string[] = [];
	const watch = new MutationObserver((records) => {
		for (const { removedNodes } of records)
			for (const node of removedNodes)
				if (node instanceof Element && node.matches(".task-row"))
					taken.push(title(node));
	});
	watch.observe(f.page.container, { childList: true, subtree: true });
	board.cards = [card("Pick a store", "waiting"), card("Outline", "waiting")];
	board.tasks?.unshift(aTask("Just made", 0));
	await changed();
	await until(() => outline()[0]?.includes("Outline") === true, "moved");
	expect(outline()[2]).toEqual([
		"Set aside",
		"Just made",
		"Receipts",
		"Monthly sums",
	]);
	expect(rows(SECTIONS).filter((name) => name === "Outline")).toHaveLength(1);
	expect((await f.shown(".task-row", "Quill")) === quill).toBe(true);
	watch.disconnect();
	expect(taken.filter((name) => name !== "Outline")).toEqual([]);
});

test("while access is checked again the column keeps its size and says nothing", async () => {
	const board = full();
	const answer = answering(board);
	let gate: Promise<void> | undefined;
	await f.boot({
		path: "/app/tasks",
		width: 390,
		rooms: [guide, desk, ...(board.sources ?? []).filter(listed).map(roomOf)],
		answer: async (path, query) => {
			await gate;
			return answer(path, query);
		},
	});
	const list = await f.shown(SECTIONS);
	await f.shown(".task-row", "Quill");
	const count = rows(SECTIONS).length;
	const headings = outline().length;
	list.scrollTop = 60;
	const access = Promise.withResolvers<void>();
	gate = access.promise;
	await f.page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
	const held = () => {
		// Nothing another connection was allowed to read is in the page.
		expect(rows(SECTIONS)).toEqual([]);
		expect(text(f.find(".task-index"))).not.toContain("Pick a store");
		expect(list.querySelectorAll(".row-hold")).toHaveLength(count);
		expect(list.querySelectorAll(".head-hold")).toHaveLength(headings);
		expect(text(list)).toBe("Past and archived");
		expect(list.isConnected && list.scrollTop).toBe(60);
	};
	held();
	await f.ready();
	held();
	await f.page.act(() => access.resolve());
	await f.shown(".task-row", "Quill");
	expect(rows(SECTIONS)).toHaveLength(count);
	expect(list.scrollTop).toBe(60);
	expect(list.querySelectorAll(".row-hold")).toHaveLength(0);
});

test("a conversation read from the column is read", async () => {
	const rects = HTMLElement.prototype.getBoundingClientRect;
	HTMLElement.prototype.getBoundingClientRect = () =>
		new DOMRect(0, 0, 300, 50);
	try {
		const board = full();
		const quill = board.sources?.find((one) => one.name === "quill");
		if (!quill) throw new Error("no quill");
		const answer = answering(board);
		await f.boot({
			path: "/app/tasks",
			width: 390,
			rooms: [guide, desk, roomOf(quill)],
			answer: (path, query) =>
				path === `api/tasks/sources/${encodeURIComponent(quill.room)}`
					? {
							...quill,
							messages: [
								{
									id: quill.message,
									room: quill.room,
									kind: "agent",
									agent: "quill",
									author: "Quill",
									text: quill.preview,
									at: daysAgo(1),
									files: [],
								},
							],
							more: false,
							newer: false,
						}
					: answer(path, query),
		});
		await f.page.click(await f.shown(".task-row", "Quill"));
		await f.shown(".work-detail .message");
		await f.page.act(() => Bun.sleep(40));
		expect(f.sent).toContainEqual({
			type: "read",
			room: quill.room,
			upTo: quill.message,
		});
	} finally {
		HTMLElement.prototype.getBoundingClientRect = rects;
	}
});

test("a task nobody has started names its knight, not a rule", async () => {
	await boot({ tasks: [aTask("Fold the maps", 1)] });
	await f.page.click(await f.shown(".task-row", "Fold the maps"));
	const lead = await f.shown(".page-lead", "Blue pencil · Not started");
	expect(text(lead)).toContain("Fold the maps");
	expect(text(await f.shown(".task-detail"))).not.toContain("Rule:");
});

// A phone that sleeps while a knight works ends the connection, and every answer that is waited for
// with it. What the host had by then is no trouble: a message it has leaves the box once it is read
// in the conversation, and a turn that goes on is no failure.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { store } from "./lib/app-store.ts";
import { campaignKey } from "./lib/campaign-link.ts";
import { onBoard } from "./on-board-fixture.ts";
import { type SteadyFixture, steadyFixture } from "./steady-fixture.tsx";
import { card, daysAgo, started } from "./task-column-fixture.ts";
import { said, standingTask, type TaskBoard } from "./task-page-fixture.ts";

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
const LEAD = `${PAGE} .page-lead`;
const SHEET = "dialog[open] .new-task";
const BOX = `${PAGE} .composer textarea`;
const { text, settle, until, press, words, changed, open, boot, lost } =
	onBoard(() => f);
const notes = () =>
	[...f.page.container.querySelectorAll(`${PAGE} [role="alert"]`)]
		.map(text)
		.filter((one) => one.includes("before trying again"));
const mine = (what: string) =>
	[
		...f.page.container.querySelectorAll(`${PAGE} .turns .message[data-mine]`),
	].filter((one) => text(one).includes(what)).length;

/** A host whose turn goes on for as long as the test holds it; `keep` is when it has the words. */
async function working(keep: "before" | "meanwhile" | "never") {
	const turn = Promise.withResolvers<void>();
	const lines = [said("a", "assistant", "Did it")];
	const board: TaskBoard = {
		tasks: [started("Outline", 1), started("Letters", 2)],
		said: { "chat:Outline": lines },
	};
	const has = (what: string) => {
		board.said = {
			...board.said,
			"chat:Outline": [...lines, said("new", "user", what)],
		};
		board.cards = [card("Outline", "running")];
	};
	board.write = (path, body) => {
		if (!path.endsWith("/send")) return;
		if (keep === "before") has(String(body.text));
		return turn.promise.then(() => lost());
	};
	const host = await boot(board);
	await open("chat:Outline");
	await f.type(BOX, "Fold the maps");
	await press(`${PAGE} .composer-send`);
	await until(() => host.posted("/send").length, "sent");
	if (keep === "before") {
		await changed();
		await until(() => mine("Fold the maps") === 1, "shown");
	}
	/** The phone sleeps, and wakes. */
	const sleep = async () => {
		await f.page.act(() =>
			store.dispatch({ type: "connection", status: "reconnecting" }),
		);
		await f.page.act(() => turn.resolve());
		await settle();
		if (keep === "meanwhile") has("Fold the maps");
		await f.ready();
		await settle();
	};
	return { board, host, sleep, has };
}

for (const keep of ["before", "meanwhile"] as const)
	test(`a message the host had ${keep === "before" ? "before the connection went" : "when it was back"} leaves the box, and nothing is said over it`, async () => {
		const { host, sleep } = await working(keep);
		await sleep();
		await until(() => mine("Fold the maps") === 1, "shown");
		expect(await words(BOX)).toBe("");
		expect(notes()).toEqual([]);
		await open("chat:Letters");
		await open("chat:Outline");
		expect(notes()).toEqual([]);
		expect(await words(BOX)).toBe("");
		expect(host.posted("/send")).toHaveLength(1);
	});

test("a message the host did not get before the connection went is in the box with one note", async () => {
	const { sleep, has } = await working("never");
	await sleep();
	expect(await words(BOX)).toBe("Fold the maps");
	expect(notes()).toHaveLength(1);
	// It had it after all, and only told so later.
	has("Fold the maps");
	await changed();
	await until(() => mine("Fold the maps") === 1, "shown");
	expect(await words(BOX)).toBe("");
	expect(notes()).toEqual([]);
});

test("words changed in the box since are another message, and stay", async () => {
	const { sleep, has } = await working("never");
	await sleep();
	await f.type(BOX, "Fold the maps by county");
	has("Fold the maps");
	await changed();
	await until(() => mine("Fold the maps") === 1, "shown");
	expect(await words(BOX)).toBe("Fold the maps by county");
});

for (const stays of [true, false])
	test(`a start whose knight still works says nothing after a reconnect where the person ${stays ? "stayed" : "left"}`, async () => {
		const turn = Promise.withResolvers<void>();
		const board: TaskBoard = { tasks: [started("Outline", 1)] };
		board.write = (path) => {
			if (!path.endsWith("/start")) return;
			board.cards = [card("made1", "running")];
			return turn.promise.then(() => lost());
		};
		const host = await boot(board);
		await press(".task-blank");
		await f.type(`${SHEET} input`, "Sort the maps");
		await press(`${SHEET} button`, "Blue pencil");
		await press(`${SHEET} button`, "Start");
		await until(() => host.posted("/start").length, "started");
		await f.shown(LEAD, "Sort the maps");
		const { pathname } = window.location;
		if (!stays) await f.go("tasks", "chat:Outline");
		await f.page.act(() =>
			store.dispatch({ type: "connection", status: "reconnecting" }),
		);
		await f.page.act(() => turn.resolve());
		await f.ready();
		await settle();
		if (!stays)
			await f.go("tasks", decodeURIComponent(pathname.split("/").at(-1) ?? ""));
		await f.shown(LEAD, "Sort the maps");
		await settle();
		expect(notes()).toEqual([]);
	});

test("a stop that a reconnect cut off is told", async () => {
	const answer = Promise.withResolvers<void>();
	const board: TaskBoard = {
		tasks: [started("Outline", 1)],
		said: { "chat:Outline": [said("a", "assistant", "Did it")] },
		cards: [{ ...card("Outline", "running"), requestId: "turn-1" }],
	};
	board.write = (path) =>
		path.endsWith("/stop") ? answer.promise.then(() => lost()) : undefined;
	const host = await boot(board);
	await open("chat:Outline");
	await press(`${PAGE} button`, "Stop");
	await until(() => host.posted("/stop").length, "asked to stop");
	await f.page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
	await f.page.act(() => answer.resolve());
	await f.ready();
	await settle();
	expect(notes()).toHaveLength(1);
});

test("a second new task waits for the first to be made, and nothing is said of it", async () => {
	const answer = Promise.withResolvers<void>();
	const board: TaskBoard = { tasks: [started("Outline", 1)] };
	board.write = (path) =>
		path === "api/tasks" ? answer.promise.then(() => lost()) : undefined;
	const host = await boot(board);
	await press(".task-blank");
	await f.type(`${SHEET} input`, "Sort the maps");
	await press(`${SHEET} button`, "Keep for later");
	await until(() => host.posted("api/tasks").length, "sent");
	await f.go("tasks", "chat:Outline");
	await f.go("tasks");
	await press(".task-blank");
	const keep = await f.shown(`${SHEET} button`, "Keep for later");
	expect((keep as HTMLButtonElement).disabled).toBe(true);
	await f.page.act(() => answer.resolve());
	await settle();
	expect((keep as HTMLButtonElement).disabled).toBe(false);
	expect(host.posted("api/tasks")).toHaveLength(1);
});

/** Sends into the running campaign of "Weekly" from the campaign's own page. */
async function intoCampaign(end: "524" | "failed" | "refused") {
	const [first] = standingTask("Weekly").sessions;
	if (!first) throw new Error("no campaign");
	const link = { ...first, conversationId: "talk-1" };
	const at = { conversationId: link.conversationId };
	const lines = [said("a", "assistant", "Did it")];
	const board: TaskBoard = {
		tasks: [{ ...standingTask("Weekly"), sessions: [link] }],
		said: { "talk-1": lines },
	};
	const fail = () => {
		board.cards = [{ ...card("Weekly", "blocked"), ...at, revision: 2 }];
	};
	board.write = (path, body) => {
		if (!path.endsWith("/send")) return;
		if (end === "refused") return lost(500);
		board.said = {
			"talk-1": [...lines, said("new", "user", String(body.text))],
		};
		if (end === "524") {
			board.cards = [{ ...card("Weekly", "running"), ...at }];
			return lost(524);
		}
		fail();
		return { version: 1, session: link, status: "failed" };
	};
	const record = {
		...link,
		startedAt: daysAgo(2),
		number: 1,
		total: 1,
		closed: false,
		preview: "",
	};
	const host = await boot(board, {
		answer: (path) =>
			path === "api/tasks/Weekly/campaign-history/talk-1" ? record : undefined,
	});
	await f.go("tasks", campaignKey("Weekly", "talk-1"));
	await f.shown(`${PAGE} .campaign-message`, "Did it");
	await f.type(FIELD, "Skip the north");
	await press(`${PAGE} .task-composer [type="submit"]`);
	await until(() => host.posted("/send").length, "sent");
	await settle();
	return { fail };
}
const FIELD = `${PAGE} .task-composer textarea`;
const ENDED = "ended with an error";

test("a turn that outlasts the proxy and then fails says so on its campaign's own page", async () => {
	const { fail } = await intoCampaign("524");
	await f.shown(`${PAGE} .campaign-message`, "Skip the north");
	expect(notes()).toEqual([]);
	fail();
	await changed();
	await f.shown(`${PAGE} .campaign-thread [role="alert"]`, ENDED);
	expect(await words(FIELD)).toBe("");
});

test("a turn that fails at once on a campaign's own page, which cannot try it again, gives the words back", async () => {
	await intoCampaign("failed");
	await changed();
	await f.shown(`${PAGE} .campaign-thread [role="alert"]`, ENDED);
	expect(await words(FIELD)).toBe("Skip the north");
});

test("words that are back on a campaign's own page have one note, until they are changed", async () => {
	await intoCampaign("refused");
	expect(await words(FIELD)).toBe("Skip the north");
	expect(notes()).toHaveLength(1);
	await f.type(FIELD, "Skip the north, please");
	await settle();
	expect(notes()).toEqual([]);
});

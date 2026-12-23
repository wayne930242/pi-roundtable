// Where a campaign's page stands: at a request that waits for the person, where they left it, or at its
// end, also when the cards of the notes and the requests come in later than the messages.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { StandingRequestView } from "../src/api-types.ts";
import { campaignKey } from "./lib/campaign-link.ts";
import { frameListeners } from "./lib/frame-taps.ts";
import { type PocketServer, pocketServer, uuid } from "./pocket-fixture.ts";
import {
	desk,
	guide,
	type SteadyFixture,
	scribe,
	steadyFixture,
} from "./steady-fixture.tsx";
import { daysAgo, started } from "./task-column-fixture.ts";
import {
	said,
	settings,
	standingRequest,
	taskHost,
} from "./task-page-fixture.ts";

const BOX = ".campaign-thread .task-content";
/** What the page is made of, and how tall each is in a view of 400 pixels. */
const TALL = [
	[".standing-request", 300],
	[".campaign-message", 100],
	[".note-turn", 200],
] as const;
const VIEW = 400;

let f: SteadyFixture;
let server: PocketServer;
let restoreLayout: () => void;
const tops = new WeakMap<Element, number>();
const rowsOf = (box: Element) =>
	[...box.querySelectorAll<HTMLElement>(TALL.map(([what]) => what).join())].map(
		(node) => ({
			node,
			tall: TALL.find(([what]) => node.matches(what))?.[1] ?? 0,
		}),
	);
const heightOf = (box: Element) =>
	rowsOf(box).reduce((sum, { tall }) => sum + tall, 0);
const topIn = (box: Element) =>
	Math.max(0, Math.min(tops.get(box) ?? 0, heightOf(box) - VIEW));

/** happy-dom lays nothing out, so the page's scroller and its rows get their places here. */
function layOut(): () => void {
	const proto = HTMLElement.prototype;
	const own = (name: string) => Object.getOwnPropertyDescriptor(proto, name);
	const names = [
		"scrollHeight",
		"clientHeight",
		"scrollTop",
		"getBoundingClientRect",
	];
	const before = names.map((name) => [name, own(name)] as const);
	const put = (name: string, value: PropertyDescriptor) =>
		Object.defineProperty(proto, name, { configurable: true, ...value });
	put("scrollHeight", {
		get(this: HTMLElement) {
			return this.matches(BOX) ? heightOf(this) : 0;
		},
	});
	put("clientHeight", {
		get(this: HTMLElement) {
			return this.matches(BOX) ? VIEW : 0;
		},
	});
	put("scrollTop", {
		get(this: HTMLElement) {
			return this.matches(BOX) ? topIn(this) : (tops.get(this) ?? 0);
		},
		set(this: HTMLElement, value: number) {
			tops.set(this, value);
			// A browser keeps no place past the end.
			if (this.matches(BOX)) tops.set(this, topIn(this));
		},
	});
	put("getBoundingClientRect", {
		value(this: HTMLElement) {
			const box = this.closest(BOX);
			if (!box || box === this) return new DOMRect(0, 0, 400, box ? VIEW : 0);
			let y = -topIn(box);
			for (const { node, tall } of rowsOf(box)) {
				if (node.contains(this)) return new DOMRect(0, y, 400, tall);
				y += tall;
			}
			return new DOMRect(0, 0, 0, 0);
		},
	});
	return () => {
		for (const [name, value] of before) {
			Reflect.deleteProperty(proto, name);
			if (value) Object.defineProperty(proto, name, value);
		}
	};
}

beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/note-turn.tsx"),
	]);
	restoreLayout = layOut();
});
afterEach(async () => {
	requests = undefined;
	await f.reset();
	await f.ready("nobody");
	localStorage.clear();
});
afterAll(async () => {
	restoreLayout();
	await f.close();
});

const day = new Date().toISOString().slice(0, 10);
const at = (minute: number) =>
	`${day}T00:${String(minute).padStart(2, "0")}:00.000Z`;
const TASK = "Weekly";
// An address takes no colon in a conversation's id.
const TALK = "talk-1";
const here = campaignKey(TASK, TALK);
/** While set, an answer about the acts or the requests is on the way. */
let acts: Promise<void> | undefined;
let requests: Promise<void> | undefined;

/** Twelve messages of six turns, `m0` to `m11`. */
const talk = Array.from({ length: 12 }, (_, n) =>
	said(`m${n}`, n % 2 ? "assistant" : "user", `Says m${n}`, {
		at: at(n * 2),
		turnId: `t${Math.floor(n / 2)}`,
	}),
);
/** The knight changes a note in a turn of the campaign, whose card stands below its answer. */
const did = (n: number, turn: number) =>
	Object.assign(
		server.knight(
			"edit",
			uuid(n),
			{ body: `Changed ${n}` },
			{ agent: "scribe", place: `agenttask:${TALK}` },
		),
		{ at: at(turn * 4 + 1), turnId: `t${turn}` },
	);

async function open(waiting: StandingRequestView[] = []) {
	acts = undefined;
	const made = started(TASK, 1);
	const task = {
		...made,
		sessions: made.sessions.map((one) => ({ ...one, conversationId: TALK })),
	};
	const host = taskHost({
		tasks: [task],
		said: { [TALK]: talk },
		requests: waiting,
	});
	const record = {
		...task.sessions[0],
		startedAt: daysAgo(2),
		number: 1,
		total: 1,
		closed: false,
		preview: "",
	};
	await f.boot({
		path: `/app/tasks/${encodeURIComponent(here)}`,
		rooms: [guide, desk, scribe],
		settings: {
			...settings,
			...(settings.app && {
				app: { ...settings.app, pocket: true as const },
			}),
		},
		answer: async (path, query, init) => {
			if (path.includes("/campaign-history/")) return record;
			if (path.startsWith("api/pocket/acts")) await acts;
			const note = await server.answer(path, query, init);
			if (note) return note;
			if (path.endsWith("/standing/requests")) await requests;
			const answer = await host.answer(path, query, init);
			return path === "api/tasks" && init?.method !== "POST"
				? { ...(answer as object), standing: true }
				: answer;
		},
	});
	await f.shown(`${BOX} .campaign-message`);
}
const box = () => {
	const found = f.find(BOX);
	if (!found) throw new Error("no campaign");
	return found;
};
const cards = async (count: number) => {
	const end = Date.now() + 2500;
	while (f.page.container.querySelectorAll(".note-paper").length < count) {
		if (Date.now() > end) throw new Error(`never: ${count} cards`);
		await f.page.act(() => Bun.sleep(5));
	}
};
/** The person scrolls, which a browser tells after each step. */
const scrollTo = async (top: number) => {
	for (const step of [top - 10, top])
		await f.page.act(() => {
			box().scrollTop = step;
			box().dispatchEvent(new Event("scroll"));
		});
};
/** The first message in view, and how far it stands from the top of the view. */
const reading = () => {
	for (const row of box().querySelectorAll<HTMLElement>("[data-mid]")) {
		const { top, bottom } = row.getBoundingClientRect();
		if (bottom > 0) return [row.dataset.mid, top];
	}
};
const fromEnd = () => box().scrollHeight - VIEW - box().scrollTop;
const leaveAndReturn = async () => {
	await f.go("tasks", campaignKey(TASK));
	expect(f.find(BOX)).toBeNull();
	await f.go("tasks", here);
	await f.shown(`${BOX} .campaign-message`);
};

test("a campaign with a request that waits opens at it, also when a card came in before the request", async () => {
	server = pocketServer([{ body: "One" }]);
	did(1, 5);
	const inbox = Promise.withResolvers<void>();
	requests = inbox.promise;
	await open([{ ...standingRequest(TASK), conversationId: TALK }]);
	await cards(1);
	expect(fromEnd()).toBe(0);
	await f.page.act(() => inbox.resolve());
	await f.shown(".standing-request");
	expect(box().scrollTop).toBe(0);
	// Nobody moved it, so it opens there again.
	requests = undefined;
	await leaveAndReturn();
	await f.shown(".standing-request");
	await cards(1);
	expect(box().scrollTop).toBe(0);
});

for (const [where, turns, top] of [
	["below its cards", [0, 1], 1030],
	["just above a last card", [5], 850],
] as const)
	test(`a campaign that was left ${where} comes back to the same message before and after they are there`, async () => {
		server = pocketServer([{ body: "One" }, { body: "Two" }]);
		for (const [n, turn] of turns.entries()) did(n + 1, turn);
		await open();
		await cards(turns.length);
		expect(fromEnd()).toBe(0);
		await scrollTo(top);
		const left = reading();
		const gate = Promise.withResolvers<void>();
		acts = gate.promise;
		await leaveAndReturn();
		expect(f.find(".note-turn")).toBeNull();
		if (where === "below its cards") expect(reading()).toEqual(left);
		await f.page.act(() => gate.resolve());
		await cards(turns.length);
		expect(reading()).toEqual(left);
	});

test("a wheel toward the start of a campaign leaves its end, so a card that comes in does not pull the person back", async () => {
	server = pocketServer([{ body: "One" }]);
	await open();
	expect(fromEnd()).toBe(0);
	const { scrollTop } = box();
	await f.page.act(() => {
		box().dispatchEvent(new WheelEvent("wheel", { deltaY: -50 }));
	});
	did(1, 5);
	await f.page.act(() => {
		for (const listen of [...frameListeners])
			listen({ type: "pocket", ids: [uuid(1)], acts: true });
	});
	await cards(1);
	expect(box().scrollTop).toBe(scrollTop);
});

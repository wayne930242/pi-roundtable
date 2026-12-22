import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { store } from "./lib/app-store.ts";
import {
	guide,
	reachable,
	type SteadyFixture,
	scribe,
	steadyFixture,
	task,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const listings = () =>
	f.reads.filter((path) => path.startsWith("api/tasks?")).length;
const home = `.room[data-room="${guide.key}"]`;
const room = `.room[data-room="${scribe.key}"]`;
/** The very same node. A node itself in an expectation prints the whole page when it fails. */
const same = async (at: Parameters<typeof f.shown>, node: Element) =>
	expect({ at, same: (await f.shown(...at)) === node }).toEqual({
		at,
		same: true,
	});

for (const width of [1440, 390]) {
	test(`at ${width}, tasks, conversation, a room, schedules and back keep the same nodes, scroll, draft and list`, async () => {
		await f.boot({ width });
		await f.shown(`${home} [data-mid]`, "Answer from guide");
		await f.type(`${home} .composer textarea`, "half a thought");
		const composer = (await f.shown(
			`${home} .composer textarea`,
		)) as HTMLTextAreaElement;
		const log = await f.shown(`${home} .room-scroll`);
		log.scrollTop = 123;

		await f.go("tasks");
		const row = await f.shown(".task-index .task-row", task.title);
		const list = await f.shown(".work-scroll");
		list.scrollTop = 45;
		await f.go("");
		await same([`${home} .composer textarea`], composer);

		await f.go("room", scribe.key);
		await f.shown(`${room} [data-mid]`, "Answer from scribe");
		await f.type(`${room} .composer textarea`, "for the scribe");
		const other = (await f.shown(
			`${room} .composer textarea`,
		)) as HTMLTextAreaElement;
		await f.go("schedules");
		const schedule = await f.shown(".schedule", "Morning brief");
		await f.go("settings");
		await f.shown(".look-swatch");

		await f.go("tasks");
		await same([".task-index .task-row", task.title], row);
		expect(list.isConnected).toBe(true);
		expect(list.scrollTop).toBe(45);
		await f.go("room", scribe.key);
		await same([`${room} .composer textarea`], other);
		expect(other.value).toBe("for the scribe");
		await f.go("schedules");
		await same([".schedule"], schedule);
		await f.go("");
		await same([`${home} .composer textarea`], composer);
		expect(composer.value).toBe("half a thought");
		await same([`${home} .room-scroll`], log);
		expect(log.scrollTop).toBe(123);
		expect(listings()).toBe(1);
		expect(f.reads.filter((path) => path === "api/rooms")).toHaveLength(1);
	});
}

test("a resize between a phone and a desktop keeps the same nodes", async () => {
	await f.boot({
		width: 390,
		path: `/app/room/${encodeURIComponent(scribe.key)}`,
	});
	await f.type(`${room} .composer textarea`, "half a thought");
	const composer = await f.shown(`${room} .composer textarea`);
	await f.resize(1440);
	const row = await f.shown(".task-index .task-row", task.title);
	await same([`${room} .composer textarea`], composer);
	await f.resize(390);
	await same([`${room} .composer textarea`], composer);
	await f.go("tasks");
	await same([".task-index .task-row", task.title], row);
});

test("the modes that are on are one line under the header, and its sheet turns each off", async () => {
	const on = { ...guide, mode: { yolo: true, longRunning: true } };
	await f.boot({ width: 390, rooms: [on, scribe] });
	const line = await f.shown(`${home} .steady-mode`);
	expect(line.textContent).toBe("YoloLong-runningOn");
	expect(f.find(".mode-banner")).toBeNull();
	await f.page.click(line);
	const [, long] = (
		await f.shown("dialog[open] .steady-modes")
	).querySelectorAll("button");
	f.reads.length = 0;
	await f.page.click(long ?? null);
	expect(f.reads).toEqual([`api/rooms/${encodeURIComponent(guide.key)}/mode`]);
	await f.page.act(() =>
		store.dispatch({
			type: "rooms_loaded",
			rooms: [{ ...on, mode: { yolo: false, longRunning: false } }, scribe],
		}),
	);
	expect(f.find(`${home} .steady-mode`)).toBeNull();
});

test("a page out of view is inert, holds no focus and marks nothing read", async () => {
	const rects = HTMLElement.prototype.getBoundingClientRect;
	HTMLElement.prototype.getBoundingClientRect = () =>
		new DOMRect(0, 0, 300, 50);
	try {
		await f.boot({ width: 390 });
		const log = await f.shown(`${home} .room-scroll`);
		await f.page.act(() => Bun.sleep(30));
		expect(f.sent).toContainEqual({ type: "read", room: guide.key, upTo: 81 });
		await f.go("tasks");
		expect(log.isConnected).toBe(true);
		expect(reachable(log)).toBe(false);
		expect(store.getState().focus).toBeUndefined();
		f.sent.length = 0;
		await f.page.act(() =>
			store.dispatch({
				type: "message",
				room: guide.key,
				message: {
					id: 82,
					room: guide.key,
					kind: "agent",
					agent: "guide",
					author: "The guide",
					text: "While you were away",
					at: "2026-10-12T01:05:00Z",
					files: [],
				},
			}),
		);
		// A read is sent at most once a second.
		await f.page.act(() => Bun.sleep(1100));
		expect(log.textContent).toContain("While you were away");
		expect(f.sent.filter((frame) => frame.type === "read")).toEqual([]);
		await f.go("");
		await f.page.act(() => Bun.sleep(30));
		expect(store.getState().focus).toBe(guide.key);
		expect(f.sent).toContainEqual({ type: "read", room: guide.key, upTo: 82 });
	} finally {
		HTMLElement.prototype.getBoundingClientRect = rects;
	}
});

// A refusal stands until the page loads again, so it comes last.
for (const loss of ["another login", "a gate", "a refusal"]) {
	test(`${loss} drops every kept page at once`, async () => {
		await f.boot({ width: 390 });
		await f.shown(`${home} [data-mid]`);
		await f.type(`${home} .composer textarea`, "private draft");
		await f.go("tasks");
		await f.shown(".task-index .task-row", task.title);
		await f.go("room", scribe.key);
		await f.shown(`${room} [data-mid]`);
		await f.go("schedules");
		await f.shown(".schedule");
		const kept = [
			...f.page.container.querySelectorAll(".room, .task-row, .schedule"),
		];
		expect(kept.length).toBeGreaterThan(3);
		await f.page.act(() => {
			if (loss === "a refusal") store.dispatch({ type: "forbidden" });
			else if (loss === "a gate")
				store.dispatch({
					type: "gate",
					steps: [
						{
							id: "setup",
							label: "Setup",
							required: true,
							open: { page: "profile" },
						},
					],
				});
			else
				store.dispatch({
					type: "ready",
					protocol: 1,
					principal: "someone-else",
					name: "Someone else",
					uploads: { perMessage: 3, maxBytes: 1000 },
				});
		});
		// Not one frame later: nothing of the last viewer is left in the page, hidden or not.
		for (const node of kept) expect(node.isConnected).toBe(false);
		const text = f.page.container.innerHTML;
		for (const secret of [
			"private draft",
			task.title,
			"Answer from guide",
			"Answer from scribe",
		])
			expect(text).not.toContain(secret);
	});
}

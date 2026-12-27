// The controls that the server carries out: a button that starts a task or asks the coordinator, a
// schedule, and the numbers of a source. Each says in its own place how it goes.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ConfigView, SpaceView } from "../../src/api-types.ts";
import { health } from "../../src/space/example/health.ts";
import { ConfigContext } from "../lib/config.ts";
import { SpacesContext } from "../lib/space-live.ts";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
let server: SpaceServer;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const [today, trend] = health.pages;
const asks = today?.els.ask_health?.props ?? {};
const ABOUT = String(asks.about);
const LABEL = String(asks.label);
const TASK = '[data-el="ask_health"]';
const NUMBERS = '[data-el="nums"]';
const SCHEDULE = '[data-el="recovery"]';
const words = (part: string) => f.find(part)?.textContent ?? "";
const buttons = (part: string) =>
	[...(f.find(part)?.querySelectorAll<HTMLButtonElement>("button") ?? [])].map(
		({ textContent }) => textContent,
	);
const start = async (over = spaceServer()) => {
	server = over;
	await f.open(over);
	await f.show();
};
const press = (text: string, part: string) =>
	f.page.click(f.button(text, part));
const says = (part: string, text: string) =>
	f.until(() => words(part).includes(text), `${part} says "${text}"`);
/** The server's Space is another by now, and it says so. */
const becomes = (more: Partial<SpaceView>) =>
	f.page.act(() => {
		const kept = server.space();
		kept.view = { ...kept.view, ...more };
		f.book.changed([uuid(1)]);
	});
const ids = () => server.writes().map(({ body }) => body.requestId);
/** The run of the button, as the server tells of it now. */
const run = (more: object) => ({
	runs: {
		ask_health: {
			task: uuid(77),
			state: "running" as const,
			at: "2026-02-01T00:00:00Z",
			when: "2/1 00:00",
			...more,
		},
	},
});

test("a press names its element and its version, and its part follows the task", async () => {
	await start();
	expect(words(TASK)).toContain(ABOUT);
	await press(LABEL, TASK);
	await says(TASK, "At work on it");
	expect(server.writes()).toEqual([
		{
			method: "POST",
			path: `spaces/${uuid(1)}/press`,
			body: {
				requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
				version: 1,
				el: "ask_health",
			},
		},
	]);
	// While the knight is at it there is only the task to look at.
	expect(buttons(TASK)).toEqual(["Look at the task"]);

	await becomes(run({ progress: "Read all fourteen nights." }));
	await says(TASK, "Read all fourteen nights.");
	await becomes(run({ state: "waiting" }));
	await says(TASK, "It waits for you.");
	expect(buttons(TASK)).toEqual(["Look at the task"]);
	await becomes(run({ state: "stopped" }));
	await says(TASK, "It stopped. Look at the task.");
	expect(buttons(TASK)).toEqual(["Look at the task", LABEL]);
	await becomes(run({ state: "done", progress: "Seven hours on average." }));
	await says(TASK, "Done. You asked on 2/1 00:00.");
	expect(words(TASK)).toContain("Seven hours on average.");
	await press("Look at the task", TASK);
	expect(location.hash).toContain(`tasks/task%3A${uuid(77)}`);
	location.hash = "";
});

test("an element has one press at a time, however often it is touched", async () => {
	await start();
	let go = () => {};
	server.hold = new Promise((resolve) => {
		go = resolve;
	});
	const button = f.button(LABEL, TASK);
	await f.page.act(() => {
		button.click();
		button.click();
	});
	expect(words(TASK)).toContain("At work on it");
	expect(buttons(TASK)).toEqual([]);
	go();
	server.hold = undefined;
	await f.until(() => server.space().view.runs, "the run");
	await says(TASK, "Look at the task");
	expect(server.pressed).toHaveLength(1);
	expect(server.writes()).toHaveLength(1);
});

test("a press whose answer was lost is asked again under its own id, and done once", async () => {
	await start();
	server.lose = 2;
	await press(LABEL, TASK);
	await says(TASK, "Not sure whether that went through.");
	expect(buttons(TASK)).toEqual(["Ask again", "Let it be"]);
	await press("Ask again", TASK);
	await says(TASK, "Not sure whether that went through.");
	await press("Ask again", TASK);
	await says(TASK, "At work on it");
	expect(ids()).toHaveLength(3);
	expect(new Set(ids()).size).toBe(1);
	expect(server.pressed).toHaveLength(1);
});

test("one he lets be shows what became of it, and the next press is another one", async () => {
	await start();
	server.down = true;
	await press(LABEL, TASK);
	await says(TASK, "Not sure whether that went through.");
	server.down = false;
	await press("Let it be", TASK);
	await f.until(() => buttons(TASK).includes(LABEL), "the button again");
	await press(LABEL, TASK);
	await says(TASK, "At work on it");
	expect(server.pressed).toHaveLength(1);
});

test("a refusal is told in its part, and the page is read again", async () => {
	await start();
	const kept = server.space();
	kept.view = { ...kept.view, version: 2 };
	await press(LABEL, TASK);
	await says(TASK, "This page has just changed. Press again.");
	await press(LABEL, TASK);
	await says(TASK, "At work on it");
	expect(words(TASK)).not.toContain("just changed");
	expect(server.pressed.map(({ version }) => version)).toEqual([2]);
	expect(new Set(ids()).size).toBe(2);
});

test("a source is asked again, and one that cannot be reached leaves the numbers and says since when", async () => {
	await start();
	expect(words(NUMBERS)).toContain("Watch: as of 1/31 07:12");
	const before = words(`${NUMBERS} .space-lead`);
	await press("Fetch again", NUMBERS);
	await says(NUMBERS, "Asking Watch for numbers");
	expect(buttons(NUMBERS)).toEqual([]);
	server.watch = { failed: true };
	await becomes({});
	await says(
		NUMBERS,
		"Watch could not be reached. These are still the numbers of 1/31 07:12.",
	);
	expect(words(`${NUMBERS} .space-lead`)).toBe(before);
	expect(f.find(`${NUMBERS} [role="alert"]`)).not.toBeNull();
	await press("Try again", NUMBERS);
	await says(NUMBERS, "Asking Watch for numbers");
	server.watch = { when: "2/1 08:00" };
	await becomes({});
	await says(NUMBERS, "Watch: as of 2/1 08:00");
	expect(server.pressed.map(({ el }) => el)).toEqual(["nums", "nums"]);
});

test("a button that fetches numbers says in place that the source cannot be reached, as the numbers do", async () => {
	const def = structuredClone(health);
	const [page] = def.pages;
	if (!page?.els.ask_health || !page.els.nums) throw new Error("no such part");
	page.els.ask_health.on = { press: { do: "refresh", source: "watch" } };
	delete page.els.nums.props.refresh;
	const FAILED =
		"Watch could not be reached. These are still the numbers of 1/31 07:12.";
	await start(spaceServer([{ def }]));
	expect(f.text()).not.toContain("could not be reached");
	server.watch = { busy: true };
	await press(LABEL, TASK);
	await f.until(() => f.button(LABEL, TASK).disabled, "it is asked");
	expect(f.find(`${TASK} [role="alert"]`)).toBeNull();
	server.watch = { failed: true };
	await becomes({});
	await says(TASK, FAILED);
	expect(f.find(`${TASK} [role="alert"]`)?.textContent).toBe(FAILED);
	expect(f.button(LABEL, TASK).disabled).toBe(false);
	server.watch = { failed: true, at: null, when: "" };
	await becomes({});
	await f.until(
		() =>
			f.find(`${TASK} [role="alert"]`)?.textContent ===
			"Watch could not be reached.",
		"there are no numbers",
	);
	server.watch = {};
	await becomes({});
	await f.until(() => !f.find(`${TASK} [role="alert"]`), "it is reached again");
});

test("a refusal goes once what its part shows has changed, and not before", async () => {
	await start();
	const refuse = (code: string) => {
		server.refuse = Response.json({ error: "Refused.", code }, { status: 409 });
	};
	const RUNS = "It is running already.";
	refuse("running");
	server.space().view = { ...server.space().view, ...run({}) };
	await press(LABEL, TASK);
	await says(TASK, RUNS);
	// Something else of the page, or the same once more, leaves it.
	await becomes({ rev: 2, ...run({}) });
	server.watch = { failed: true };
	await becomes({});
	await says(NUMBERS, "could not be reached");
	expect(words(TASK)).toContain(RUNS);
	await becomes(run({ state: "done" }));
	await says(TASK, "Done. You asked on 2/1 00:00.");
	expect(words(TASK)).not.toContain(RUNS);

	refuse("running");
	await press("Try again", NUMBERS);
	await says(NUMBERS, RUNS);
	server.watch = { at: "2026-02-01T08:00:00Z", when: "2/1 08:00" };
	await becomes({});
	await says(NUMBERS, "as of 2/1 08:00");
	expect(words(NUMBERS)).not.toContain(RUNS);

	refuse("asked");
	await press("Run now", SCHEDULE);
	await says(SCHEDULE, "It is in line already, and starts soon.");
	const [name = "", schedule] =
		Object.entries(server.space().view.schedules)[0] ?? [];
	if (!schedule) throw new Error("no schedule");
	await becomes({ schedules: { [name]: { ...schedule, asked: "running" } } });
	await says(SCHEDULE, "This run goes on now");
	expect(words(SCHEDULE)).not.toContain("in line already");
});

/** Presses as the keyboard does: what is pressed has the focus. */
const keyed = async (node: HTMLElement | null) => {
	node?.focus();
	expect(document.activeElement).toBe(node);
	await f.page.click(node);
};
const inside = (part: string) =>
	f.find(part)?.contains(document.activeElement) &&
	document.activeElement?.matches(":disabled") === false;

test("the focus stays in the part also in a browser that tells of its loss before it takes the control away", async () => {
	await start();
	const { removeChild } = Node.prototype;
	Node.prototype.removeChild = function <T extends Node>(child: T): T {
		const { activeElement: at } = document;
		if (at && at !== document.body && child.contains(at))
			at.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		return removeChild.call(this, child) as T;
	};
	try {
		await keyed(f.button(LABEL, TASK));
		await says(TASK, "At work on it");
		expect(inside(TASK)).toBe(true);
		await keyed(f.button("Fetch again", NUMBERS));
		await says(NUMBERS, "Asking Watch for numbers");
		expect(inside(NUMBERS)).toBe(true);

		// He leaves this one himself before it goes, so the focus is not his part's to keep.
		const run = f.button("Run now", SCHEDULE);
		run.focus();
		run.blur();
		expect(document.activeElement).toBe(document.body);
		await f.page.act(() => run.click());
		await says(SCHEDULE, "It is in line, and starts soon");
		expect(document.activeElement).toBe(document.body);
	} finally {
		Node.prototype.removeChild = removeChild;
	}
});

test("after a press the focus stays in the part, and goes nowhere when he is elsewhere", async () => {
	await start();
	await keyed(f.button(LABEL, TASK));
	await says(TASK, "At work on it");
	expect(inside(TASK)).toBe(true);
	await keyed(f.button("Fetch again", NUMBERS));
	await says(NUMBERS, "Asking Watch for numbers");
	expect(inside(NUMBERS)).toBe(true);

	// A control that is only off meanwhile has the focus back.
	let go = () => {};
	server.hold = new Promise((resolve) => {
		go = resolve;
	});
	const toggle = f.find<HTMLButtonElement>(`${SCHEDULE} [role="switch"]`);
	await keyed(toggle);
	await f.until(() => toggle?.disabled, "it is asked");
	expect(inside(SCHEDULE)).toBe(true);
	// Some browsers tell only now that the control lost it.
	await f.page.act(() => {
		toggle?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
	});
	go();
	server.hold = undefined;
	await f.until(() => toggle?.disabled === false, "it is paused");
	expect(document.activeElement).toBe(toggle);

	server.down = true;
	await keyed(toggle);
	await says(SCHEDULE, "Not sure whether that went through.");
	server.down = false;
	await keyed(f.button("Ask again", SCHEDULE));
	await f.until(
		() => toggle?.getAttribute("aria-checked") === "true",
		"it goes on",
	);
	expect(inside(SCHEDULE)).toBe(true);

	// He went on to another part: nothing calls him back.
	await keyed(f.button("Run now", SCHEDULE));
	const other = f.button("Look at the task", TASK);
	other.focus();
	await says(SCHEDULE, "It is in line, and starts soon");
	expect(document.activeElement).toBe(other);
});

test("a schedule is paused, resumed and run once, and says how that goes", async () => {
	await start();
	const toggle = () => f.find(`${SCHEDULE} [role="switch"]`);
	await f.page.click(toggle());
	await says(SCHEDULE, "Paused. It does not run by itself.");
	expect(toggle()?.getAttribute("aria-checked")).toBe("false");
	expect(f.button("Run now", SCHEDULE).disabled).toBe(true);
	await f.page.click(toggle());
	await f.until(
		() => toggle()?.getAttribute("aria-checked") === "true",
		"it goes on",
	);
	await press("Run now", SCHEDULE);
	await says(SCHEDULE, "It is in line, and starts soon");
	expect(buttons(SCHEDULE)).not.toContain("Run now");
	expect(server.pressed.map(({ act }) => act)).toEqual([
		"pause",
		"resume",
		"run",
	]);

	const [name = "", schedule] =
		Object.entries(server.space().view.schedules)[0] ?? [];
	if (!schedule) throw new Error("no schedule");
	await becomes({ schedules: { [name]: { ...schedule, asked: "running" } } });
	await says(SCHEDULE, "This run goes on now");
	await becomes({ schedules: { [name]: { ...schedule, asked: "dropped" } } });
	await says(SCHEDULE, "The run you asked for did not start.");
	server.refuse = Response.json(
		{ error: "Refused.", code: "asked" },
		{ status: 409 },
	);
	await press("Run now", SCHEDULE);
	await says(SCHEDULE, "It is in line already, and starts soon.");
});

test("what goes on is looked at again by itself, and nothing once it is over", async () => {
	await start();
	const real = globalThis.setTimeout;
	const looks: (() => void)[] = [];
	globalThis.setTimeout = ((then: () => void, ms = 0, ...more: []) => {
		if (ms !== 10_000) return real(then, ms, ...more);
		looks.push(then);
		return 0;
	}) as typeof setTimeout;
	try {
		await press("Run now", SCHEDULE);
		await f.until(() => looks.length > 0, "a look");
		const { view } = server.space();
		const [name = "", schedule] = Object.entries(view.schedules)[0] ?? [];
		if (!schedule) throw new Error("no schedule");
		const { asked: _, ...over } = schedule;
		server.space().view = { ...view, schedules: { [name]: over } };
		const before = looks.length;
		await f.page.act(() => looks.at(-1)?.());
		await f.until(() => buttons(SCHEDULE).includes("Run now"), "it is over");
		expect(looks).toHaveLength(before);
	} finally {
		globalThis.setTimeout = real;
	}
});

test("a person it is shared with sees none of it to press, and an archived Space presses nothing", async () => {
	await start(spaceServer([{ more: { by: "Owner" } }]));
	expect(f.find(`${TASK} button`)).toBeNull();
	expect(f.find(`${NUMBERS} button`)).toBeNull();
	expect(f.find(`${SCHEDULE} button`)).toBeNull();
	await f.reset();
	await start(spaceServer([{ more: { archivedAt: "2026-01-31T00:00:00Z" } }]));
	for (const part of [TASK, NUMBERS, SCHEDULE])
		for (const button of f.find(part)?.querySelectorAll("button") ?? [])
			expect(button.disabled).toBe(true);
	expect(server.writes()).toEqual([]);
});

test("a question goes to the coordinator once, marked as button text even on retry", async () => {
	const { store } = await import("../lib/app-store.ts");
	const { AppConnection, setConnection } = await import("../lib/socket.ts");
	const { SpaceView } = await import("../pages/space.tsx");
	const ROOM = "app:agent.guide";
	const question = trend?.els.ask_why;
	const does = question?.on?.press;
	const config: ConfigView = {
		title: "App",
		panes: ["rooms"],
		timeZone: "UTC",
		tier: "owner",
		app: { openCoordinator: true } as NonNullable<ConfigView["app"]>,
	};
	const show = () =>
		f.page.render(
			<ConfigContext.Provider value={config}>
				<SpacesContext.Provider value={f.book}>
					<SpaceView id={uuid(1)} />
				</SpacesContext.Provider>
			</ConfigContext.Provider>,
		);
	await start();
	const connection = new AppConnection("test");
	const said: unknown[] = [];
	connection.send = (frame) => {
		if (frame.type === "send") said.push(frame);
		return false;
	};
	setConnection(connection);
	try {
		await show();
		await f.page.click(f.button(trend?.name ?? ""));
		// No coordinator is listed, so there is nobody to ask.
		expect(f.button(String(question?.props.label)).disabled).toBe(true);
		await f.page.act(() => {
			store.dispatch({
				type: "rooms_loaded",
				rooms: [
					{
						key: ROOM,
						kind: "agent",
						name: "guide",
						displayName: "Guide",
						coordinator: true,
					},
				],
			} as never);
		});
		const button = f.button(String(question?.props.label));
		expect(button.disabled).toBe(false);
		await f.page.act(() => {
			button.click();
			button.click();
		});
		await f.until(() => said.length > 0, "the message");
		await f.settle(20);
		const sent = {
			room: ROOM,
			text: does?.do === "ask" && does.text,
			generated: true,
		};
		expect(said).toMatchObject([sent]);
		const pending = store.getState().rooms[ROOM]?.pending.at(-1);
		if (!pending) throw new Error("missing pending question");
		connection.retry(pending);
		expect(said).toMatchObject([sent, sent]);
		expect(decodeURIComponent(location.hash)).toContain(`room/${ROOM}`);
		expect(server.writes()).toEqual([]);
	} finally {
		store.dispatch({ type: "rooms_loaded", rooms: [] });
		setConnection(undefined);
		location.hash = "";
	}
});

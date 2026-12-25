// A custom part on the page: where it may stand, what goes in, when it is out of sight and how it
// ends. The sentences of `src/space/frame/README.md`, "What the page around it has to do".
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { FRAME_PROPS } from "../../../src/space/frame/host.ts";
import {
	readToFrame,
	writeToFrame,
} from "../../../src/space/frame-protocol.ts";
import { serverOf, spaceOf, text } from "../parts/extra/parts-fixture.tsx";
import { uuid } from "../space-fixture.ts";
import {
	CODE,
	type CustomPage,
	counted,
	custom,
	customPage,
	mapped,
} from "./custom-fixture.tsx";

let f: CustomPage;
beforeAll(async () => {
	f = await customPage();
});
afterEach(() => f.restart());
afterAll(() => f.leave());

const CHROME = "Open this in Chrome on a computer.";
const start = async (def = mapped()) => {
	await f.start(def);
	await f.until(() => f.hosted.length, "the part");
};

test("without a pass there is no frame: its place says so at its height, and the rest of the page works", async () => {
	f.answers.push({ ok: false, why: "open" });
	await f.start(mapped());
	await f.until(() => f.words("map").includes(CHROME), "the sentence");
	expect(f.frame()).toBeNull();
	expect(f.hosted).toHaveLength(0);
	expect(f.height()).toBe("min-height:320px;");
	expect(f.words("map")).toContain("Map");
	expect(f.words("count")).toContain("10");
	expect(f.all('[data-el="map"] button')).toHaveLength(0);
	// It stays so until the page is loaded again.
	await f.page.click(f.button("Second page"));
	await f.page.click(f.button("First page"));
	expect(f.words("map")).toContain(CHROME);
	expect(f.seen.trials).toBe(1);
});

test("a doubt says that it could not be checked, and is tried again by his press alone", async () => {
	const unsure = { ok: false, why: "unsure" } as const;
	f.answers.push(unsure, unsure);
	await f.start(mapped());
	await f.until(
		() => f.words("map").includes("This could not be checked."),
		"the doubt",
	);
	expect(f.words("map")).not.toContain(CHROME);
	await f.page.click(f.button("Second page"));
	await f.page.click(f.button("First page"));
	expect(f.seen.trials).toBe(1);
	await f.page.click(f.button("Try again", '[data-el="map"]'));
	await f.until(() => f.words("map").includes(CHROME), "the second doubt");
	expect(f.words("map")).toContain("This could not be checked.");
	expect(f.frame()).toBeNull();
	await f.page.click(f.button("Try again", '[data-el="map"]'));
	await f.until(() => f.hosted.length, "the part");
	expect(f.seen.trials).toBe(3);
});

test("the browser is tried once for all parts of the page", async () => {
	await start(spaceOf({ map: custom(), more: custom({ title: "More" }) }));
	await f.until(() => f.hosted.length === 2, "both");
	await f.page.click(f.button("Second page"));
	await f.page.click(f.button("First page"));
	await f.until(() => f.hosted.length === 4, "both again");
	expect(f.seen.trials).toBe(1);
});

test("the frame carries what a part needs and nothing foreign, and nothing of that changes later", async () => {
	await start();
	const { attributes, frame } = f.last();
	const { class: _, ...named } = attributes;
	expect(named).toEqual({
		sandbox: FRAME_PROPS.sandbox,
		referrerpolicy: FRAME_PROPS.referrerPolicy,
		src: `api/spaces/${uuid(1)}/frame/${CODE}`,
		title: "Map",
	});
	await f.ready();
	await f.page.act(() => f.last().options.onHeight(500));
	await f.arrives((server) => {
		server.space().records.pop();
	});
	expect(f.height()).toBe("height:500px;");
	// Another version calls the same part by another name.
	await f.arrives((server) => {
		const space = server.space();
		space.view = {
			...space.view,
			version: space.view.version + 1,
			def: mapped({ title: "Plan" }),
		};
	});
	await f.until(() => f.in("map", "h2")?.textContent === "Plan", "the name");
	expect(f.frame()).toBe(frame);
	expect(
		Object.fromEntries(
			frame
				.getAttributeNames()
				.map((name) => [name, frame.getAttribute(name) ?? ""]),
		),
	).toEqual(attributes);
	expect(f.hosted).toHaveLength(1);
});

test("the answers of what it reads go in, and no others; new ones follow, and the same ones do not", async () => {
	await start();
	const { data } = await f.ready();
	expect(Object.keys(data)).toEqual(["places"]);
	expect(data.places?.rows).toHaveLength(10);
	await f.arrives((server) => {
		server.space().records.pop();
	});
	expect(f.last().data).toHaveLength(1);
	expect(f.last().data[0]?.places?.rows).toHaveLength(9);
	await f.arrives(() => {});
	expect(f.last().data).toHaveLength(1);
});

test("the look is one that a frame takes, and goes in again when it changes", async () => {
	await start();
	const { look } = await f.ready();
	expect(look.night).toBe(false);
	expect(readToFrame(writeToFrame({ t: "look", look })).ok).toBe(true);
	const { setTheme } = await import("../../lib/theme.ts");
	try {
		await f.page.act(() => setTheme("dark"));
		await f.until(() => f.last().looks.length, "the night");
		expect(f.last().looks.at(-1)).toMatchObject({ night: true });
	} finally {
		await f.page.act(() => setTheme("system"));
	}
});

test("he may add and change, whom it is shared with may add, and in an archived Space nobody may", async () => {
	await start();
	expect((await f.ready()).can).toEqual({ add: true, change: true });
	const as = async (more: object) => {
		await f.restart();
		const server = serverOf(mapped());
		server.space().view = { ...server.space().view, ...more };
		await f.start(server);
		await f.until(() => f.hosted.length, "the part");
		return (await f.ready()).can;
	};
	expect(await as({ by: "Ada" })).toEqual({ add: true, change: false });
	expect(await as({ archivedAt: "2026-01-01T00:00:00Z" })).toEqual({
		add: false,
		change: false,
	});
	await f.restart();
	await start(mapped({ adds: undefined, changes: undefined }));
	expect((await f.ready()).can).toEqual({ add: false, change: false });
});

test("a part whose tab or fold is shut, that is scrolled away, or whose page is hidden is told so", async () => {
	await start(
		spaceOf(
			{
				tabs: {
					type: "Tabs",
					props: { names: ["One", "Two"] },
					children: ["map", "words"],
				},
				map: custom(),
				words: text("Words"),
			},
			["tabs"],
		),
	);
	await f.ready();
	const { visible } = f.last();
	const now = () => visible.at(-1);
	expect(now()).not.toBe(false);
	// A shut tab or fold has no box, which the browser tells in the same way as one scrolled away.
	await f.sight(false);
	expect(now()).toBe(false);
	await f.sight(true);
	expect(now()).toBe(true);
	const { visibilityState } = document;
	const page = async (state: string) => {
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			value: state,
		});
		await f.page.act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
	};
	await page("hidden");
	expect(now()).toBe(false);
	await page(visibilityState);
	expect(now()).toBe(true);
	expect(f.hosted).toHaveLength(1);
});

test("a part that goes with its page or its Space is closed", async () => {
	await start();
	await f.ready();
	const first = f.last();
	expect(first.closed).toBe(false);
	await f.page.click(f.button("Second page"));
	expect(first.closed).toBe(true);
	await f.page.click(f.button("First page"));
	await f.until(() => f.hosted.length === 2, "the part again");
	await f.page.render(null);
	expect(f.last().closed).toBe(true);
});

test("a part that ends leaves the page, says why, and opens again in its place with the words it kept", async () => {
	await start();
	await f.ready();
	await f.page.act(() => {
		f.last().options.onHeight(480);
		f.last().options.onKeep("half a sentence <b>");
	});
	await f.end("heavy");
	expect(f.frame()).toBeNull();
	expect(f.height()).toBe("min-height:480px;");
	expect(f.words("map")).toContain("too slow");
	expect(f.words("map")).toContain("Everything else works.");
	expect(f.words("map")).toContain("half a sentence <b>");
	expect(f.in("map", "b")?.textContent).not.toBe("");
	const copied: string[] = [];
	const { clipboard } = navigator;
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: { writeText: async (text: string) => void copied.push(text) },
	});
	await f.page.click(f.button("Copy", '[data-el="map"]'));
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: clipboard,
	});
	expect(copied).toEqual(["half a sentence <b>"]);
	await f.page.click(f.button("Open it again", '[data-el="map"]'));
	expect(f.hosted).toHaveLength(2);
	expect((await f.ready()).kept).toBe("half a sentence <b>");
	expect(f.frame()).not.toBeNull();
});

test("one that never opened says so, and is tried again", async () => {
	await start();
	await f.end("silent");
	expect(f.words("map")).toContain("This part did not open.");
	await f.page.click(f.button("Try again", '[data-el="map"]'));
	expect(f.hosted).toHaveLength(2);
});

test("the focus that a part took goes back to the field it was in, and the page never gives the part the focus", async () => {
	await start(
		spaceOf({
			map: custom(),
			form: { type: "Entry", props: { title: "Note it", kinds: ["place"] } },
		}),
	);
	await f.ready();
	const frame = f.last().frame;
	let given = 0;
	frame.focus = () => {
		given += 1;
	};
	const field = f.in<HTMLInputElement>("form", '[name="name"]');
	await f.page.act(async () => {
		field?.focus();
		// As a browser tells of it when code moves the focus into its own frame.
		Object.defineProperty(document, "activeElement", {
			configurable: true,
			get: () => frame,
		});
		field?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		await Bun.sleep(5);
	});
	Reflect.deleteProperty(document, "activeElement");
	field?.blur();
	await f.end("focus");
	expect(document.activeElement).toBe(field);
	expect(f.words("map")).toContain("Open it again");
	expect(given).toBe(0);
	// Any other end leaves the focus where it is.
	field?.blur();
	await f.page.click(f.button("Open it again", '[data-el="map"]'));
	await f.end("heavy");
	expect(document.activeElement).not.toBe(field);
});

test("a press on what stands below a part is held back while the part has just moved it", async () => {
	await start(
		spaceOf({
			before: {
				type: "Button",
				props: { about: "x", label: "Before" },
				on: { press: { do: "page", page: "two" } },
			},
			map: custom(),
			after: {
				type: "Button",
				props: { about: "x", label: "After" },
				on: { press: { do: "page", page: "two" } },
			},
		}),
	);
	await f.ready();
	const press = (name: string) =>
		f.page.act(() => {
			f.button(name).dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
			);
		});
	const page = () => f.book.space(uuid(1)).page?.id;
	await f.page.act(() => f.last().options.onHeight(200));
	await press("After");
	expect(page()).toBe("one");
	await f.settle(520);
	await press("After");
	expect(page()).toBe("two");
	await f.page.click(f.button("First page"));
	await f.until(() => f.hosted.length === 2, "the part again");
	await f.page.act(() => f.last().options.onHeight(210));
	await press("Before");
	expect(page()).toBe("one");
	expect(
		[...document.querySelectorAll(".toast")].at(-1)?.textContent,
	).toContain("Press again");
	await f.settle(520);
	await press("Before");
	expect(page()).toBe("two");
});

for (const move of ["end", "fault", "second part"])
	test(`${move} keeps the hold in the whole scroll box`, async () => {
		await start(
			spaceOf({
				map: custom(),
				after: {
					type: "Button",
					props: { about: "x", label: "After" },
					on: { press: { do: "page", page: "two" } },
				},
				low: custom({ title: "Low" }),
			}),
		);
		await f.until(() => f.hosted.length === 2, "two parts");
		const first = f.hosted[0]!;
		for (const one of f.hosted) await f.ready(one);
		if (move === "end") await f.end("moved", first);
		else
			await f.page.act(() => {
				if (move === "fault") first.options.onError?.("x", 1);
				else {
					first.options.onHeight(200);
					f.last().options.onHeight(180);
				}
			});
		await f.page.act(() => {
			f.button("After").dispatchEvent(
				new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
			);
		});
		expect(f.book.space(uuid(1)).page?.id).toBe("one");
		await f.page.click(f.button("After"));
		expect(f.book.space(uuid(1)).page?.id).toBe("two");
	});

test("continuous height changes freeze for this visit", async () => {
	await start(mapped());
	await f.ready();
	for (let n = 0; n < 10; n++) {
		await f.page.act(() => f.last().options.onHeight(200 + n));
		await f.settle(350);
	}
	const height = f.height();
	await f.page.act(() => f.last().options.onHeight(700));
	expect(f.height()).toBe(height);
}, 8000);

test("Escape that the part has no use for shuts the dialog it stands in", async () => {
	await start(
		spaceOf(
			{
				box: {
					type: "Dialog",
					props: { label: "Show the map", title: "The map" },
					children: ["map"],
				},
				map: custom(),
			},
			["box"],
		),
	).catch(() => undefined);
	await f.page.click(f.button("Show the map"));
	await f.until(() => f.hosted.length, "the part");
	await f.ready();
	await f.page.act(() => f.last().options.onEscape?.());
	await f.until(() => !f.frame(), "the page without it");
	expect(f.last().closed).toBe(true);
});

test("a Space without a custom part asks nothing of the browser", async () => {
	await f.start(spaceOf({ count: counted }));
	expect(f.seen.trials).toBe(0);
});

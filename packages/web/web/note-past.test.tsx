// What knights did with a note, listed in the open note itself, and whom two texts of it come from.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { PocketActChange } from "../src/api-types.ts";
import { frameListeners } from "./lib/frame-taps.ts";
import { type PocketServer, pocketServer, uuid } from "./pocket-fixture.ts";
import {
	config,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
let server: PocketServer;
beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/pocket-editor.tsx"),
	]);
});
afterEach(async () => {
	await f.reset();
	await f.ready("nobody");
	localStorage.clear();
});
afterAll(() => f.close());

const N = uuid(1);
const boot = async (width = 390) => {
	await f.boot({
		width,
		path: `/app/pocket/${N}`,
		settings: {
			...config,
			...(config.app && { app: { ...config.app, pocket: true as const } }),
		},
		answer: (path, query, init) => server.answer(path, query, init),
	});
	await f.shown(".pocket-editor .pocket-paper");
};
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 2500;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await f.page.act(() => Bun.sleep(5));
	}
};
const did = (
	kind: PocketActChange["kind"],
	fields: Parameters<PocketServer["knight"]>[2] = {},
	more: Partial<PocketActChange> = {},
) => Object.assign(server.knight(kind, N, fields, { agent: "guide" }), more);
const tell = async () => {
	await f.page.act(() => {
		for (const listen of [...frameListeners])
			listen({ type: "pocket", ids: [N], acts: true });
	});
	await f.page.act(() => Bun.sleep(220));
};
const write = async (value: string) => {
	const node = (await f.shown(
		".pocket-editor .pocket-body textarea",
	)) as HTMLTextAreaElement;
	await f.page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(node, value);
		node.dispatchEvent(new Event("input", { bubbles: true }));
	});
};
const head = () => f.shown(".note-past > button", "Changed by knights");
const deeds = () => [
	...f.page.container.querySelectorAll<HTMLElement>(".note-past .note-slot"),
];
const press = async (text: string, within = ".note-past") =>
	f.page.click(await f.shown(`${within} button`, text));
const body = () => server.notes.get(N)?.body;

test("the open note lists what knights did with it, the newest first, with what began it and when, twenty at a time", async () => {
	server = pocketServer([{ title: "Plan", body: "Line 0" }]);
	for (let n = 1; n <= 23; n += 1) did("edit", { body: `Line ${n}` });
	did("edit", { pinned: true }, { caller: "Morning", cause: "schedule" });
	did(
		"archive",
		{},
		{ place: null, surface: "discord", at: "2026-10-12T03:04:00.000Z" },
	);
	await boot();
	const button = await head();
	expect(button.getAttribute("aria-expanded")).toBe("false");
	expect(deeds()).toEqual([]);
	await f.page.click(button);
	expect(button.getAttribute("aria-expanded")).toBe("true");
	expect(deeds()).toHaveLength(20);
	const [first, second, third] = deeds().map((row) => row.textContent);
	expect(first).toContain("The guide");
	expect(first).toContain("Archived it");
	expect(first).toContain("Discord");
	expect(first).toContain("03:04");
	expect(second).toContain("Pinned it");
	expect(second).toContain("Schedule “Morning”");
	expect(third).toContain("Changed the text");
	await press("Show earlier ones");
	await until(() => deeds().length === 25, "all of them");
	expect(f.find(".note-past")?.textContent).not.toContain("Show earlier ones");
	expect(f.reads.filter((path) => path.includes("pocket/acts?"))).not.toEqual(
		[],
	);
});

test("a change opens to what it changed and is undone in the note as it reads now, words not sent yet included", async () => {
	server = pocketServer([{ body: "One\nTwo\nThree" }]);
	const act = did("edit", { body: "One\n2\nThree" });
	did("edit", { body: "One\n2\nThree\nFour" });
	await boot();
	await f.page.click(await head());
	const row = deeds()[1];
	if (!row) throw new Error("no row");
	await f.page.click(row.querySelector("button") as HTMLElement);
	await f.shown(".note-past .note-change");
	expect(row.querySelector(".note-change")?.textContent).toBe("Two2");
	await write("One, mine\n2\nThree\nFour");
	const undo = row.querySelector<HTMLElement>("[data-undo]");
	if (!undo) throw new Error("no way back");
	// A real press takes the keyboard out of the text.
	undo.focus();
	await f.page.click(undo);
	await until(() => body() === "One, mine\nTwo\nThree\nFour", "undone");
	expect(act.settled).toBe("undone");
	expect(row.textContent).toContain("Undone");
	expect(document.activeElement?.textContent).toBe("Undo the undo");
	await press("Undo the undo");
	await until(() => body() === "One, mine\n2\nThree\nFour", "there again");
	expect(act.settled).toBe("kept");
});

test("a paragraph written on since stays as it is, and what stood there can be kept beside it", async () => {
	server = pocketServer([{ title: "Plan", body: "One\nTwo" }]);
	did("edit", { body: "One\n2" });
	server.change(N, { body: "One\nMine" });
	await boot();
	await f.page.click(await head());
	await press("Changed the text");
	await f.shown(".note-past .note-change");
	await press("Undo");
	expect((await f.shown(".note-past .note-earlier q")).textContent).toBe("Two");
	expect(f.find(".note-earlier")?.textContent).toContain("changed again since");
	expect(body()).toBe("One\nMine");
	await press("Keep that as a note of its own");
	await until(() => server.notes.size === 2, "kept");
	expect(body()).toBe("One\nMine");
});

test("a note no knight touched has no such list, and another login sees nothing of it", async () => {
	server = pocketServer([{ body: "Private" }]);
	await boot();
	await f.page.act(() => Bun.sleep(60));
	expect(f.find(".note-past")).toBeNull();
	did("edit", { body: "Private too" });
	await tell();
	await f.page.click(await head());
	expect(deeds()).toHaveLength(1);
	server.down = true;
	await f.ready("someone else");
	await f.page.act(() => Bun.sleep(60));
	expect(f.find(".note-past")).toBeNull();
	expect(f.page.container.textContent).not.toContain("Private");
});

test("two texts of a note name the knight who wrote the other one, and nothing is undone before one is chosen", async () => {
	server = pocketServer([{ body: "One" }]);
	did("edit", { body: "Two" });
	await boot();
	await f.page.click(await head());
	await press("Changed the text");
	await f.shown(".note-past [data-undo]");
	did("edit", { body: "Three" });
	await write("Mine");
	await tell();
	const clash = await f.shown(".pocket-clash");
	expect(clash.textContent).toContain("The guide also changed this note.");
	expect(clash.textContent).not.toContain("another device");
	expect(clash.textContent).toContain("Three");
	expect(f.find(".note-past [data-undo]")).toBeNull();
	await press("Take the other one", ".pocket-clash");
	await f.shown(".note-past [data-undo]");

	// The person's own other device is still called that.
	server.change(N, { body: "From the phone" });
	await write("Mine again");
	await tell();
	expect((await f.shown(".pocket-clash")).textContent).toContain(
		"another device",
	);
});

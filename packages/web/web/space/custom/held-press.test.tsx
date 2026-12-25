import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { spaceOf } from "../parts/extra/parts-fixture.tsx";
import { uuid } from "../space-fixture.ts";
import { type CustomPage, custom, customPage } from "./custom-fixture.tsx";
import { partMoved } from "./held-press.ts";

let f: CustomPage;
beforeAll(async () => {
	f = await customPage();
});
afterEach(() => f.restart());
afterAll(() => f.leave());
const start = async () => {
	await f.start(
		spaceOf({
			map: custom(),
			after: {
				type: "Button",
				props: { about: "x", label: "After" },
				on: { press: { do: "page", page: "two" } },
			},
		}),
	);
	await f.until(() => f.hosted.length, "the part");
	await f.ready();
};
const press = (type: string) =>
	f.page.act(() => {
		f.button("After").dispatchEvent(
			new PointerEvent(type, { bubbles: true, cancelable: true, detail: 1 }),
		);
	});
const notices = () =>
	[...document.querySelectorAll(".toast")].map((one) => one.textContent);
const held = () => notices().filter((text) => text?.includes("Press again"));
const resize = (px: number) => f.page.act(() => f.last().options.onHeight(px));

test("a down on the outer frame is explained even before the first resize", async () => {
	await start();
	await f.page.act(() => {
		const frame = document.querySelector(".space-custom iframe");
		if (!frame) throw new Error("missing frame");
		frame.dispatchEvent(
			new PointerEvent("pointerdown", { bubbles: true, cancelable: true }),
		);
	});
	expect(held()).toHaveLength(1);
});

test("a press begun during a hold is explained at once, and does nothing even after release", async () => {
	await start();
	await resize(200);
	await press("pointerdown");
	expect(held()).toHaveLength(1);
	await f.until(
		() => !document.querySelector("[data-aim]"),
		"the end of the hold",
	);
	await press("click");
	expect(f.book.space(uuid(1)).page?.id).toBe("one");
	await press("pointerdown");
	await press("click");
	expect(f.book.space(uuid(1)).page?.id).toBe("two");
});

test("three held presses leave one notice and the undo of the saved record", async () => {
	await start();
	await f.page.act(async () => {
		await f.ask({
			t: "add",
			id: 1,
			kind: "place",
			vals: { name: "Mill", sort: "walk", far: 12 },
		});
	});
	const undo = () =>
		notices().some((text) => text?.includes("Mill") && text.includes("Undo"));
	expect(undo()).toBe(true);
	await resize(200);
	for (let i = 0; i < 3; i++) {
		await press("pointerdown");
		await press("click");
	}
	expect(held()).toHaveLength(1);
	expect(undo()).toBe(true);
});

test("a part ending after six height requests still holds the next press", async () => {
	await start();
	let at = performance.now();
	const clock = spyOn(performance, "now").mockImplementation(() => at);
	try {
		for (let i = 0; i < 6; i++) {
			await resize(200 + i);
			at += 510;
		}
		await f.end("stuck");
		await press("pointerdown");
		await press("click");
		expect(f.book.space(uuid(1)).page?.id).toBe("one");
		expect(held()).toHaveLength(1);
	} finally {
		clock.mockRestore();
	}
});
test("the window moving for three seconds does not spend the height budget", async () => {
	await start();
	const box = document.querySelector(".space-custom")!;
	let at = performance.now();
	const clock = spyOn(performance, "now").mockImplementation(() => at);
	try {
		for (let i = 0; i < 200; i++) {
			partMoved(box);
			at += 16;
		}
		await resize(350);
		expect(f.height()).toContain("350px");
	} finally {
		clock.mockRestore();
	}
});

test("pauses of 510 ms leave 500 ms for a final move and freeze heights for this visit", async () => {
	await start();
	let at = performance.now();
	const clock = spyOn(performance, "now").mockImplementation(() => at);
	try {
		for (let i = 0; i < 5; i++) {
			await resize(200 + i);
			expect(f.height()).toContain(`${200 + i}px`);
			at += 510;
		}
		await resize(310);
		expect(f.height()).toContain("204px");
		at += 12000;
		await resize(400);
		expect(f.height()).toContain("204px");
	} finally {
		clock.mockRestore();
	}
});

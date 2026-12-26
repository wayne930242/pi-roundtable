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
for (const [name, sequence] of [
	[
		"error before the final end",
		[
			[0, "height"],
			[510, "height"],
			[510, "height"],
			[510, "height"],
			[510, "height"],
			[510, "error"],
			[510, "end"],
		],
	],
	[
		"overlapping layout holds",
		[
			[0, "layout"],
			[1, "layout"],
			[200, "layout"],
			[499, "layout"],
			[500, "layout"],
			[600, "layout"],
		],
	],
	[
		"layout and faults do not freeze heights",
		[
			[0, "layout"],
			[500, "layout"],
			[510, "layout"],
			[600, "layout"],
			[510, "error"],
			[510, "height"],
			[0, "layout"],
			[50, "end"],
		],
	],
	[
		"only admitted heights move",
		[
			[0, "height"],
			[500, "height"],
			[500, "height"],
			[500, "height"],
			[500, "height"],
			[500, "frozen"],
			[600, "frozen"],
			[0, "layout"],
			[480, "end"],
		],
	],
] as const)
	test(`each move holds the next 500 ms: ${name}`, async () => {
		await start();
		const box = document.querySelector(".space-custom")!;
		let at = Math.ceil(performance.now());
		const clock = spyOn(performance, "now").mockImplementation(() => at);
		try {
			let height = 200;
			for (const [gap, cause] of sequence) {
				at += gap;
				const before = f.height();
				if (cause === "layout") partMoved(box);
				else if (cause === "end") await f.end("stuck");
				else if (cause === "error")
					await f.page.act(() => f.last().options.onError?.("error", 3));
				else {
					await resize(++height);
					if (cause === "frozen") {
						expect(f.height()).toBe(before);
						continue;
					}
					expect(f.height()).toContain(`${height}px`);
				}
				const blocked = (ms: number) => {
					at += ms;
					const down = new PointerEvent("pointerdown", {
						bubbles: true,
						cancelable: true,
						detail: 1,
					});
					f.button("After").dispatchEvent(down);
					at -= ms;
					return down.defaultPrevented;
				};
				expect([cause, blocked(0), blocked(499), blocked(500)]).toEqual([
					cause,
					true,
					true,
					false,
				]);
			}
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

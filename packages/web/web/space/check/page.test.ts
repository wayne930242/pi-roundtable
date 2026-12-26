import { expect, spyOn, test } from "bun:test";
import { bridge } from "../custom/bridge.ts";
import { customPage, mapped } from "../custom/custom-fixture.tsx";
import { serverOf } from "../parts/extra/parts-fixture.tsx";
import { uuid } from "../space-fixture.ts";
import { watchPage } from "./page.ts";
import { CheckServer } from "./server.ts";

test("the time spent opening a part does not count as time to aim at its controls", async () => {
	const original = { ...bridge };
	const f = await customPage();
	const spec = {
		id: uuid(1),
		name: "Places",
		page: "one",
		cloth: "pine" as const,
		def: mapped(),
		sources: {},
	};
	let now = Math.ceil(performance.now());
	const clock = spyOn(performance, "now").mockImplementation(() => now);
	try {
		await f.open(serverOf(spec.def));
		const check = watchPage(
			f.book.space(spec.id),
			new CheckServer(spec, false),
			spec,
		);
		await f.show();
		await f.until(() => f.hosted.length, "the frame");
		now += 675;
		await f.ready();
		expect(check.waiting()).toBe("");
		now += 35;
		expect(check.stillMs()).toBe(35);

		// The first error puts a line above the part while the pointer is on its way.
		now += 15;
		await f.page.act(() => f.last().options.onError?.("Out of water", 3));
		expect(check.stillMs()).toBe(0);
		await f.page.act(() => {
			f.find(".space-custom")?.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, cancelable: true }),
			);
		});
		const notice = f
			.all(".toast")
			.find((one) => one.textContent.includes("Press again"));
		expect(notice).toBeDefined();
		await f.page.click(notice?.querySelector("button") ?? null);
		expect(check.acts()).toEqual([]);
	} finally {
		clock.mockRestore();
		await f.leave();
		Object.assign(bridge, original);
	}
});

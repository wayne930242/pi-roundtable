import { expect, test } from "bun:test";
import type { El, Page, SpaceDef } from "../types.ts";
import { buttonWords } from "./acts.ts";
import { instructionsFor } from "./instructions.ts";
import { watchForReport } from "./report.ts";

test("the Builder describes the Space even when the request asks for a link and approval", () => {
	for (const checker of [false, true]) {
		const prompt = instructionsFor(checker);
		expect(prompt).toContain(
			"Only the host tells about links, approval and what goes live",
		);
		expect(prompt).toContain(
			"`will`, `did` and `say` describe only what the Space will have",
		);
		expect(prompt).not.toContain("one press then makes it live");
	}
});

test("the Builder knows the knight may repeat new button words to the room", () => {
	for (const checker of [false, true])
		expect(instructionsFor(checker)).toMatch(
			/Others may read .*new button labels and texts.*only words from the request/,
		);
});

test("a failed read waits for the next signal, even one that raced the read", async () => {
	let reads = 0,
		warnings = 0,
		detached = 0;
	const runs = {
		stopped: false,
		listen(_id: string, wake: () => void) {
			queueMicrotask(wake);
			return () => {
				detached++;
			};
		},
	};
	const answer = await watchForReport(
		runs,
		"plan",
		async () => {
			if (++reads === 1) throw new Error("database temporarily unavailable");
			return { ok: true, text: "Built." };
		},
		() => {
			warnings++;
		},
	);
	expect(answer).toEqual({ ok: true, text: "Built." });
	expect({ reads, warnings, detached }).toEqual({
		reads: 2,
		warnings: 1,
		detached: 1,
	});
});

test("a live button that is only renamed or moved is no new press, one with other words is", () => {
	const button = (text: string): El => ({
		type: "Button",
		props: { label: "Ask" },
		on: { press: { do: "ask", to: "health", text } as never },
	});
	const page = (id: string, els: Page["els"]): Page => ({
		id,
		name: id,
		main: Object.keys(els),
		side: [],
		els,
	});
	const def = (...pages: Page[]): SpaceDef => ({
		v: 1,
		kinds: [],
		queries: {},
		pages,
	});
	const base = {
		name: "Health",
		def: def(page("a", { go: button("About the biopsy") }), page("b", {})),
	};
	const changed = (...pages: Page[]) =>
		[
			...buttonWords({
				name: "Health",
				def: def(...pages),
				base: { ...base, cloth: "pine" },
				show: "a",
				world: { sources: {}, knights: [], schedules: [] } as never,
				say: (words) => words,
			}),
		].map((one) => one.changed);
	expect(changed(page("a", { go2: button("About the biopsy") }))).toEqual([
		false,
	]);
	expect(
		changed(page("a", {}), page("b", { go: button("About the biopsy") })),
	).toEqual([false]);
	expect(changed(page("a", { go: button("About my sleep") }))).toEqual([true]);
});

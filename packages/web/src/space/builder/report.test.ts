import { expect, test } from "bun:test";
import { watchForReport } from "./report.ts";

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

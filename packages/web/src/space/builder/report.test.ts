import { expect, test } from "bun:test";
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

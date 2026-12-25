import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { balcony, balconyCode } from "../../../scripts/fixture-balcony.ts";
import type { SpaceChecker } from "../../options-types.ts";
import { hashOfCode } from "../code.ts";
import { CheckerBroken, checkPage } from "./check-page.ts";
import { readAnswer } from "./report.ts";

const bytes = (value: unknown) =>
	new TextEncoder().encode(
		typeof value === "string" ? value : JSON.stringify(value),
	);
const failure = {
	check: "step",
	page: "pots",
	part: "plan",
	width: 390,
	look: "day",
	data: "sample",
	said: "nothing came",
	line: 4,
};
const passed = { failures: [], loads: 12, ms: 40_000 };

describe("what the runner wrote", () => {
	test("is read in every place, and cut where it is too long", () => {
		const long = { ...failure, said: `a\u0007${"b".repeat(900)}` };
		const report = readAnswer(
			bytes({
				...passed,
				failures: Array(12).fill(long),
				picture: "iVBORw0KGgoAAA==",
			}),
		);
		if ("broken" in report) throw new Error(report.broken);
		expect(report.failures).toHaveLength(10);
		expect(report.failures[0]?.said).toBe(`a ${"b".repeat(298)}`);
		expect(report.picture).toBe("iVBORw0KGgoAAA==");
	});
	test("never passes a part when it is anything else", () => {
		for (const answer of [
			"",
			"[]",
			{},
			{ failures: [] },
			{ ...passed, loads: 0 },
			{ ...passed, failures: [{ ...failure, check: "fine" }] },
			{ ...passed, failures: [{ ...failure, page: "../pots" }] },
			{ broken: "no browser" },
		])
			expect(readAnswer(bytes(answer))).toHaveProperty("broken");
	});
	test("holds no picture that is none", () => {
		const report = readAnswer(
			bytes({ ...passed, picture: "data:text/html,<b>" }),
		);
		expect(report).not.toHaveProperty("picture");
	});
});

describe("a run of the check", () => {
	const built = mkdtempSync(join(tmpdir(), "space-check-built-"));
	writeFileSync(join(built, "run.mjs"), "");
	const page = {
		space: {
			id: "s",
			name: "Balcony",
			cloth: "pine" as const,
			def: balcony,
			page: "pots",
			sources: {},
		},
		parts: [{ el: "plan", steps: [] }],
		codes: new Map([[hashOfCode(balconyCode), balconyCode]]),
	};
	/** A checker that answers with these in turn, and the folders it was given. */
	const answering = (...answers: (object | Error)[]) => {
		const dirs: string[] = [];
		const checker: SpaceChecker = {
			check: async () => undefined,
			async run({ dir }) {
				expect(readdirSync(dir).sort()).toEqual(["job.json", "run.mjs"]);
				dirs.push(dir);
				const answer = answers[dirs.length - 1];
				if (answer instanceof Error) throw answer;
				return bytes(answer);
			},
		};
		const { signal } = new AbortController();
		return { dirs, done: () => checkPage(page, { checker, built, signal }) };
	};
	const late = () => Object.assign(new Error("late"), { reason: "timeout" });

	test("asks a runner that is broken once more, and leaves no folder", async () => {
		const { dirs, done } = answering(new Error("no docker"), passed);
		expect(await done()).toEqual(passed);
		expect(dirs).toHaveLength(2);
		expect(dirs.some(existsSync)).toBe(false);
	});
	test("says after the second time that nothing was tried", async () => {
		const { dirs, done } = answering({ broken: "a" }, new Error("b"), passed);
		await expect(done()).rejects.toBeInstanceOf(CheckerBroken);
		expect(dirs).toHaveLength(2);
	});
	test("holds it against the part when it takes all the time there is, twice", async () => {
		const report = await answering(late(), late()).done();
		expect(report.failures).toMatchObject([{ check: "slow", part: "plan" }]);
		expect(await answering(late(), passed).done()).toEqual(passed);
	});
	test("ends with the build that asked for it", async () => {
		const stop = new AbortController();
		stop.abort(new Error("stopped"));
		const checker: SpaceChecker = {
			check: async () => undefined,
			run: async ({ signal }) => {
				signal.throwIfAborted();
				return bytes(passed);
			},
		};
		await expect(
			checkPage(page, { checker, built, signal: stop.signal }),
		).rejects.toThrow("stopped");
		rmSync(built, { recursive: true, force: true });
	});
});

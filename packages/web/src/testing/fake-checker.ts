import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SpaceChecker } from "../options-types.ts";
import type {
	CheckAnswer,
	CheckFailure,
	CheckJob,
} from "../space/check/types.ts";

/** A 1 by 1 picture. */
export const PIXEL =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
export const PASSED: CheckAnswer = { failures: [], loads: 12, ms: 1000 };
export const failedAt = (
	said: string,
	more: Partial<CheckFailure> = {},
): CheckAnswer => ({
	failures: [
		{
			check: "step",
			page: "pots",
			part: "plan",
			width: 390,
			look: "day",
			data: "sample",
			said,
			...more,
		},
	],
	picture: PIXEL,
	loads: 9,
	ms: 900,
});

type Answer = CheckAnswer | Error | Promise<CheckAnswer>;
/** Stands for the sealed browser: keeps every job as it came, and answers what the test says. */
export class FakeChecker implements SpaceChecker {
	readonly jobs: CheckJob[] = [];
	/** The answers to come, in their order; after them everything passes. */
	readonly answers: Answer[] = [];
	aborted = 0;
	/** Why it could not run at all. */
	missing: Error | undefined;

	async check(): Promise<void> {
		if (this.missing) throw this.missing;
	}
	async run({
		dir,
		signal,
	}: Parameters<SpaceChecker["run"]>[0]): Promise<Uint8Array> {
		this.jobs.push(JSON.parse(readFileSync(join(dir, "job.json"), "utf8")));
		const answer = this.answers.shift() ?? PASSED;
		if (answer instanceof Error) throw answer;
		const stopped = new Promise<never>((_, reject) =>
			signal.addEventListener("abort", () => {
				this.aborted += 1;
				reject(signal.reason);
			}),
		);
		const told = await Promise.race([answer, stopped]);
		return new TextEncoder().encode(JSON.stringify(told));
	}
}

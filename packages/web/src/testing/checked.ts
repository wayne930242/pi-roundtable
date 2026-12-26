import { expect } from "bun:test";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type SealedBrowserOptions,
	sealedBrowser,
} from "pi-roundtable-browser";
import type { SpaceChecker } from "../options-types.ts";
import type { CheckJob } from "../space/check/types.ts";

/** What the opt-in tests in a real browser share: the image, and a checker that is watched. */

export const IMAGE = "pi-roundtable-browser:test";
const CONTEXT = join(import.meta.dir, "../../../browser/docker");
export async function buildImage(): Promise<void> {
	const build = Bun.spawn(
		[
			"docker",
			"build",
			"-t",
			IMAGE,
			"-f",
			join(CONTEXT, "Dockerfile"),
			CONTEXT,
		],
		{ stdout: "inherit", stderr: "inherit" },
	);
	expect(await build.exited).toBe(0);
}

export interface Outside {
	names: string[];
}
/** The sealed browser with a listener in it that every name outside leads to. */
export class WatchedChecker implements SpaceChecker {
	readonly arrived: Outside[] = [];
	readonly control: Outside[] = [];
	runs = 0;
	readonly #browser: SpaceChecker;
	constructor(options: SealedBrowserOptions = { image: IMAGE }) {
		this.#browser = sealedBrowser(options);
	}
	check(): Promise<void> {
		return this.#browser.check();
	}
	async run(job: Parameters<SpaceChecker["run"]>[0]): Promise<Uint8Array> {
		this.runs += 1;
		const at = join(job.dir, "job.json");
		const told: CheckJob = JSON.parse(readFileSync(at, "utf8"));
		told.args = [
			"--host-resolver-rules=MAP *.out.example 127.0.0.1:9000, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
		];
		writeFileSync(at, JSON.stringify(told));
		for (const from of [
			"space-check/watched.mjs",
			"../space/frame/probe/world.mjs",
		])
			copyFileSync(
				join(import.meta.dir, from),
				join(job.dir, from.split("/").at(-1) ?? ""),
			);
		const bytes = await this.#browser.run({ ...job, script: "watched.mjs" });
		const { answer, arrived, control } = JSON.parse(
			new TextDecoder().decode(bytes),
		);
		for (const item of JSON.parse(answer).trace)
			console.log("LOST", JSON.stringify(item));
		this.arrived.push(...arrived);
		this.control.push(...control);
		return new TextEncoder().encode(answer);
	}
}

import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobFiles, productCase } from "./job.ts";

// Run the sealed script itself without a browser or listeners. Shorten its clocks together.
async function run(stall: "call" | "case" | "neither") {
	const dir = mkdtempSync(join(tmpdir(), "probe-deadlines-"));
	try {
		const files = await jobFiles([
			productCase({ name: "first", frames: [], settleMs: 0 }),
			productCase({ name: "second", frames: [], settleMs: 0 }),
		]);
		files["world.mjs"] = `
			export const buildWorld = () => ({ requests: [], arrived: [] });
			export const lookupsIn = () => [];
		`;
		files["cdp.mjs"] = `
			const later = setTimeout;
			globalThis.setTimeout = (fn, ms) => later(fn, ms / 100);
			const stall = ${JSON.stringify(stall)};
			const waiting = new Promise(() => {});
			export const watch = () => {};
			export const launch = () => ({
				send: async method => method === "Target.createTarget" ? waiting : {},
				close: async () => {},
			});
			export async function openPage(browser, url) {
				if (url.endsWith("/second/")) {
					if (stall === "call") await browser.send("Target.createTarget");
					if (stall === "case") await waiting;
				}
				return { close: async () => {} };
			}
		`;
		for (const [name, text] of Object.entries(files))
			writeFileSync(join(dir, name), text);
		return Bun.spawnSync([process.execPath, "--no-env-file", "run.mjs"], {
			cwd: dir,
			timeout: 3_000,
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

for (const [stall, operation] of [
	["call", "Target.createTarget"],
	["case", "case"],
] as const)
	test(`a stalled ${stall} fails the probe and names the open case`, async () => {
		const result = await run(stall);
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr.toString()).toContain(
			`FRAME-TIMEOUT second: ${operation} `,
		);
	});

test("each case reports its start and end without spoiling the answer", async () => {
	const result = await run("neither");
	expect(result.exitCode).toBe(0);
	const report = JSON.parse(result.stdout.toString());
	expect(Object.keys(report.results)).toEqual(["first", "second"]);
	expect(report.progress).toEqual([
		"FRAME-CASE start first",
		"FRAME-CASE end first",
		"FRAME-CASE start second",
		"FRAME-CASE end second",
	]);
	expect(result.stderr.toString().trim().split("\n")).toEqual(report.progress);
});

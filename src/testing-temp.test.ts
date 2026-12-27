import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { tempStore } from "./core/testing/temp-store.ts";
import { definePlugin } from "./index.ts";
import { testPlugin } from "./testing.ts";

/** Runs `work` with an empty temporary directory of its own and returns what it left there. */
async function leftBy(work: (dir: string) => Promise<void>): Promise<string[]> {
	const dir = mkdtempSync(join(tmpdir(), "testing-temp-"));
	const before = process.env.TMPDIR;
	process.env.TMPDIR = dir;
	try {
		await work(dir);
		return readdirSync(dir);
	} finally {
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
		rmSync(dir, { recursive: true, force: true });
	}
}

const quiet = definePlugin({
	name: "quiet",
	setup: () => ({ services: [{ name: "quiet", start: async () => {} }] }),
});

test("a plugin harness that keeps no file leaves no folder, stopped or not", async () => {
	expect(
		await leftBy(async (dir) => {
			expect(dirname(tempStore("x-").path)).toBe(dir);
			await testPlugin(quiet);
			await (await testPlugin(quiet)).stop();
		}),
	).toEqual([]);
});

test("a temporary store is made by its first writer and removed with what it holds", async () => {
	await leftBy(async () => {
		const store = tempStore("store-");
		expect(existsSync(store.path)).toBe(false);
		store.remove();
		await Bun.write(join(store.path, "attachments", "a.txt"), "a");
		expect(existsSync(store.path)).toBe(true);
		store.remove();
		expect(existsSync(store.path)).toBe(false);
	});
});
